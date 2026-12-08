import { Router } from 'express';
import { one } from '../db.js';
import { notFound } from '../errors.js';
import { filePath } from '../storage.js';

export const filesRouter = Router();

/** Streams a stored receipt or document to any signed-in user. */
filesRouter.get('/:id', async (req, res) => {
  const f = await one('SELECT * FROM files WHERE id = $1', [Number(req.params.id)]);
  if (!f) throw notFound('File');
  res.setHeader('Content-Type', f.mime_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  const inline = req.query.download === undefined && (f.mime_type === 'application/pdf' || f.mime_type.startsWith('image/'));
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.original_name)}`);
  res.sendFile(filePath(f.storage_key), { dotfiles: 'allow' });
});
