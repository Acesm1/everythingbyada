import { createClient } from '@supabase/supabase-js';

// The self-hosted project is the primary. Keep the existing VITE_SUPABASE_*
// names as a backwards-compatible primary configuration.
const primaryUrl = import.meta.env.VITE_SELF_HOSTED_SUPABASE_URL
  || import.meta.env.VITE_SUPABASE_URL;
const primaryAnonKey = import.meta.env.VITE_SELF_HOSTED_SUPABASE_ANON_KEY
  || import.meta.env.VITE_SUPABASE_ANON_KEY;
const fallbackUrl = import.meta.env.VITE_HOSTED_SUPABASE_URL;
const fallbackAnonKey = import.meta.env.VITE_HOSTED_SUPABASE_ANON_KEY;

export const isSupabaseConfigured = Boolean(primaryUrl && primaryAnonKey);

const isReadRequest = (request) => ['GET', 'HEAD'].includes(request.method.toUpperCase());
const shouldFailOver = (response) => [502, 503, 504].includes(response.status);
const fetchWithTimeout = async (input, init, sourceSignal, timeoutMs) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const abortFromSource = () => controller.abort();
  if (sourceSignal.aborted) abortFromSource();
  else sourceSignal.addEventListener('abort', abortFromSource, { once: true });

  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
    sourceSignal.removeEventListener('abort', abortFromSource);
  }
};

// Fail over reads only. Retrying writes against a different, unsynchronized
// project could duplicate or split orders, carts, and other customer data.
const fetchWithReadFailover = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  const canFailOver = Boolean(
    fallbackUrl && fallbackAnonKey && primaryUrl && primaryAnonKey
    && fallbackUrl.replace(/\/$/, '') !== primaryUrl.replace(/\/$/, '')
    && isReadRequest(request),
  );
  if (!canFailOver) {
    return fetchWithTimeout(request, {}, request.signal, 6000);
  }

  try {
    const primaryResponse = await fetchWithTimeout(request, {}, request.signal, 6000);
    if (!shouldFailOver(primaryResponse)) return primaryResponse;
  } catch (error) {
    // Do not turn an intentional cancellation into a request against the backup.
    if (request.signal.aborted) throw error;
    // Network errors and the primary timeout should try the hosted read backup.
    if (!(error instanceof TypeError) && error?.name !== 'AbortError' && error?.name !== 'TimeoutError') {
      throw error;
    }
  }

  const originalUrl = new URL(request.url);
  const backupBaseUrl = new URL(fallbackUrl);
  const backupUrl = new URL(`${originalUrl.pathname}${originalUrl.search}`, backupBaseUrl);
  const headers = new Headers(request.headers);
  headers.set('apikey', fallbackAnonKey);
  // Public reads normally carry the primary anon key as Authorization too.
  // Replace that key for the backup, but never pretend a primary user's JWT is
  // valid for a separate hosted Supabase project's Auth/users.
  if (headers.get('authorization') === `Bearer ${primaryAnonKey}`) {
    headers.set('authorization', `Bearer ${fallbackAnonKey}`);
  }

  return fetchWithTimeout(backupUrl, {
    method: request.method,
    headers,
  }, request.signal, 8000);
};

export const supabase = isSupabaseConfigured
  ? createClient(primaryUrl, primaryAnonKey, {
      global: { fetch: fetchWithReadFailover },
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;
