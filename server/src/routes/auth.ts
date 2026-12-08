import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { clearSession, issueSession, requireAuth } from '../auth.js';
import { one, pool } from '../db.js';
import { HttpError } from '../errors.js';
import { permissionsFor, ROLE_LABELS } from '../permissions.js';

export const authRouter = Router();

const loginSchema = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1) });

authRouter.post('/login', async (req, res) => {
  const { email, password } = loginSchema.parse(req.body);
  const user = await one('SELECT id, password_hash, active FROM users WHERE email = $1', [email]);
  const ok = user ? await bcrypt.compare(password, user.password_hash) : false;
  if (!user || !ok) throw new HttpError(401, 'Email or password is incorrect');
  if (!user.active) throw new HttpError(403, 'This account is disabled. Contact your administrator.');
  issueSession(res, user.id);
  res.json({ ok: true });
});

authRouter.post('/logout', (_req, res) => {
  clearSession(res);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req, res) => {
  const u = req.user!;
  res.json({ ...u, roleLabel: ROLE_LABELS[u.role], permissions: permissionsFor(u.role) });
});

const pwSchema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(8, 'Use at least 8 characters') });

authRouter.post('/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = pwSchema.parse(req.body);
  const row = await one('SELECT password_hash FROM users WHERE id = $1', [req.user!.id]);
  if (!row || !(await bcrypt.compare(currentPassword, row.password_hash))) throw new HttpError(400, 'Current password is incorrect');
  await pool.query('UPDATE users SET password_hash = $1 WHERE id = $2', [await bcrypt.hash(newPassword, 10), req.user!.id]);
  res.json({ ok: true });
});
