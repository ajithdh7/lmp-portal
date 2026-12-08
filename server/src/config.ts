import path from 'node:path';

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing environment variable ${name}`);
  return v;
}

const isProd = process.env.NODE_ENV === 'production';

export const config = {
  isProd,
  port: Number(process.env.PORT ?? 4000),
  databaseUrl: required('DATABASE_URL', isProd ? undefined : 'postgres://lmp:lmp@localhost:5432/lmp'),
  jwtSecret: required('JWT_SECRET', isProd ? undefined : 'dev-only-secret-change-me'),
  sessionHours: Number(process.env.SESSION_HOURS ?? 12),
  storageDir: path.resolve(process.env.STORAGE_DIR ?? './storage'),
  maxUploadMb: Number(process.env.MAX_UPLOAD_MB ?? 10),
  // Set COOKIE_SECURE=false only when serving production over plain HTTP (e.g. a LAN test box).
  cookieSecure: (process.env.COOKIE_SECURE ?? (isProd ? 'true' : 'false')) === 'true',
};
