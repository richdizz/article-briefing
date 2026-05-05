// Injected at build time by webpack DefinePlugin.
// Set BACKEND_BASE_URL in .env (local) or .env.production (Azure deploy).
export const BACKEND_BASE = process.env.BACKEND_BASE_URL as string;
