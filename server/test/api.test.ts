import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { seedBase } from '../src/seed.js';

const app = createApp({ logRequests: false });
const agents: Record<string, ReturnType<typeof request.agent>> = {};

async function login(email: string, password: string) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return agent;
}

beforeAll(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(() => {});
  await seedBase(() => {});
  agents.admin = await login('admin@test.local', 'AdminPass123');
  for (const [name, role] of [['Cara Customs', 'customs'], ['Leo Logistics', 'logistics'], ['Fay Finance', 'finance']]) {
    const res = await agents.admin.post('/api/settings/users').send({ name, email: `${role}@test.local`, role, password: 'Password123' });
    expect(res.status).toBe(201);
    agents[role] = await login(`${role}@test.local`, 'Password123');
  }
});

afterAll(async () => {
  await pool.end();
});

const PO_CSV = [
  'DocNum,CardName,DocDate,DocDueDate,DocTotal,Incoterms,Project,TaxCode,U_ConsNo,U_BL,U_Vessel,U_QtyPct',
  'PO-T-1,Siemens AG,2025-07-01,2025-08-10,142000,CIF,PRJ-07,IMPVAT,1,BL-1,MSC A,60',
  'PO-T-1,Siemens AG,2025-07-01,2025-08-10,142000,CIF,PRJ-07,IMPVAT,2,BL-2,MSC B,40',
  'PO-T-2,Bosch GmbH,2025-07-03,2025-08-18,87500,FOB,PRJ-05,IMPVAT,,,,',
  'PO-T-3,Local Co,2025-07-03,2025-08-18,1000,DAP,PRJ-01,STD5,,,,',
].join('\n');

describe('auth and roles', () => {
  it('rejects bad passwords and anonymous calls', async () => {
    expect((await request(app).post('/api/auth/login').send({ email: 'admin@test.local', password: 'nope' })).status).toBe(401);
    expect((await request(app).get('/api/pos')).status).toBe(401);
  });

  it('blocks roles from actions outside their permissions', async () => {
    expect((await agents.finance.post('/api/uploads').field('type', 'PO').attach('file', Buffer.from(PO_CSV), 'po.csv')).status).toBe(403);
    expect((await agents.logistics.get('/api/reports/summary')).status).toBe(403);
    expect((await agents.customs.get('/api/settings/users')).status).toBe(403);
  });
});

describe('import workflow', () => {
  let poId: number;
  let clearanceId: number;

  it('uploads a SAP PO file and classifies documents', async () => {
    const res = await agents.logistics.post('/api/uploads').field('type', 'PO').attach('file', Buffer.from(PO_CSV), 'SAP_PO.csv');
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(2);
    expect(res.body.local).toEqual(['PO-T-3']);
    expect(res.body.upload.partial_count).toBe(1);
    const list = await agents.customs.get('/api/pos');
    const po = list.body.find((p: any) => p.po_number === 'PO-T-1');
    expect(po).toMatchObject({ is_partial: true, ship_status: 'Partial', consignment_count: 2, clearance_status: 'Not Started' });
    poId = po.id;
  });

  it('re-uploading keeps shipment progress', async () => {
    const po = (await agents.logistics.get(`/api/pos/${poId}`)).body;
    await agents.logistics.patch(`/api/pos/${poId}/consignments/${po.consignments[0].id}`).send({ arrived: true });
    const res = await agents.logistics.post('/api/uploads').field('type', 'PO').attach('file', Buffer.from(PO_CSV), 'SAP_PO.csv');
    expect(res.body.created).toBe(0);
    const again = (await agents.logistics.get(`/api/pos/${poId}`)).body;
    expect(again.consignments[0].arrived).toBe(true);
  });

  it('opens one clearance per arrived consignment of a partial PO', async () => {
    const po = (await agents.customs.get(`/api/pos/${poId}`)).body;
    const [c1, c2] = po.consignments;
    expect((await agents.customs.post(`/api/pos/${poId}/clearance`)).status).toBe(400); // must pick a consignment
    expect((await agents.customs.post(`/api/pos/${poId}/clearance`).send({ consignment_id: c2.id })).status).toBe(400); // not arrived
    const res = await agents.customs.post(`/api/pos/${poId}/clearance`).send({ consignment_id: c1.id });
    expect(res.status).toBe(201);
    expect(res.body.ref).toMatch(/^CLR-\d{4}-\d{4}$/);
    expect(res.body.consignment_seq).toBe(1);
    clearanceId = res.body.id;
    expect((await agents.customs.post(`/api/pos/${poId}/clearance`).send({ consignment_id: c1.id })).status).toBe(409);
    expect((await agents.logistics.patch(`/api/pos/${poId}/consignments/${c1.id}`).send({ arrived: false })).status).toBe(409);
    const clr = (await agents.customs.get(`/api/clearances/${clearanceId}`)).body;
    expect(clr).toMatchObject({ po_number: 'PO-T-1', consignment_seq: 1, consignment_total: 2, bl_awb: 'BL-1' });
    expect(clr.activities.map((a: any) => a.name)).toEqual([
      'DO Payment', 'MOFA / Duty Exemption', 'BOE (Customs Declaration)', 'Duty Deposit', 'Port Charges', 'Freight Invoice',
    ]);
    expect(clr.activities[0].account_name).toBe('ALAAN Corporate Card');
    const after = (await agents.customs.get(`/api/pos/${poId}`)).body;
    expect(after.clearance_status).toBe('In Progress');
    expect(after.consignments[0].clearance_ref).toBe(res.body.ref);
    expect(after.consignments[1].clearance_ref).toBeNull();
  });

  it('records steps with receipts, refuses early completion, then posts costs', async () => {
    const acts = (await agents.customs.get(`/api/clearances/${clearanceId}`)).body.activities;
    const first = await agents.customs
      .patch(`/api/activities/${acts[0].id}`)
      .field('status', 'done').field('reference', 'DO-1').field('amount', '850').field('paid_on', '2025-07-01')
      .attach('receipt', Buffer.from('%PDF-1.4 test'), { filename: 'do.pdf', contentType: 'application/pdf' });
    expect(first.status).toBe(200);
    expect(first.body.receipt_name).toBe('do.pdf');
    const file = await agents.finance.get(`/api/files/${first.body.receipt_file_id}`);
    expect(file.status).toBe(200);

    expect((await agents.logistics.patch(`/api/activities/${acts[1].id}`).field('status', 'na')).status).toBe(403);
    expect((await agents.customs.patch(`/api/activities/${acts[1].id}`).field('status', 'done')).status).toBe(400);
    expect((await agents.customs.post(`/api/clearances/${clearanceId}/complete`)).status).toBe(400);

    await agents.customs.patch(`/api/activities/${acts[1].id}`).field('status', 'na');
    await agents.customs.patch(`/api/activities/${acts[2].id}`).field('status', 'done').field('reference', 'BOE-1').field('amount', '4200');
    await agents.customs.patch(`/api/activities/${acts[3].id}`).field('status', 'na');
    await agents.customs.patch(`/api/activities/${acts[4].id}`).field('status', 'done').field('reference', 'DPW-1').field('amount', '2100');
    await agents.customs.patch(`/api/activities/${acts[5].id}`).field('status', 'done').field('reference', 'TT-1').field('amount', '14400');

    const done = await agents.customs.post(`/api/clearances/${clearanceId}/complete`);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ project_code: 'PRJ-07', total: 21550 });
    expect((await agents.customs.patch(`/api/activities/${acts[0].id}`).field('status', 'na')).status).toBe(409);
  });

  it('reports posted costs by project and account, and exports CSV', async () => {
    const s = (await agents.finance.get('/api/reports/summary')).body;
    expect(s.totals.import_total).toBe(21550);
    expect(s.byProject[0]).toMatchObject({ project_code: 'PRJ-07', total: 21550 });
    expect(s.byAccount.find((a: any) => a.account === 'TT (Bank Transfer)').total).toBe(14400);
    const csv = await agents.finance.get('/api/reports/postings.csv');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('PRJ-07');
    expect(csv.text.trim().split('\n')).toHaveLength(5);
  });
});

describe('partial shipment traceability', () => {
  it('clears the second consignment separately and rolls up to the PO', async () => {
    const po = (await agents.logistics.get('/api/pos?q=PO-T-1')).body[0];
    expect(po.clearance_status).toBe('Partially Cleared');
    const detail = (await agents.logistics.get(`/api/pos/${po.id}`)).body;
    const c2 = detail.consignments[1];
    await agents.logistics.patch(`/api/pos/${po.id}/consignments/${c2.id}`).send({ arrived: true });
    const marked = (await agents.logistics.get(`/api/pos/${po.id}`)).body.consignments[1];
    expect(marked).toMatchObject({ arrived: true, bl_awb: 'BL-2', vessel: 'MSC B', qty_pct: 40 }); // details kept
    const res = await agents.customs.post(`/api/pos/${po.id}/clearance`).send({ consignment_id: c2.id });
    expect(res.status).toBe(201);
    const clr = (await agents.customs.get(`/api/clearances/${res.body.id}`)).body;
    expect(clr.consignment_seq).toBe(2);
    expect(clr.siblings.map((x: any) => x.consignment_seq)).toEqual([1]);
    for (const a of clr.activities) {
      await agents.customs.patch(`/api/activities/${a.id}`).field('status', 'done').field('reference', `C2-${a.seq}`).field('amount', '10');
    }
    expect((await agents.customs.post(`/api/clearances/${res.body.id}/complete`)).status).toBe(200);
    const after = (await agents.logistics.get(`/api/pos/${po.id}`)).body;
    expect(after.clearance_status).toBe('Cleared');
    expect(after.clearances).toHaveLength(2);
    const csv = (await agents.finance.get('/api/reports/postings.csv')).text;
    expect(csv).toContain('PO-T-1,Consignment 2,');
  });

  it('clears a full shipment as a whole and moves it to consignment 1 on split', async () => {
    const po = (await agents.logistics.get('/api/pos?q=PO-T-2')).body[0];
    expect((await agents.customs.post(`/api/pos/${po.id}/clearance`)).status).toBe(400); // not arrived
    await agents.logistics.patch(`/api/pos/${po.id}/shipment`).send({ ship_status: 'Arrived' });
    const res = await agents.customs.post(`/api/pos/${po.id}/clearance`);
    expect(res.status).toBe(201);
    expect((await agents.logistics.post(`/api/pos/${po.id}/consignments`).send({ bl_awb: 'X' })).status).toBe(400);
    const split = await agents.logistics.post(`/api/pos/${po.id}/split`);
    expect(split.body.consignments[0]).toMatchObject({ seq: 1, clearance_ref: res.body.ref });
  });
});

describe('export workflow', () => {
  it('uploads SOs, runs the five export steps and completes', async () => {
    const csv = 'DocNum,CardName,DocDueDate,DocTotal,Project,TaxCode,Destination\nSO-T-1,Gulf Trading,2025-08-15,45000,PRJ-04,EXPZERO,Kuwait\n';
    const up = await agents.logistics.post('/api/uploads').field('type', 'SO').attach('file', Buffer.from(csv), 'so.csv');
    expect(up.status).toBe(201);
    const so = (await agents.logistics.get('/api/sos')).body.find((s: any) => s.so_number === 'SO-T-1');
    const started = await agents.logistics.post(`/api/sos/${so.id}/activities`);
    expect(started.status).toBe(201);
    expect(started.body.activities).toHaveLength(5);
    expect(started.body.doc_status).toBe('In Progress');
    for (const a of started.body.activities) {
      await agents.customs.patch(`/api/activities/${a.id}`).field('status', 'done').field('reference', `R-${a.seq}`).field('amount', '100');
    }
    const done = await agents.logistics.post(`/api/sos/${so.id}/complete`);
    expect(done.body).toMatchObject({ project_code: 'PRJ-04', total: 500 });
    const s = (await agents.admin.get('/api/reports/summary')).body;
    expect(s.totals.export_total).toBe(500);
  });
});

describe('settings', () => {
  it('lets admins map new tax codes and edit steps', async () => {
    expect((await agents.admin.put('/api/settings/tax-codes/impzero').send({ description: 'Import zero', classification: 'IMPORT' })).status).toBe(200);
    const codes = (await agents.customs.get('/api/settings/tax-codes')).body;
    expect(codes.map((c: any) => c.code)).toContain('IMPZERO');
    const tpl = (await agents.admin.get('/api/settings/activity-templates')).body[0];
    const res = await agents.admin.patch(`/api/settings/activity-templates/${tpl.id}`).send({ name: 'DO Payment', payment_account_id: tpl.payment_account_id });
    expect(res.status).toBe(200);
  });

  it('stops admins from locking themselves out', async () => {
    const me = (await agents.admin.get('/api/auth/me')).body;
    expect((await agents.admin.patch(`/api/settings/users/${me.id}`).send({ active: false })).status).toBe(400);
  });
});
