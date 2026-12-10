// Public backend origin is baked into the browser bundle by Vite.
export const BACKEND_URL = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');
