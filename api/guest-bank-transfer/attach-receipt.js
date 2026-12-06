import crypto from 'node:crypto';
import { getSupabaseAdminClient, getSupabaseAdminKey } from '../../server/supabase-admin.js';

const json = (res, status, body) => res.status(status).setHeader('Cache-Control', 'no-store').json(body);

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });

  const supabase = getSupabaseAdminClient();
  const adminKey = getSupabaseAdminKey();
  if (!supabase || !adminKey) {
    return json(res, 500, { error: 'Guest receipt uploads are not configured. Please contact the store.' });
  }

  const orderId = String(req.body?.order_id || '');
  const email = String(req.body?.email || '').trim().toLowerCase();
  const receiptPath = String(req.body?.receipt_path || '');
  const signature = String(req.body?.receipt_signature || '');
  if (!/^[\da-f-]{36}$/i.test(orderId) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    || !new RegExp(`^guest/${orderId}/[\\da-f-]{36}\\.(jpg|png|webp|gif)$`, 'i').test(receiptPath)
    || !/^[\da-f]{64}$/i.test(signature)) {
    return json(res, 400, { error: 'Guest order receipt details are invalid.' });
  }

  const expected = crypto.createHmac('sha256', adminKey)
    .update(`${orderId}\n${email}\n${receiptPath}`)
    .digest();
  const supplied = Buffer.from(signature, 'hex');
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    return json(res, 403, { error: 'Guest order receipt authorization failed.' });
  }

  try {
    const { data: order, error: orderError } = await supabase.from('orders')
      .select('id,status,receipt_path')
      .eq('id', orderId)
      .eq('is_guest', true)
      .eq('customer_email', email)
      .maybeSingle();
    if (orderError) return json(res, 500, { error: 'Could not find the guest order.' });
    if (!order || order.status !== 'Awaiting bank transfer') {
      return json(res, 404, { error: 'The guest bank-transfer order is no longer available.' });
    }
    if (order.receipt_path && order.receipt_path !== receiptPath) {
      return json(res, 409, { error: 'A receipt is already attached to this order.' });
    }

    const folder = `guest/${orderId}`;
    const { data: files, error: listError } = await supabase.storage.from('order-receipts').list(folder, { limit: 100 });
    if (listError) return json(res, 500, { error: 'Could not verify the uploaded receipt.' });
    if (!files?.some((file) => `${folder}/${file.name}` === receiptPath)) {
      return json(res, 400, { error: 'Upload the payment receipt before continuing.' });
    }

    const { error: updateError } = await supabase.from('orders').update({ receipt_path: receiptPath })
      .eq('id', orderId)
      .eq('is_guest', true)
      .eq('customer_email', email)
      .eq('status', 'Awaiting bank transfer');
    if (updateError) {
      console.error('Could not attach guest bank-transfer receipt:', updateError.message);
      return json(res, 500, { error: 'The receipt uploaded, but could not be linked to your order. Contact the store with your order reference.' });
    }
    return json(res, 200, { order_id: orderId });
  } catch (error) {
    console.error('Guest bank-transfer receipt error:', error);
    return json(res, 500, { error: 'Could not attach the receipt. Please contact the store with your order reference.' });
  }
}
