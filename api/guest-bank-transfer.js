import crypto from 'node:crypto';
import { getSupabaseAdminClient, getSupabaseAdminKey } from '../server/supabase-admin.js';

const json = (res, status, body) => res.status(status).setHeader('Cache-Control', 'no-store').json(body);

const readDelivery = (input) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const delivery = {
    full_name: String(input.full_name || '').trim(),
    phone: String(input.phone || '').trim(),
    address: String(input.address || '').trim(),
    city: String(input.city || '').trim(),
    state: String(input.state || '').trim(),
    postal_code: String(input.postal_code || '').trim(),
    notes: String(input.notes || '').trim(),
  };
  if (!delivery.full_name || delivery.full_name.length > 120 || !delivery.phone || delivery.phone.length > 30
    || !delivery.address || delivery.address.length > 250 || !delivery.city || delivery.city.length > 100
    || !delivery.state || delivery.state.length > 100 || delivery.postal_code.length > 20 || delivery.notes.length > 500) return null;
  return delivery;
};

const isEmail = (value) => typeof value === 'string'
  && value.length <= 320
  && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });

  const supabase = getSupabaseAdminClient();
  const adminKey = getSupabaseAdminKey();
  if (!supabase || !adminKey) {
    return json(res, 500, { error: 'Guest bank transfer is not configured. Please contact the store.' });
  }

  const email = String(req.body?.email || '').trim().toLowerCase();
  const delivery = readDelivery(req.body?.delivery);
  const submittedItems = req.body?.items;
  const receiptExtensions = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
  };
  const receiptExtension = receiptExtensions[req.body?.receipt_type];
  if (!isEmail(email)) return json(res, 400, { error: 'Enter a valid email address for your guest order.' });
  if (!delivery) return json(res, 400, { error: 'Enter a valid recipient name, phone number, street address, city, and state.' });
  if (!receiptExtension) return json(res, 400, { error: 'Upload a JPEG, PNG, WebP, or GIF receipt image.' });
  if (!Array.isArray(submittedItems) || submittedItems.length < 1 || submittedItems.length > 50) {
    return json(res, 400, { error: 'Your cart is empty or invalid.' });
  }

  const quantities = new Map();
  for (const item of submittedItems) {
    const id = String(item?.product_id ?? '');
    const quantity = Number(item?.quantity);
    if (!/^\d+$/.test(id) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > 99) {
      return json(res, 400, { error: 'One or more cart items are invalid.' });
    }
    const totalQuantity = (quantities.get(id) || 0) + quantity;
    if (totalQuantity > 99) return json(res, 400, { error: 'A cart item quantity exceeds the limit.' });
    quantities.set(id, totalQuantity);
  }

  try {
    const ids = [...quantities.keys()];
    const { data: products, error: productError } = await supabase
      .from('products').select('id,name,price').in('id', ids);
    if (productError) return json(res, 400, { error: 'Could not validate your cart against the catalog.' });
    if (!products || products.length !== ids.length) return json(res, 400, { error: 'A cart item is no longer available.' });

    const items = products.map((product) => ({
      product_id: product.id,
      name: product.name,
      price: Number(product.price),
      quantity: quantities.get(String(product.id)),
    }));
    if (items.some((item) => !Number.isFinite(item.price) || item.price < 0)) {
      return json(res, 400, { error: 'A product has an invalid price.' });
    }
    const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
    if (!Number.isFinite(total) || total <= 0) return json(res, 400, { error: 'The cart total must be greater than zero.' });

    const orderId = crypto.randomUUID();
    const { error: insertError } = await supabase.from('orders').insert({
      id: orderId,
      is_guest: true,
      customer_name: delivery.full_name,
      customer_email: email,
      total,
      status: 'Awaiting bank transfer',
      items,
      delivery_full_name: delivery.full_name,
      delivery_phone: delivery.phone,
      delivery_address: delivery.address,
      delivery_city: delivery.city,
      delivery_state: delivery.state,
      delivery_postal_code: delivery.postal_code,
      delivery_notes: delivery.notes,
    });
    if (insertError) {
      console.error('Could not create guest bank-transfer order:', insertError.message);
      return json(res, 500, { error: 'Could not place your order. Please try again.' });
    }

    const receiptPath = `guest/${orderId}/${crypto.randomUUID()}.${receiptExtension}`;
    const { data: upload, error: uploadError } = await supabase.storage
      .from('order-receipts')
      .createSignedUploadUrl(receiptPath);
    if (uploadError || !upload?.token) {
      await supabase.from('orders').delete().eq('id', orderId);
      console.error('Could not create guest receipt upload URL:', uploadError?.message || 'No upload token returned.');
      return json(res, 500, { error: 'Could not prepare your receipt upload. Please try again.' });
    }

    const receiptSignature = crypto.createHmac('sha256', adminKey)
      .update(`${orderId}\n${email}\n${receiptPath}`)
      .digest('hex');
    return json(res, 200, {
      order_id: orderId,
      receipt_path: receiptPath,
      upload_token: upload.token,
      receipt_signature: receiptSignature,
    });
  } catch (error) {
    console.error('Guest bank-transfer order error:', error);
    return json(res, 500, { error: 'Could not place your order. Please try again.' });
  }
}
