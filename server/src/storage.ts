import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { one, type Db, pool } from './db.js';

/**
 * Receipts and shipping documents are stored on disk under STORAGE_DIR (a Docker volume in production),
 * with metadata in the `files` table. Swap saveBuffer/readPath for S3 or Azure Blob if needed later.
 */
const ALLOWED = new Set([
  'application/pdf', 'image/png', 'image/jpeg', 'image/webp',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel', 'text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/msword',
]);

export function isAllowedMime(mime: string) {
  return ALLOWED.has(mime);
}

export async function saveFile(file: Express.Multer.File, userId: number | null, db: Db = pool) {
  const key = `${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}${path.extname(file.originalname).toLowerCase().slice(0, 10)}`;
  const full = path.join(config.storageDir, key);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, file.buffer);
  return (await one<{ id: number }>(
    'INSERT INTO files (storage_key, original_name, mime_type, size_bytes, uploaded_by) VALUES ($1,$2,$3,$4,$5) RETURNING id',
    [key, file.originalname, file.mimetype, file.size, userId],
    db,
  ))!;
}

export function filePath(storageKey: string) {
  const full = path.resolve(config.storageDir, storageKey);
  if (!full.startsWith(config.storageDir + path.sep)) throw new Error('Invalid storage key');
  return full;
}
