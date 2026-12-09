import { EXPORT_RULES, PRESHIP_DAYS } from '../exportFollowup.js';
import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../auth.js';
import { audit, one, pool, query } from '../db.js';
import { HttpError, notFound } from '../errors.js';
import { INCOTERM_RULES } from '../followup.js';

export const settingsRouter = Router();

// Lookups any signed-in user may read (forms need them).
settingsRouter.get('/payment-accounts', async (_req, res) => {
  res.json(await query('SELECT * FROM payment_accounts ORDER BY id'));
});
settingsRouter.get('/tax-codes', async (_req, res) => {
  res.json(await query('SELECT * FROM tax_codes ORDER BY classification, code'));
});
settingsRouter.get('/activity-templates', async (_req, res) => {
  res.json(await query(`SELECT t.*, a.name AS account_name FROM activity_templates t
    LEFT JOIN payment_accounts a ON a.id = t.payment_account_id ORDER BY t.kind, t.seq`));
});
settingsRouter.get('/incoterms', (_req, res) => {
  res.json(INCOTERM_RULES);
});
settingsRouter.get('/export-incoterms', (_req, res) => {
  res.json({ rules: EXPORT_RULES, preship_days: PRESHIP_DAYS });
});
settingsRouter.get('/forwarders', async (_req, res) => {
  res.json(await query('SELECT * FROM freight_forwarders ORDER BY active DESC, name'));
});
settingsRouter.get('/users/officers', async (_req, res) => {
  res.json(await query(`SELECT id, name, role FROM users WHERE active ORDER BY name`));
});

const admin = requirePermission('settings:manage');

// ---- Users ----
settingsRouter.get('/users', admin, async (_req, res) => {
  res.json(await query('SELECT id, name, email, role, active, created_at FROM users ORDER BY id'));
});

const roleEnum = z.enum(['admin', 'customs', 'logistics', 'finance']);
const newUser = z.object({
  name: z.string().trim().min(1),
  email: z.string().trim().toLowerCase().email(),
  role: roleEnum,
  password: z.string().min(8, 'Use at least 8 characters'),
});

settingsRouter.post('/users', admin, async (req, res) => {
  const b = newUser.parse(req.body);
  const user = await one(
    'INSERT INTO users (name, email, role, password_hash) VALUES ($1,$2,$3,$4) RETURNING id, name, email, role, active',
    [b.name, b.email, b.role, await bcrypt.hash(b.password, 10)],
  );
  await audit(pool, req.user!.id, 'create', 'user', user.id, { email: b.email, role: b.role });
  res.status(201).json(user);
});

const editUser = z.object({
  name: z.string().trim().min(1).optional(),
  role: roleEnum.optional(),
  active: z.boolean().optional(),
  password: z.string().min(8, 'Use at least 8 characters').optional(),
});

settingsRouter.patch('/users/:id', admin, async (req, res) => {
  const id = Number(req.params.id);
  const b = editUser.parse(req.body);
  if (id === req.user!.id && (b.active === false || (b.role && b.role !== 'admin'))) {
    throw new HttpError(400, 'You cannot disable your own account or remove your own admin role');
  }
  const cur = await one('SELECT * FROM users WHERE id = $1', [id]);
  if (!cur) throw notFound('User');
  const hash = b.password ? await bcrypt.hash(b.password, 10) : cur.password_hash;
  const user = await one(
    'UPDATE users SET name=$1, role=$2, active=$3, password_hash=$4 WHERE id=$5 RETURNING id, name, email, role, active',
    [b.name ?? cur.name, b.role ?? cur.role, b.active ?? cur.active, hash, id],
  );
  await audit(pool, req.user!.id, 'update', 'user', id, { ...b, password: b.password ? '(reset)' : undefined });
  res.json(user);
});

// ---- Tax codes ----
const taxCode = z.object({
  code: z.string().trim().toUpperCase().min(1),
  description: z.string().trim().default(''),
  classification: z.enum(['IMPORT', 'EXPORT', 'LOCAL']),
});

settingsRouter.put('/tax-codes/:code', admin, async (req, res) => {
  const b = taxCode.parse({ ...req.body, code: req.params.code });
  const row = await one(
    `INSERT INTO tax_codes (code, description, classification) VALUES ($1,$2,$3)
     ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, classification = EXCLUDED.classification RETURNING *`,
    [b.code, b.description, b.classification],
  );
  await audit(pool, req.user!.id, 'upsert', 'tax_code', b.code, b);
  res.json(row);
});

settingsRouter.delete('/tax-codes/:code', admin, async (req, res) => {
  await pool.query('DELETE FROM tax_codes WHERE code = $1', [String(req.params.code).toUpperCase()]);
  await audit(pool, req.user!.id, 'delete', 'tax_code', String(req.params.code));
  res.json({ ok: true });
});

// ---- Payment accounts ----
const account = z.object({
  name: z.string().trim().min(1),
  type: z.string().trim().default(''),
  direction: z.enum(['IMPORT', 'EXPORT', 'BOTH']),
  active: z.boolean().default(true),
});

settingsRouter.post('/payment-accounts', admin, async (req, res) => {
  const b = account.parse(req.body);
  const row = await one('INSERT INTO payment_accounts (name, type, direction, active) VALUES ($1,$2,$3,$4) RETURNING *', [
    b.name, b.type, b.direction, b.active,
  ]);
  await audit(pool, req.user!.id, 'create', 'payment_account', row.id, b);
  res.status(201).json(row);
});

settingsRouter.patch('/payment-accounts/:id', admin, async (req, res) => {
  const b = account.parse(req.body);
  const row = await one('UPDATE payment_accounts SET name=$1, type=$2, direction=$3, active=$4 WHERE id=$5 RETURNING *', [
    b.name, b.type, b.direction, b.active, Number(req.params.id),
  ]);
  if (!row) throw notFound('Payment account');
  await audit(pool, req.user!.id, 'update', 'payment_account', row.id, b);
  res.json(row);
});

// ---- Activity templates (the clearance / export steps) ----
const template = z.object({ name: z.string().trim().min(1), payment_account_id: z.number().int().nullable() });

settingsRouter.patch('/activity-templates/:id', admin, async (req, res) => {
  const b = template.parse(req.body);
  const row = await one('UPDATE activity_templates SET name=$1, payment_account_id=$2 WHERE id=$3 RETURNING *', [
    b.name, b.payment_account_id, Number(req.params.id),
  ]);
  if (!row) throw notFound('Activity step');
  await audit(pool, req.user!.id, 'update', 'activity_template', row.id, b);
  res.json(row);
});

// ---- Approved freight forwarder registry ----
const forwarder = z.object({
  name: z.string().trim().min(1),
  contact_name: z.string().trim().default(''),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().email()]).default(''),
  phone: z.string().trim().default(''),
  modes: z.string().trim().default('Sea, Air'),
  active: z.boolean().default(true),
});

settingsRouter.post('/forwarders', admin, async (req, res) => {
  const b = forwarder.parse(req.body);
  const row = await one('INSERT INTO freight_forwarders (name, contact_name, email, phone, modes, active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *', [
    b.name, b.contact_name, b.email, b.phone, b.modes, b.active,
  ]);
  await audit(pool, req.user!.id, 'create', 'freight_forwarder', row.id, b);
  res.status(201).json(row);
});

settingsRouter.patch('/forwarders/:id', admin, async (req, res) => {
  const b = forwarder.parse(req.body);
  const row = await one('UPDATE freight_forwarders SET name=$1, contact_name=$2, email=$3, phone=$4, modes=$5, active=$6 WHERE id=$7 RETURNING *', [
    b.name, b.contact_name, b.email, b.phone, b.modes, b.active, Number(req.params.id),
  ]);
  if (!row) throw notFound('Freight forwarder');
  await audit(pool, req.user!.id, 'update', 'freight_forwarder', row.id, b);
  res.json(row);
});
