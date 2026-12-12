export const env = {
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL ?? '',
  supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? '',
  cloudinaryCloud: import.meta.env.VITE_CLOUDINARY_CLOUD_NAME ?? '',
  // The API is served by the site's own worker, so requests go to the same origin ('').
  // VITE_API_BASE is honoured only in local development (e.g. Vite on :5173 calling wrangler on :8788).
  apiBase: import.meta.env.DEV ? (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '') : '',
  vapidPublicKey: import.meta.env.VITE_VAPID_PUBLIC_KEY ?? '',
};

export const isConfigured = Boolean(env.supabaseUrl && env.supabaseAnonKey);
export const uploadsEnabled = Boolean(env.cloudinaryCloud);
