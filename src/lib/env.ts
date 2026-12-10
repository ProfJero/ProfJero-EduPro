export const env = {
  supabaseUrl: import.meta.env.VITE_SUPABASE_URL ?? '',
  supabaseAnonKey: import.meta.env.VITE_SUPABASE_ANON_KEY ?? '',
  cloudinaryCloud: import.meta.env.VITE_CLOUDINARY_CLOUD_NAME ?? '',
  // The API runs in this site's own worker (dist/_worker.js), so built sites always call
  // same-origin /api/... — each preview uses its own worker and database. VITE_API_BASE is
  // read only by `npm run dev`, where Vite has no worker (point it at `wrangler pages dev`).
  apiBase: import.meta.env.DEV ? (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '') : '',
  vapidPublicKey: import.meta.env.VITE_VAPID_PUBLIC_KEY ?? '',
};

export const isConfigured = Boolean(env.supabaseUrl && env.supabaseAnonKey);
export const uploadsEnabled = Boolean(env.cloudinaryCloud);
