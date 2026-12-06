-- Run once on the hosted Supabase project after the existing order and product-review schema.
-- Adds guest order marking, signed receipt uploads, and purchase-verified guest reviews.

alter table public.orders
  add column if not exists is_guest boolean not null default false;

alter table public.product_reviews
  alter column user_id drop not null;

grant usage on schema public to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'order-receipts',
  'order-receipts',
  false,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif']
)
on conflict (id) do update set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Admins read guest order receipts" on storage.objects;
create policy "Admins read guest order receipts"
  on storage.objects for select to authenticated
  using (bucket_id = 'order-receipts' and public.is_admin());

create or replace function public.get_guest_review_order(p_order_id text, p_email text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'order_id', o.id,
    'items', o.items,
    'reviews', coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id', r.product_id,
        'rating', r.rating,
        'review_text', r.review_text,
        'status', r.status
      ))
      from public.product_reviews r
      where r.order_id = o.id and r.user_id is null
    ), '[]'::jsonb)
  )
  from public.orders o
  where o.id = p_order_id
    and char_length(p_order_id) <= 100
    and char_length(trim(p_email)) <= 320
    and o.is_guest
    and o.status = 'Accepted'
    and lower(o.customer_email) = lower(trim(p_email))
  limit 1;
$$;

create or replace function public.submit_guest_product_review(
  p_order_id text,
  p_email text,
  p_product_id bigint,
  p_rating integer,
  p_review_text text
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  submitted_status text;
  normalized_review text := btrim(p_review_text);
begin
  if p_rating is null
    or p_rating < 1
    or p_rating > 5
    or p_review_text is null
    or char_length(normalized_review) < 5
    or char_length(normalized_review) > 1200
    or p_email is null
    or char_length(trim(p_email)) > 320 then
    raise exception 'Enter a rating from 1 to 5 and a review between 5 and 1200 characters';
  end if;

  if not exists (
    select 1
    from public.orders o
    where o.id = p_order_id
      and o.is_guest
      and o.status = 'Accepted'
      and lower(o.customer_email) = lower(trim(p_email))
      and exists (
        select 1
        from jsonb_array_elements(
          case when jsonb_typeof(o.items) = 'array' then o.items else '[]'::jsonb end
        ) order_item(item)
        where order_item.item ->> 'product_id' = p_product_id::text
      )
  ) then
    raise exception 'No accepted guest order matches those details and product';
  end if;

  insert into public.product_reviews (order_id, product_id, user_id, rating, review_text, status)
  values (p_order_id, p_product_id, null, p_rating, normalized_review, 'pending')
  on conflict (order_id, product_id) do update
    set rating = excluded.rating,
        review_text = excluded.review_text,
        status = 'pending',
        created_at = now()
    where public.product_reviews.user_id is null
      and public.product_reviews.status = 'rejected'
  returning status into submitted_status;

  if submitted_status is null then
    raise exception 'A review has already been submitted for this product';
  end if;
  return submitted_status;
end;
$$;

revoke all on function public.get_guest_review_order(text, text) from public;
grant execute on function public.get_guest_review_order(text, text) to anon, authenticated;

revoke all on function public.submit_guest_product_review(text, text, bigint, integer, text) from public;
grant execute on function public.submit_guest_product_review(text, text, bigint, integer, text) to anon, authenticated;

notify pgrst, 'reload schema';
