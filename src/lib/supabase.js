import { createClient } from '@supabase/supabase-js';

// Keep the self-hosted project as the primary. The legacy VITE_SUPABASE_*
// names remain supported so existing deployments continue to work.
const primaryUrl = import.meta.env.VITE_SELF_HOSTED_SUPABASE_URL
  || import.meta.env.VITE_SUPABASE_URL;
const primaryAnonKey = import.meta.env.VITE_SELF_HOSTED_SUPABASE_ANON_KEY
  || import.meta.env.VITE_SUPABASE_ANON_KEY;
const fallbackUrl = import.meta.env.VITE_HOSTED_SUPABASE_URL;
const fallbackAnonKey = import.meta.env.VITE_HOSTED_SUPABASE_ANON_KEY;

export const isSupabaseConfigured = Boolean(primaryUrl && primaryAnonKey);

const isReadRequest = (request) => ['GET', 'HEAD'].includes(request.method.toUpperCase());
const shouldFailOver = (response) => [502, 503, 504].includes(response.status);

// Fall back only for reads. Automatically retrying writes against a second
// project can create divergent orders, carts, or settings if the databases are
// not synchronously replicated. A read-only fallback fails closed for writes.
const fetchWithReadFailover = async (input, init) => {
  const request = input instanceof Request ? input : new Request(input, init);
  const canFailOver = Boolean(
    fallbackUrl && fallbackAnonKey && primaryUrl && primaryAnonKey
    && fallbackUrl.replace(/\/$/, '') !== primaryUrl.replace(/\/$/, '')
    && isReadRequest(request),
  );
  if (!canFailOver) return fetch(request);

  let primaryResponse;
  try {
    primaryResponse = await fetch(request, { signal: AbortSignal.timeout(6000) });
    if (!shouldFailOver(primaryResponse)) return primaryResponse;
  } catch (error) {
    // Network failures and the primary timeout are eligible for read failover.
    if (error?.name !== 'AbortError' && error?.name !== 'TimeoutError' && error instanceof TypeError === false) {
      throw error;
    }
  }

  const originalUrl = new URL(request.url);
  const backupBaseUrl = new URL(fallbackUrl);
  const backupUrl = new URL(`${originalUrl.pathname}${originalUrl.search}`, backupBaseUrl);
  const headers = new Headers(request.headers);
  headers.set('apikey', fallbackAnonKey);

  // Supabase's auth user endpoint and PostgREST reads use GET/HEAD, so the
  // current session bearer token is retained while the project API key changes.
  return fetch(backupUrl, {
    method: request.method,
    headers,
    signal: request.signal,
  });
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
