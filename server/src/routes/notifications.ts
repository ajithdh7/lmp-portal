import { Router } from 'express';
import { one, pool, query } from '../db.js';

export const notificationsRouter = Router();

notificationsRouter.get('/', async (req, res) => {
  const items = await query('SELECT * FROM notifications WHERE user_id = $1 ORDER BY created_at DESC, id DESC LIMIT 20', [req.user!.id]);
  const { unread } = (await one('SELECT count(*)::int AS unread FROM notifications WHERE user_id = $1 AND read_at IS NULL', [req.user!.id]))!;
  res.json({ unread, items });
});

notificationsRouter.post('/read-all', async (req, res) => {
  await pool.query('UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL', [req.user!.id]);
  res.json({ ok: true });
});

notificationsRouter.post('/:id/read', async (req, res) => {
  await pool.query('UPDATE notifications SET read_at = now() WHERE id = $1 AND user_id = $2 AND read_at IS NULL', [Number(req.params.id), req.user!.id]);
  res.json({ ok: true });
});
