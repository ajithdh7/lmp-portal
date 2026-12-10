import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { seedBase } from '../src/seed.js';
import { resetMailer } from '../src/mailer.js';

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

describe('Incoterms shipment follow-up (FR-IMP-003..005)', () => {
  const CSV = [
    'DocNum,CardName,DocDate,DocDueDate,DocTotal,Incoterms,Project,TaxCode,U_ConsNo,U_BL,U_Vessel,U_QtyPct',
    'PO-F-1,Danfoss,2025-07-01,2099-08-10,5000,FOB,PRJ-11,IMPVAT,,,,',
    'PO-F-2,Hitachi,2025-07-01,2099-08-10,9000,CIF,PRJ-07,IMPVAT,1,,,50',
    'PO-F-2,Hitachi,2025-07-01,2099-08-10,9000,CIF,PRJ-07,IMPVAT,2,,,50',
    'PO-F-3,NoTerm Co,2025-07-01,2099-08-10,100,,PRJ-01,IMPVAT,,,,',
  ].join('\n');
  const ids: Record<string, number> = {};
  let ffId: number;

  it('routes each PO by its Incoterm', async () => {
    expect((await agents.logistics.post('/api/uploads').field('type', 'PO').attach('file', Buffer.from(CSV), 'po.csv')).status).toBe(201);
    const list = (await agents.logistics.get('/api/pos?q=PO-F-')).body;
    for (const p of list) ids[p.po_number] = p.id;
    const by = (n: string) => list.find((p: any) => p.po_number === n).followup;
    expect(by('PO-F-1')).toMatchObject({ workflow: 'booking', state: 'freight_to_arrange', needs_action: true });
    expect(by('PO-F-1').rule.freight).toBe('Buyer (Company)');
    expect(by('PO-F-2')).toMatchObject({ workflow: 'supplier', state: 'awaiting_supplier_link' });
    expect(by('PO-F-2').targets).toHaveLength(2);
    expect(by('PO-F-3').state).toBe('unknown_incoterm');
    const rules = (await agents.customs.get('/api/settings/incoterms')).body;
    expect(rules.find((r: any) => r.codes.includes('DDP'))).toMatchObject({ workflow: 'supplier', monitorOnly: true });
    const dash = (await agents.logistics.get('/api/dashboard')).body;
    expect(dash.alerts.freightToArrange.map((r: any) => r.po_number)).toEqual(expect.arrayContaining(['PO-F-1', 'PO-F-3']));
  });

  it('books an approved forwarder for buyer-responsible terms and confirms it', async () => {
    // Only admins manage the registry.
    expect((await agents.logistics.post('/api/settings/forwarders').send({ name: 'X' })).status).toBe(403);
    const ff = await agents.admin.post('/api/settings/forwarders').send({ name: 'Creek Freight', email: 'ops@creek.example' });
    expect(ff.status).toBe(201);
    ffId = ff.body.id;
    const booking = { forwarder_id: ffId, mode: 'Sea', origin: 'Hamburg', destination: 'Jebel Ali', cargo_ready_date: '2099-07-20', cargo_details: '3 crates' };
    // Wrong workflow for a CIF PO; finance cannot book.
    expect((await agents.logistics.post(`/api/pos/${ids['PO-F-2']}/bookings`).send({ ...booking, consignment_id: null })).status).toBe(400);
    expect((await agents.finance.post(`/api/pos/${ids['PO-F-1']}/bookings`).send(booking)).status).toBe(403);
    let r = await agents.logistics.post(`/api/pos/${ids['PO-F-1']}/bookings`).send(booking);
    expect(r.status).toBe(201);
    expect(r.body.followup.state).toBe('booking_requested');
    expect((await agents.logistics.post(`/api/pos/${ids['PO-F-1']}/bookings`).send(booking)).status).toBe(409);
    const bid = r.body.bookings[0].id;
    expect((await agents.logistics.post(`/api/pos/${ids['PO-F-1']}/bookings/${bid}/confirm`).send({ booking_ref: 'BK-1', vessel: 'Maersk K', etd: '2099-07-25', eta: '2099-07-20' })).status).toBe(400);
    r = await agents.logistics.post(`/api/pos/${ids['PO-F-1']}/bookings/${bid}/confirm`).send({ booking_ref: 'BK-1', vessel: 'Maersk K', etd: '2099-07-25', eta: '2099-08-12' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ vessel: 'Maersk K', etd: '2099-07-25', eta: '2099-08-12' });
    expect(r.body.followup).toMatchObject({ state: 'booked', needs_action: false });
  });

  it('flags customs pre-filing 3 days before ETA', async () => {
    const soon = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
    const r = await agents.logistics.patch(`/api/pos/${ids['PO-F-1']}/shipment`).send({ eta: soon });
    expect(r.body.followup.prefiling).toBe(true);
    expect(r.body.vessel).toBe('Maersk K'); // other details kept
    const dash = (await agents.logistics.get('/api/dashboard')).body;
    expect(dash.alerts.preFiling.some((x: any) => x.po_number === 'PO-F-1')).toBe(true);
  });

  it('runs the supplier notification flow per consignment and notifies the Logistics Officer', async () => {
    const po = (await agents.logistics.get(`/api/pos/${ids['PO-F-2']}`)).body;
    const c2 = po.consignments[1].id;
    expect((await agents.logistics.post(`/api/pos/${ids['PO-F-2']}/supplier-links`).send({})).status).toBe(400); // partial: needs consignment
    expect((await agents.logistics.post(`/api/pos/${ids['PO-F-1']}/supplier-links`).send({})).status).toBe(400); // FOB: wrong workflow
    let r = await agents.logistics.post(`/api/pos/${ids['PO-F-2']}/supplier-links`).send({ consignment_id: c2, supplier_email: 'ship@hitachi.example' });
    expect(r.status).toBe(201);
    expect((await agents.logistics.post(`/api/pos/${ids['PO-F-2']}/supplier-links`).send({ consignment_id: c2 })).status).toBe(409);
    const notice = r.body.supplier_notices[0];
    const token = notice.token;

    // The supplier needs no account; the link shows only this shipment.
    const pub = request(app);
    expect((await pub.get('/api/supplier/not-a-real-token-123456789')).status).toBe(404);
    const v = await pub.get(`/api/supplier/${token}`);
    expect(v.body).toMatchObject({ po_number: 'PO-F-2', consignment_seq: 2, status: 'Awaiting Supplier' });
    expect(v.body.value).toBeUndefined();
    expect((await pub.post(`/api/supplier/${token}`).send({ ship_date: '2099-07-01', bl_awb: '', etd: '2099-07-02', eta: '2099-07-30', mode: 'Sea', vessel: 'X' })).status).toBe(400);
    // Attachments: 5 MB in total per notification, PDF/image/Word/Excel only, a document type is required.
    const pdf = Buffer.from('%PDF-1.4 test bill of lading');
    const MB = 1024 * 1024;
    const put = (type: string, buf: Buffer, name: string, mime = 'application/pdf') =>
      pub.post(`/api/supplier/${token}/files`).field('doc_type', type).attach('file', buf, { filename: name, contentType: mime });
    expect((await put('Bill of Lading / AWB', Buffer.alloc(5 * MB + 1), 'big.pdf')).status).toBe(413);
    expect((await put('Bill of Lading / AWB', Buffer.from('MZ'), 'x.exe', 'application/x-msdownload')).status).toBe(400);
    expect((await put('Selfie', pdf, 'bl.pdf')).status).toBe(400);
    let up = await put('Bill of Lading / AWB', pdf, 'BL-HLCU.pdf');
    expect(up.status).toBe(201);
    up = await put('Packing List', pdf, 'wrong.pdf');
    expect(up.body.files).toHaveLength(2);
    up = await pub.delete(`/api/supplier/${token}/files/${up.body.files[1].id}`);
    expect(up.body.files.map((f: any) => f.original_name)).toEqual(['BL-HLCU.pdf']);
    // 3 MB fits, then another 3 MB would pass the 5 MB total and is refused; filling exactly to 5 MB is fine.
    expect((await put('Commercial Invoice', Buffer.alloc(3 * MB), 'invoice.pdf')).status).toBe(201);
    const over = await put('Packing List', Buffer.alloc(3 * MB), 'packing.pdf');
    expect(over.status).toBe(413);
    expect(over.body.error).toContain('total 5 MB');
    up = await pub.get(`/api/supplier/${token}`);
    const left = up.body.max_total_bytes - up.body.used_bytes;
    expect((await put('Packing List', Buffer.alloc(left), 'packing.pdf')).status).toBe(201);
    expect((await put('Other', Buffer.from('x'), 'one-byte.pdf')).status).toBe(413);
    expect((await pub.get(`/api/supplier/${token}`)).body.used_bytes).toBe(5 * MB);
    const sub = { ship_date: '2099-07-01', bl_awb: 'HLCU-1234', etd: '2099-07-02', eta: '2099-07-30', mode: 'Sea', vessel: 'Hapag Express' };
    expect((await pub.post(`/api/supplier/${token}`).send(sub)).status).toBe(200);
    expect((await pub.post(`/api/supplier/${token}`).send(sub)).status).toBe(409);

    const notes = (await agents.logistics.get('/api/notifications')).body;
    expect(notes.unread).toBeGreaterThan(0);
    expect(notes.items[0].title).toContain('PO-F-2 consignment 2');

    r = await agents.logistics.get(`/api/pos/${ids['PO-F-2']}`);
    expect(r.body.followup.targets[1].state).toBe('supplier_submitted');
    // Ask for a correction, supplier resubmits, LO confirms: details land on consignment 2 only.
    expect((await agents.logistics.post(`/api/pos/${ids['PO-F-2']}/supplier-links/${notice.id}/review`).send({ action: 'correction', note: '' })).status).toBe(400);
    r = await agents.logistics.post(`/api/pos/${ids['PO-F-2']}/supplier-links/${notice.id}/review`).send({ action: 'correction', note: 'BL number is incomplete' });
    expect((await pub.get(`/api/supplier/${token}`)).body).toMatchObject({ status: 'Correction Requested', review_note: 'BL number is incomplete' });
    expect((await pub.post(`/api/supplier/${token}`).send({ ...sub, bl_awb: 'HLCU-1234567' })).status).toBe(200);
    r = await agents.logistics.post(`/api/pos/${ids['PO-F-2']}/supplier-links/${notice.id}/review`).send({ action: 'confirm' });
    expect(r.status).toBe(200);
    expect(r.body.consignments[1]).toMatchObject({ bl_awb: 'HLCU-1234567', vessel: 'Hapag Express', etd: '2099-07-02', eta: '2099-07-30' });
    expect(r.body.consignments[0].bl_awb).toBe('');
    expect(r.body.documents.map((d: any) => d.doc_type)).toEqual(expect.arrayContaining(['Bill of Lading / AWB', 'Commercial Invoice']));
    expect(r.body.supplier_notices[0].files).toHaveLength(3);
    // Closed link: no more changes to attachments.
    expect((await pub.post(`/api/supplier/${token}/files`).field('doc_type', 'Other').attach('file', pdf, { filename: 'late.pdf', contentType: 'application/pdf' })).status).toBe(409);
    expect(r.body.followup.targets[1].state).toBe('supplier_confirmed');
    expect(r.body.followup.targets[0].state).toBe('awaiting_supplier_link');
    expect((await pub.post(`/api/supplier/${token}`).send(sub)).status).toBe(409);
  });

  it('lets the LO set a missing Incoterm, then revoke a link', async () => {
    let r = await agents.logistics.patch(`/api/pos/${ids['PO-F-3']}/details`).send({ incoterms: 'ddp' });
    expect(r.body.incoterms).toBe('DDP');
    expect(r.body.followup.state).toBe('monitor_arrival');
    r = await agents.logistics.post(`/api/pos/${ids['PO-F-3']}/supplier-links`).send({});
    const n = r.body.supplier_notices[0];
    r = await agents.logistics.post(`/api/pos/${ids['PO-F-3']}/supplier-links/${n.id}/revoke`);
    expect(r.body.supplier_notices[0].status).toBe('Revoked');
    expect((await request(app).get(`/api/supplier/${n.token}`)).status).toBe(404);
  });
});

describe('sending booking requests and supplier links', () => {
  it('prepares in Outlook without mail setup, sends by email once set up, and logs both on the PO', async () => {
    const list = (await agents.logistics.get('/api/pos?q=PO-F-')).body;
    const fob = list.find((p: any) => p.po_number === 'PO-F-1');
    // PO-F-1's booking was confirmed earlier; cancel it and make a new request.
    let po = (await agents.logistics.get(`/api/pos/${fob.id}`)).body;
    await agents.logistics.post(`/api/pos/${fob.id}/bookings/${po.bookings[0].id}/cancel`);
    const ff = (await agents.admin.get('/api/settings/forwarders')).body[0];
    po = (await agents.logistics.post(`/api/pos/${fob.id}/bookings`).send({ forwarder_id: ff.id, mode: 'Air', origin: 'Nordborg', destination: 'DXB', cargo_details: '2 pallets' })).body;
    const bid = po.bookings.find((b: any) => b.status === 'Requested').id;
    const url = `/api/pos/${fob.id}/bookings/${bid}/message`;

    delete process.env.MAIL_TRANSPORT; resetMailer();
    let m = await agents.logistics.get(url);
    expect(m.body).toMatchObject({ to: 'ops@creek.example', can_send: false });
    expect(m.body.subject).toContain('Freight booking request: PO-F-1');
    expect(m.body.body).toContain('Cargo details: 2 pallets');
    expect((await agents.finance.get(url)).status).toBe(403);
    expect((await agents.logistics.post(url).send({ method: 'lmp_email' })).status).toBe(400);
    po = (await agents.logistics.post(url).send({ method: 'outlook' })).body;
    expect(po.bookings.find((b: any) => b.id === bid).last_message).toMatchObject({ method: 'outlook', status: 'prepared' });

    process.env.MAIL_TRANSPORT = 'json'; resetMailer();
    expect((await agents.logistics.get(url)).body.can_send).toBe(true);
    expect((await agents.logistics.post(url).send({ method: 'lmp_email', to: 'not-an-email' })).status).toBe(400);
    po = (await agents.logistics.post(url).send({ method: 'lmp_email' })).body;
    expect(po.messages[0]).toMatchObject({ kind: 'booking_request', method: 'lmp_email', status: 'sent', to_addr: 'ops@creek.example', cc_addr: 'logistics@test.local' });
    expect(po.messages).toHaveLength(2);

    // Supplier link email carries the public link.
    const ddp = list.find((p: any) => p.po_number === 'PO-F-3');
    po = (await agents.logistics.post(`/api/pos/${ddp.id}/supplier-links`).send({ supplier_email: 'ship@noterm.example' })).body;
    const n = po.supplier_notices.find((x: any) => x.status === 'Awaiting Supplier');
    const surl = `/api/pos/${ddp.id}/supplier-links/${n.id}/message`;
    m = await agents.logistics.get(surl).set('Origin', 'https://uat.example');
    expect(m.body.body).toContain(`https://uat.example/supplier/${n.token}`);
    po = (await agents.logistics.post(surl).set('Origin', 'https://uat.example').send({ method: 'lmp_email' })).body;
    expect(po.supplier_notices.find((x: any) => x.id === n.id).last_message.status).toBe('sent');
    // A confirmed booking cannot be re-sent.
    await agents.logistics.post(`/api/pos/${fob.id}/bookings/${bid}/confirm`).send({ booking_ref: 'B2', vessel: 'EK1', etd: '2099-07-25', eta: '2099-07-26' });
    expect((await agents.logistics.get(url)).status).toBe(400);
    delete process.env.MAIL_TRANSPORT; resetMailer();
  });
});

describe('freight forwarder request for quotation', () => {
  it('sends one RFQ to several forwarders with the packing list, records quotes and awards a booking', async () => {
    const CSV = [
      'DocNum,CardName,DocDate,DocDueDate,DocTotal,Incoterms,Project,TaxCode',
      'PO-R-1,Danfoss,2025-07-01,2099-08-10,5000,FOB,PRJ-11,IMPVAT',
      'PO-R-2,Hitachi,2025-07-01,2099-08-10,9000,CIF,PRJ-07,IMPVAT',
    ].join('\n');
    expect((await agents.logistics.post('/api/uploads').field('type', 'PO').attach('file', Buffer.from(CSV), 'po.csv')).status).toBe(201);
    const list = (await agents.logistics.get('/api/pos?q=PO-R-')).body;
    const fob = list.find((p: any) => p.po_number === 'PO-R-1').id;
    const cif = list.find((p: any) => p.po_number === 'PO-R-2').id;
    const ffs: number[] = [];
    for (const [name, email] of [['RFQ One', 'one@ff.example'], ['RFQ Two', 'two@ff.example'], ['RFQ NoMail', '']]) {
      ffs.push((await agents.admin.post('/api/settings/forwarders').send({ name, email })).body.id);
    }
    const form = (po: number, ids: number[]) => agents.logistics.post(`/api/pos/${po}/rfqs`)
      .field('forwarder_ids', ids.join(',')).field('mode', 'Sea').field('origin', 'Aarhus').field('destination', 'Jebel Ali')
      .field('cargo_ready_date', '2099-07-20').field('quote_due', '2099-07-10').field('cargo_details', '1x20ft');
    expect((await form(fob, [])).status).toBe(400);
    expect((await form(cif, [ffs[0]])).status).toBe(400); // supplier arranges freight
    expect((await form(fob, [ffs[0]]).attach('packing_list', Buffer.from('MZ'), { filename: 'x.exe', contentType: 'application/x-msdownload' })).status).toBe(400);
    let r = await form(fob, ffs).attach('packing_list', Buffer.from('%PDF packing'), { filename: 'PL-7781.pdf', contentType: 'application/pdf' });
    expect(r.status).toBe(201);
    expect(r.body.documents.some((d: any) => d.doc_type === 'Packing List' && d.original_name === 'PL-7781.pdf')).toBe(true);
    expect(r.body.followup).toMatchObject({ state: 'quotes_requested', label: 'Quotes requested · 0/3 quoted' });
    expect((await form(fob, [ffs[0]])).status).toBe(409); // one open RFQ per shipment
    const rfq = r.body.rfqs[0];

    // Preview, then send by LMP email: one separate email per forwarder, the one without email is reported.
    const msg = (await agents.logistics.get(`/api/pos/${fob}/rfqs/${rfq.id}/message`)).body;
    expect(msg).toMatchObject({ attachment: 'PL-7781.pdf' });
    expect(msg.recipients).toHaveLength(3);
    expect(msg.body).toContain('Packing list: attached (PL-7781.pdf)');
    process.env.MAIL_TRANSPORT = 'json'; resetMailer();
    r = await agents.logistics.post(`/api/pos/${fob}/rfqs/${rfq.id}/send`).send({ method: 'lmp_email' });
    expect(r.body.summary).toEqual({ sent: ['RFQ One', 'RFQ Two'], failed: [], no_email: ['RFQ NoMail'] });
    const sent = r.body.po.messages.filter((m: any) => m.kind === 'rfq');
    expect(sent.map((m: any) => m.to_addr).sort()).toEqual(['one@ff.example', 'two@ff.example']);
    expect(sent[0].attachments).toBe('PL-7781.pdf');
    expect(r.body.po.rfqs[0].sent_count).toBe(2);
    delete process.env.MAIL_TRANSPORT; resetMailer();

    // Quotes, then award the cheapest: a booking request is created with the cargo details.
    const rec = (name: string) => r.body.po.rfqs[0].recipients.find((x: any) => x.name === name).id;
    const one = rec('RFQ One'), two = rec('RFQ Two'), none = rec('RFQ NoMail');
    expect((await agents.logistics.post(`/api/pos/${fob}/rfqs/${rfq.id}/award`).send({ recipient_id: one })).status).toBe(400); // no quote yet
    expect((await agents.logistics.put(`/api/pos/${fob}/rfqs/${rfq.id}/quotes/${one}`).send({ quote_amount: 0 })).status).toBe(400);
    await agents.logistics.put(`/api/pos/${fob}/rfqs/${rfq.id}/quotes/${one}`).send({ quote_amount: 4200, transit_days: 18 });
    await agents.logistics.put(`/api/pos/${fob}/rfqs/${rfq.id}/quotes/${two}`).send({ quote_amount: 3900, quote_currency: 'usd', transit_days: 21 });
    r = await agents.logistics.put(`/api/pos/${fob}/rfqs/${rfq.id}/quotes/${none}`).send({ quote_amount: 4500 });
    expect(r.body.followup.state).toBe('quotes_in');
    expect(r.body.rfqs[0].recipients.find((x: any) => x.name === 'RFQ Two')).toMatchObject({ quote_amount: 3900, quote_currency: 'USD' });
    expect((await agents.logistics.get('/api/dashboard')).body.alerts.quotesToAward.some((x: any) => x.po_number === 'PO-R-1')).toBe(true);
    r = await agents.logistics.post(`/api/pos/${fob}/rfqs/${rfq.id}/award`).send({ recipient_id: one });
    expect(r.body.rfqs[0]).toMatchObject({ status: 'Awarded' });
    expect(r.body.bookings[0]).toMatchObject({ status: 'Requested', forwarder_name: 'RFQ One', origin: 'Aarhus', destination: 'Jebel Ali' });
    expect(r.body.bookings[0].cargo_details).toContain('Quoted AED 4,200, 18 days transit');
    expect(r.body.followup.state).toBe('booking_requested');
    expect((await agents.logistics.put(`/api/pos/${fob}/rfqs/${rfq.id}/quotes/${two}`).send({ quote_amount: 1 })).status).toBe(400);
  });
});

describe('dashboard overview', () => {
  it('returns function bands, a pending queue and notifications, and honours the filters', async () => {
    const all = (await agents.logistics.get('/api/overview?period=all')).body;
    expect(all.filters.periods).toHaveProperty('month');
    expect(all.import.pipeline.map((p: any) => p.stage)).toEqual(['Awaiting dispatch', 'In transit', 'Arrived', 'In clearance', 'Cleared']);
    expect(all.vitals.pending).toBe(all.pending.length);
    expect(all.pending.length).toBeGreaterThan(0);
    expect(all.pending.every((p: any) => ['High', 'Medium', 'Low'].includes(p.priority) && p.link.startsWith('/'))).toBe(true);
    expect(all.notifications).toHaveProperty('unread');
    const prj = (await agents.logistics.get('/api/overview?period=all&project=NO-SUCH-PRJ')).body;
    expect(prj.vitals.open_pos).toBe(0);
    expect(prj.pending).toHaveLength(0);
    const exp = (await agents.logistics.get('/api/overview?trade=export')).body;
    expect(exp.import.show).toBe(false);
    expect(exp.pending.every((p: any) => ['Export', 'Customer'].includes(p.type))).toBe(true);
    expect((await agents.logistics.get('/api/overview?period=bogus')).status).toBe(400);
  });
});

describe('cost report', () => {
  it('rolls cost up to PO and SO, groups it by attribute and exports Excel and CSV', async () => {
    expect((await agents.logistics.get('/api/reports/cost')).status).toBe(403);
    const r = (await agents.finance.get('/api/reports/cost')).body;
    expect(r.kpis.total).toBeCloseTo(r.lines.reduce((s: number, l: any) => s + l.amount, 0));
    expect(r.kpis.total).toBeCloseTo(r.rollup.reduce((s: number, o: any) => s + o.total, 0));
    for (const d of ['project', 'category', 'account', 'partner', 'incoterm', 'month']) {
      expect(r.groups[d].reduce((s: number, g: any) => s + g.amount, 0)).toBeCloseTo(r.kpis.total);
    }
    const one = r.rollup[0];
    expect(Object.values(one.cats).reduce((s: number, v: any) => s + v, 0)).toBeCloseTo(one.total);
    const prj = (await agents.finance.get(`/api/reports/cost?project=${one.project}`)).body;
    expect(prj.lines.every((l: any) => l.project === one.project)).toBe(true);
    const posted = (await agents.finance.get('/api/reports/cost?basis=posted')).body;
    expect(posted.lines.every((l: any) => l.posted)).toBe(true);
    expect((await agents.finance.get('/api/reports/cost?from=nope')).status).toBe(400);
    const x = await agents.finance.get('/api/reports/cost.xlsx').buffer(true).parse((res, cb) => { const b: Buffer[] = []; res.on('data', (c: Buffer) => b.push(c)); res.on('end', () => cb(null, Buffer.concat(b))); });
    expect(x.status).toBe(200);
    expect(x.body.subarray(0, 2).toString()).toBe('PK');
    const csv = await agents.finance.get('/api/reports/rollup.csv');
    expect(csv.text.split('\n')[0]).toContain('Total cost (AED)');
    expect(csv.text).toContain(one.order_number);
    expect((await agents.finance.get('/api/reports/lines.csv')).text.split('\n').length).toBe(r.lines.length + 2);
  });
});

describe('export Incoterm routing (Fabtech as seller)', () => {
  it('routes each SO by Incoterm: forwarder booking with insurance, customer booking link, collection, quotes, alerts', async () => {
    const CSV = [
      'DocNum,CardName,DocDate,DocDueDate,DocTotal,Incoterms,Project,TaxCode,Destination',
      'SO-X-1,Gulf Trading,2025-07-01,2099-08-10,45000,FOB,PRJ-04,EXPZERO,Kuwait',
      'SO-X-2,Najd Steel,2025-07-01,2099-08-10,90000,CIF,PRJ-04,EXPZERO,Dammam',
      'SO-X-3,Oman Rigs,2025-07-01,2099-08-10,12000,EXW,PRJ-04,EXPZERO,Muscat',
      'SO-X-4,Qatar Pipe,2025-07-01,2099-08-10,15000,,PRJ-04,EXPZERO,Doha',
      'SO-X-5,Bahrain Gas,2025-07-01,2099-08-10,30000,DDP,PRJ-04,EXPZERO,Sitra',
    ].join('\n');
    expect((await agents.logistics.post('/api/uploads').field('type', 'SO').attach('file', Buffer.from(CSV), 'so.csv')).status).toBe(201);
    const list = (await agents.logistics.get('/api/sos?q=SO-X-')).body;
    const id = (n: string) => list.find((s: any) => s.so_number === n).id;
    const st = (n: string) => list.find((s: any) => s.so_number === n).followup.state;
    expect([st('SO-X-1'), st('SO-X-2'), st('SO-X-3'), st('SO-X-4'), st('SO-X-5')])
      .toEqual(['awaiting_customer_link', 'freight_to_arrange', 'awaiting_customer_link', 'unknown_incoterm', 'freight_to_arrange']);
    const exw = (await agents.logistics.get(`/api/sos/${id('SO-X-3')}`)).body;
    expect(exw.followup.label).toBe('Agree collection with the customer');
    expect(exw.followup.rule).toMatchObject({ freight: 'Buyer (Customer)', workflow: 'customer' });
    const ddp = (await agents.logistics.get(`/api/sos/${id('SO-X-5')}`)).body;
    expect(ddp.followup.rule).toMatchObject({ seller_import_clearance: true });
    expect((await agents.finance.post(`/api/sos/${id('SO-X-2')}/bookings`).send({})).status).toBe(403);

    // CIF: Fabtech books main freight and must insure the cargo.
    const cif = id('SO-X-2');
    const ff = (await agents.admin.post('/api/settings/forwarders').send({ name: 'Export FF', email: 'exp@ff.example' })).body.id;
    expect((await agents.logistics.post(`/api/sos/${cif}/customer-links`).send({})).status).toBe(400);
    let r = await agents.logistics.post(`/api/sos/${cif}/bookings`).send({ forwarder_id: ff, mode: 'Sea', origin: 'Jebel Ali', destination: 'Dammam' });
    expect(r.status).toBe(201);
    expect(r.body.followup.state).toBe('booking_requested');
    const bid = r.body.bookings[0].id;
    const msg = (await agents.logistics.get(`/api/sos/${cif}/bookings/${bid}/message`)).body;
    expect(msg.subject).toContain('Export booking request: SO-X-2');
    expect(msg.body).toContain('Cargo insurance');
    r = await agents.logistics.post(`/api/sos/${cif}/bookings/${bid}/message`).send({ method: 'outlook' });
    expect(r.body.messages[0]).toMatchObject({ kind: 'booking_request', status: 'prepared', so_id: cif });
    const conf = { booking_ref: 'BK-88', vessel: 'MSC Aurora', cutoff_date: '2099-08-05', etd: '2099-08-08', eta: '2099-08-12' };
    expect((await agents.logistics.post(`/api/sos/${cif}/bookings/${bid}/confirm`).send(conf)).status).toBe(400); // insurance missing
    r = await agents.logistics.post(`/api/sos/${cif}/bookings/${bid}/confirm`).send({ ...conf, insurance_ref: 'POL-1' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ booking_ref: 'BK-88', vessel: 'MSC Aurora', forwarder_name: 'Export FF', insurance_ref: 'POL-1' });
    expect(r.body.cutoff_date.slice(0, 10)).toBe('2099-08-05');
    expect(r.body.followup.state).toBe('booked');

    // DDP: request quotes from a forwarder, record, award -> booking request.
    const ddpId = id('SO-X-5');
    r = await agents.logistics.post(`/api/sos/${ddpId}/rfqs`).field('forwarder_ids', String(ff)).field('mode', 'Road').field('origin', 'Sharjah').field('destination', 'Sitra');
    expect(r.status).toBe(201);
    const rfq = r.body.rfqs[0];
    expect((await agents.logistics.get(`/api/sos/${ddpId}/rfqs/${rfq.id}/message`)).body.subject).toContain('Request for quotation: SO-X-5');
    await agents.logistics.put(`/api/sos/${ddpId}/rfqs/${rfq.id}/quotes/${rfq.recipients[0].id}`).send({ quote_amount: 3100, transit_days: 3 });
    r = await agents.logistics.post(`/api/sos/${ddpId}/rfqs/${rfq.id}/award`).send({ recipient_id: rfq.recipients[0].id });
    expect(r.body.followup.state).toBe('booking_requested');
    expect(r.body.bookings[0].cargo_details).toContain('AED 3,100');

    // FOB: the buyer's forwarder books; the customer sends the booking through a link.
    const fob = id('SO-X-1');
    expect((await agents.logistics.post(`/api/sos/${fob}/bookings`).send({ forwarder_id: ff, origin: 'a', destination: 'b' })).status).toBe(400);
    r = await agents.logistics.post(`/api/sos/${fob}/customer-links`).send({ customer_email: 'buyer@gulf.example' });
    expect(r.status).toBe(201);
    expect((await agents.logistics.post(`/api/sos/${fob}/customer-links`).send({})).status).toBe(409);
    const link = r.body.customer_links[0];
    const cm = (await agents.logistics.get(`/api/sos/${fob}/customer-links/${link.id}/message`)).body;
    expect(cm.to).toBe('buyer@gulf.example');
    expect(cm.body).toContain(`/customer/${link.token}`);
    const pub = request(app);
    expect((await pub.get(`/api/customer/${link.token}`)).body).toMatchObject({ so_number: 'SO-X-1', collection: false, status: 'Awaiting Customer' });
    const sub = { forwarder_name: 'Kuwait FF', forwarder_contact: 'ops@kff.example', mode: 'Sea', vessel: 'Maersk Kuwait', cutoff_date: '2099-08-04', etd: '2099-08-06', eta: '2099-08-09' };
    expect((await pub.post(`/api/customer/${link.token}`).send(sub)).status).toBe(400); // booking ref missing
    expect((await pub.post(`/api/customer/${link.token}/files`).field('doc_type', 'Booking Confirmation')
      .attach('file', Buffer.from('%PDF bk'), { filename: 'BK.pdf', contentType: 'application/pdf' })).status).toBe(201);
    expect((await pub.post(`/api/customer/${link.token}`).send({ ...sub, booking_ref: 'KW-1' })).status).toBe(200);
    let so = (await agents.logistics.get(`/api/sos/${fob}`)).body;
    expect(so.followup.state).toBe('customer_submitted');
    const notes = (await agents.logistics.get('/api/notifications')).body;
    expect(JSON.stringify(notes)).toContain('Customer booking details: SO-X-1');
    expect((await agents.logistics.post(`/api/sos/${fob}/customer-links/${link.id}/review`).send({ action: 'correction' })).status).toBe(400);
    await agents.logistics.post(`/api/sos/${fob}/customer-links/${link.id}/review`).send({ action: 'correction', note: 'Cut-off is 3 Aug' });
    expect((await pub.get(`/api/customer/${link.token}`)).body.review_note).toBe('Cut-off is 3 Aug');
    await pub.post(`/api/customer/${link.token}`).send({ ...sub, booking_ref: 'KW-1', cutoff_date: '2099-08-03' });
    so = (await agents.logistics.post(`/api/sos/${fob}/customer-links/${link.id}/review`).send({ action: 'confirm' })).body;
    expect(so).toMatchObject({ booking_ref: 'KW-1', forwarder_name: 'Kuwait FF', vessel: 'Maersk Kuwait' });
    expect(so.cutoff_date.slice(0, 10)).toBe('2099-08-03');
    expect(so.followup.state).toBe('customer_confirmed');
    expect(so.documents.some((d: any) => d.original_name === 'BK.pdf')).toBe(true);
    expect((await pub.post(`/api/customer/${link.token}`).send({ ...sub, booking_ref: 'X' })).status).toBe(409);

    // EXW: collection details only; then revoke closes the link.
    const exwId = id('SO-X-3');
    const l3 = (await agents.logistics.post(`/api/sos/${exwId}/customer-links`).send({})).body.customer_links[0];
    expect((await pub.get(`/api/customer/${l3.token}`)).body.collection).toBe(true);
    expect((await pub.post(`/api/customer/${l3.token}`).send({ forwarder_name: 'Muscat Movers', forwarder_contact: '+968 1234', mode: 'Road', collection_date: '2099-08-01' })).status).toBe(200);
    await agents.logistics.post(`/api/sos/${exwId}/customer-links/${l3.id}/revoke`);
    expect((await pub.get(`/api/customer/${l3.token}`)).status).toBe(404);

    // Shipment and dashboard.
    so = (await agents.logistics.patch(`/api/sos/${cif}/shipment`).send({ bl_awb: 'MSCU123', shipped: true })).body;
    expect(so.followup.state).toBe('shipped');
    const ov = (await agents.logistics.get('/api/overview?trade=export&period=all')).body;
    expect(ov.export.followup.freight_to_book).toBeGreaterThanOrEqual(1);
    expect(ov.pending.some((p: any) => p.ref === 'SO-X-4' && p.stage === 'Set Incoterm')).toBe(true);
    expect((await agents.logistics.get('/api/settings/export-incoterms')).body.rules).toHaveLength(7);
  });
});

describe('export activities per consignment', () => {
  it('runs export steps, completion and cost posting for each consignment, and rolls the SO up', async () => {
    const CSV = [
      'DocNum,CardName,DocDate,DocDueDate,DocTotal,Incoterms,Project,TaxCode,Destination,U_ConsNo,U_BOE,U_Carrier,U_QtyPct,U_DispatchDate,U_Weight',
      'SO-P-1,Split Co,2025-07-01,2099-08-10,60000,CIF,PRJ-21,EXPZERO,Doha,1,EB-1,Agility,60,2099-08-01,2 t',
      'SO-P-1,Split Co,2025-07-01,2099-08-10,60000,CIF,PRJ-21,EXPZERO,Doha,2,EB-2,Agility,40,2099-08-09,1 t',
    ].join('\n');
    expect((await agents.logistics.post('/api/uploads').field('type', 'SO').attach('file', Buffer.from(CSV), 'so.csv')).status).toBe(201);
    const id = (await agents.logistics.get('/api/sos?q=SO-P-1')).body[0].id;
    let so = (await agents.logistics.get(`/api/sos/${id}`)).body;
    expect(so.is_partial).toBe(true);
    const [c1, c2] = so.consignments;
    expect((await agents.logistics.post(`/api/sos/${id}/activities`).send({})).status).toBe(400); // choose the consignment
    so = (await agents.logistics.post(`/api/sos/${id}/activities`).send({ consignment_id: c1.id })).body;
    expect(so.activities.filter((a: any) => a.so_consignment_id === c1.id)).toHaveLength(5);
    expect((await agents.logistics.post(`/api/sos/${id}/activities`).send({ consignment_id: c1.id })).status).toBe(409);
    so = (await agents.logistics.post(`/api/sos/${id}/activities`).send({ consignment_id: c2.id })).body;
    expect(so.activities).toHaveLength(10);
    expect(so.consignments.map((c: any) => c.doc_status)).toEqual(['In Progress', 'In Progress']);
    // Finish consignment 1 only.
    expect((await agents.logistics.post(`/api/sos/${id}/complete`).send({ consignment_id: c1.id })).status).toBe(400); // steps open
    for (const a of so.activities.filter((x: any) => x.so_consignment_id === c1.id)) {
      await agents.customs.patch(`/api/activities/${a.id}`).field('status', 'done').field('reference', `C1-${a.seq}`).field('amount', '100');
    }
    const done = (await agents.logistics.post(`/api/sos/${id}/complete`).send({ consignment_id: c1.id })).body;
    expect(done).toMatchObject({ ref: 'SO-P-1/C1', consignment: 1, total: 500, so_status: 'Partially Completed' });
    so = (await agents.logistics.get(`/api/sos/${id}`)).body;
    expect(so.doc_status).toBe('Partially Completed');
    const locked = so.activities.find((a: any) => a.so_consignment_id === c1.id);
    expect((await agents.customs.patch(`/api/activities/${locked.id}`).field('status', 'na')).status).toBe(409);
    const open2 = so.activities.find((a: any) => a.so_consignment_id === c2.id);
    expect((await agents.customs.patch(`/api/activities/${open2.id}`).field('status', 'na')).status).toBe(200);
    const units = (await agents.logistics.get('/api/sos/export-units')).body.filter((u: any) => u.so_number === 'SO-P-1');
    expect(units.map((u: any) => [u.consignment_seq, u.doc_status, u.total_cost])).toEqual([[2, 'In Progress', 0], [1, 'Completed', 500]]);
    const ov = (await agents.logistics.get('/api/overview?trade=export&period=all')).body;
    const step = (p: any) => p.type === 'Export' && /^(Next:|Complete export|Start export)/.test(p.stage);
    expect(ov.pending.some((p: any) => p.ref === 'SO-P-1 · C2' && step(p))).toBe(true);
    expect(ov.pending.some((p: any) => p.ref === 'SO-P-1 · C1' && step(p))).toBe(false);
    // Finish consignment 2: the SO completes and both cost sets are on the report, traceable per consignment.
    for (const a of so.activities.filter((x: any) => x.so_consignment_id === c2.id)) {
      await agents.customs.patch(`/api/activities/${a.id}`).field('status', 'done').field('reference', `C2-${a.seq}`).field('amount', '50');
    }
    expect((await agents.logistics.post(`/api/sos/${id}/complete`).send({ consignment_id: c2.id })).body).toMatchObject({ total: 250, so_status: 'Completed' });
    expect((await agents.logistics.get(`/api/sos/${id}`)).body.doc_status).toBe('Completed');
    const lines = (await agents.finance.get('/api/reports/cost?q=SO-P-1')).body.lines;
    expect(lines.filter((l: any) => l.ref === 'SO-P-1/C1')).toHaveLength(5);
    expect(lines.filter((l: any) => l.ref === 'SO-P-1/C2' && l.consignment === 2)).toHaveLength(5);
  });
});

describe('free issue material', () => {
  it('keys in a line with custom fields and attachments, then clears it like a PO with costs posted to the project', async () => {
    const line = { project_code: 'PRJ-FI', customer: 'ADNOC Offshore', invoice_ref: 'INV-FI-1', invoice_amount: 25000, incoterms: 'dap', pl_ref: 'PL-77',
      uom: 'EA', quantity: 12, origin: 'Rotterdam, NL', destination: 'Sharjah, UAE', ref: 'CUST-REF-9', agent_name: 'Gulf Clearing LLC' };
    expect((await agents.finance.post('/api/free-issues').send(line)).status).toBe(403);
    expect((await agents.logistics.post('/api/free-issues').send({ ...line, quantity: 0 })).status).toBe(400);
    const created = await agents.logistics.post('/api/free-issues').send(line);
    expect(created.status).toBe(201);
    const fi = created.body;
    expect(fi.fi_number).toMatch(/^FI-\d{4}-\d{4}$/);
    expect(fi).toMatchObject({ customer: 'ADNOC Offshore', incoterms: 'DAP', currency: 'AED', ship_status: 'Pending', clearance_status: 'Not Started', doc_count: 0 });

    // Attachments per line.
    expect((await agents.logistics.post(`/api/free-issues/${fi.id}/documents`).field('doc_type', 'Nope').attach('file', Buffer.from('%PDF-1.4 x'), 'inv.pdf')).status).toBe(400);
    const up = await agents.logistics.post(`/api/free-issues/${fi.id}/documents`).field('doc_type', 'Commercial Invoice').attach('file', Buffer.from('%PDF-1.4 x'), 'inv.pdf');
    expect(up.status).toBe(201);
    expect(up.body.documents).toHaveLength(1);
    expect((await agents.logistics.get('/api/free-issues?q=CUST-REF-9')).body[0]).toMatchObject({ id: fi.id, doc_count: 1 });

    // No clearance before arrival; then the same import steps as a PO.
    expect((await agents.customs.post(`/api/free-issues/${fi.id}/clearance`)).status).toBe(400);
    const arrived = (await agents.logistics.patch(`/api/free-issues/${fi.id}`).send({ ship_status: 'Arrived', bl_awb: 'BL-FI-1' })).body;
    expect(arrived.arrived_at).toBeTruthy();
    expect(arrived).toMatchObject({ incoterms: 'DAP', pl_ref: 'PL-77', origin: 'Rotterdam, NL', agent_name: 'Gulf Clearing LLC', ref: 'CUST-REF-9' }); // untouched fields kept
    let ov = (await agents.admin.get('/api/overview?period=all&project=PRJ-FI')).body;
    expect(ov.pending.some((p: any) => p.ref === fi.fi_number && p.stage === 'Convert to clearance' && p.link === `/free-issues/${fi.id}`)).toBe(true);
    const conv = await agents.customs.post(`/api/free-issues/${fi.id}/clearance`);
    expect(conv.status).toBe(201);
    expect(conv.body.ref).toMatch(/^CLR-\d{4}-\d{4}$/);
    expect((await agents.customs.post(`/api/free-issues/${fi.id}/clearance`)).status).toBe(409);
    expect((await agents.logistics.patch(`/api/free-issues/${fi.id}`).send({ ship_status: 'In Transit' })).status).toBe(409);

    const clr = (await agents.customs.get(`/api/clearances/${conv.body.id}`)).body;
    expect(clr).toMatchObject({ source: 'FI', fi_id: fi.id, po_id: null, po_number: fi.fi_number, vendor: 'ADNOC Offshore', project_code: 'PRJ-FI', incoterms: 'DAP', agent_name: 'Gulf Clearing LLC', bl_awb: 'BL-FI-1', siblings: [] });
    expect(clr.activities).toHaveLength(6);
    expect((await agents.customs.get('/api/clearances')).body.some((c: any) => c.id === clr.id && c.source === 'FI')).toBe(true);
    ov = (await agents.admin.get('/api/overview?period=all&project=PRJ-FI')).body;
    expect(ov.pending.some((p: any) => p.ref === clr.ref && p.type === 'Free issue')).toBe(true);

    for (const a of clr.activities) await agents.customs.patch(`/api/activities/${a.id}`).field('status', 'done').field('reference', `FI-${a.seq}`).field('amount', '200');
    const done = await agents.customs.post(`/api/clearances/${clr.id}/complete`);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ project_code: 'PRJ-FI', total: 1200 });
    const after = (await agents.logistics.get(`/api/free-issues/${fi.id}`)).body;
    expect(after).toMatchObject({ clearance_status: 'Cleared', total_cost: 1200 });
    expect((await agents.logistics.patch(`/api/free-issues/${fi.id}`).send({ customer: 'X' })).status).toBe(409);

    const rep = (await agents.finance.get('/api/reports/cost?project=PRJ-FI')).body;
    expect(rep.lines).toHaveLength(6);
    expect(rep.lines.every((l: any) => l.source === 'FI' && l.direction === 'IMPORT' && l.order_number === fi.fi_number && l.posted)).toBe(true);
    expect(rep.rollup?.[0] ?? rep.orders?.[0]).toMatchObject({ type: 'FI', order_number: fi.fi_number, total: 1200, status: 'Cleared' });
  });

  it('ships a line in consignments, clears each one separately and rolls everything up to the FI number', async () => {
    const line = { project_code: 'PRJ-FC', customer: 'DEWA', invoice_ref: 'INV-FC-1', invoice_amount: 90000, uom: 'EA', quantity: 30 };
    const fi = (await agents.logistics.post('/api/free-issues').send(line)).body;
    expect((await agents.logistics.post(`/api/free-issues/${fi.id}/consignments`).send({ quantity: 31 })).status).toBe(400); // more than the line
    let r = (await agents.logistics.post(`/api/free-issues/${fi.id}/consignments`).send({ quantity: 18, bl_awb: 'BL-C1', eta: '2026-12-01' })).body;
    r = (await agents.logistics.post(`/api/free-issues/${fi.id}/consignments`).send({ quantity: 12, bl_awb: 'BL-C2' })).body;
    expect(r).toMatchObject({ is_partial: true, ship_status: 'In Transit', consignment_count: 2, consigned_qty: 30 });
    expect((await agents.logistics.post(`/api/free-issues/${fi.id}/consignments`).send({ quantity: 1 })).status).toBe(400); // fully allocated
    const [c1, c2] = r.consignments;
    expect((await agents.logistics.patch(`/api/free-issues/${fi.id}`).send({ ship_status: 'Arrived' })).status).toBe(400); // per consignment now
    expect((await agents.customs.post(`/api/free-issues/${fi.id}/clearance`)).status).toBe(400); // must name a consignment
    expect((await agents.customs.post(`/api/free-issues/${fi.id}/clearance`).send({ consignment_id: c1.id })).status).toBe(400); // not arrived

    r = (await agents.logistics.patch(`/api/free-issues/${fi.id}/consignments/${c1.id}`).send({ arrived: true })).body;
    expect(r).toMatchObject({ ship_status: 'Partial', ready_to_clear: 1 });
    expect(r.consignments[0]).toMatchObject({ bl_awb: 'BL-C1', quantity: 18, arrived: true });
    const ov = (await agents.admin.get('/api/overview?period=all&project=PRJ-FC')).body;
    expect(ov.pending.some((p: any) => p.ref === `${fi.fi_number} · C1` && p.stage === 'Convert to clearance')).toBe(true);
    const k1 = (await agents.customs.post(`/api/free-issues/${fi.id}/clearance`).send({ consignment_id: c1.id })).body;
    expect(k1.consignment_seq).toBe(1);
    expect((await agents.customs.post(`/api/free-issues/${fi.id}/clearance`).send({ consignment_id: c1.id })).status).toBe(409);
    expect((await agents.logistics.patch(`/api/free-issues/${fi.id}/consignments/${c1.id}`).send({ arrived: false })).status).toBe(409);
    expect((await agents.logistics.delete(`/api/free-issues/${fi.id}/consignments/${c1.id}`)).status).toBe(409);

    await agents.logistics.patch(`/api/free-issues/${fi.id}/consignments/${c2.id}`).send({ arrived: true });
    const k2 = (await agents.customs.post(`/api/free-issues/${fi.id}/clearance`).send({ consignment_id: c2.id })).body;
    const clr2 = (await agents.customs.get(`/api/clearances/${k2.id}`)).body;
    expect(clr2).toMatchObject({ source: 'FI', consignment_seq: 2, consignment_total: 2, bl_awb: 'BL-C2', consignment_qty: 12 });
    expect(clr2.siblings.map((x: any) => x.ref)).toEqual([k1.ref]);

    // Clear consignment 1 only: Partially Cleared. Then consignment 2: Cleared, with costs per consignment on the report.
    const finish = async (cid: number, amt: string) => {
      const c = (await agents.customs.get(`/api/clearances/${cid}`)).body;
      for (const a of c.activities) await agents.customs.patch(`/api/activities/${a.id}`).field('status', 'done').field('reference', `R-${a.seq}`).field('amount', amt);
      expect((await agents.customs.post(`/api/clearances/${cid}/complete`)).status).toBe(200);
    };
    await finish(k1.id, '100');
    r = (await agents.logistics.get(`/api/free-issues/${fi.id}`)).body;
    expect(r).toMatchObject({ clearance_status: 'Partially Cleared', clearance_count: 2, cleared_count: 1, total_cost: 600, total_steps: 12, closed_steps: 6 });
    expect(r.clearances.map((c: any) => [c.consignment_seq, c.ref, c.status])).toEqual([[1, k1.ref, 'Cleared'], [2, k2.ref, 'In Progress']]);
    await finish(k2.id, '50');
    r = (await agents.logistics.get(`/api/free-issues/${fi.id}`)).body;
    expect(r).toMatchObject({ clearance_status: 'Cleared', total_cost: 900 });
    expect((await agents.logistics.patch(`/api/free-issues/${fi.id}`).send({ customer: 'X' })).status).toBe(409);
    const rep = (await agents.finance.get('/api/reports/cost?project=PRJ-FC')).body;
    expect(rep.lines.filter((l: any) => l.consignment === 1 && l.ref === k1.ref)).toHaveLength(6);
    expect(rep.lines.filter((l: any) => l.consignment === 2 && l.ref === k2.ref)).toHaveLength(6);
    expect(rep.rollup[0]).toMatchObject({ type: 'FI', order_number: fi.fi_number, total: 900, status: 'Cleared', clearances: 2 });
  });

  it('gives free issue its own dashboard band, function filter and report section', async () => {
    const ov = (await agents.admin.get('/api/overview?period=all&trade=free_issue')).body;
    expect(ov.import.show).toBe(false);
    expect(ov.export.show).toBe(false);
    expect(ov.clearance.show).toBe(true);
    expect(ov.free_issue).toMatchObject({ show: true, lines: 2 });
    expect(ov.free_issue.pipeline.find((p: any) => p.stage === 'Cleared').count).toBe(2);
    expect(ov.free_issue.cost_by_customer.map((c: any) => c.label).sort()).toEqual(['ADNOC Offshore', 'DEWA']);
    expect(ov.pending.every((p: any) => p.type === 'Free issue' || !/^PO-/.test(p.ref))).toBe(true);
    expect(ov.costs.free_issue).toBe(2100);
    expect(ov.costs.period).toBe(2100); // only free issue postings
    const imp = (await agents.admin.get('/api/overview?period=all&trade=import')).body;
    expect(imp.free_issue.show).toBe(false);
    expect(imp.costs.import).toBe(imp.costs.period);

    const rep = (await agents.finance.get('/api/reports/cost?direction=FREE_ISSUE')).body;
    expect(rep.lines.length).toBe(18);
    expect(rep.lines.every((l: any) => l.source === 'FI')).toBe(true);
    expect(rep.kpis).toMatchObject({ total: 2100, free_issue: 2100, import: 0, export: 0, fis: 2 });
    expect(rep.free_issue).toMatchObject({ lines: 2, partial: 1, consignments: 2, clearances: 3, cost: 2100 });
    expect(rep.free_issue.rows.find((x: any) => x.customer === 'DEWA')).toMatchObject({ status: 'Cleared', cost: 900, consignments: 2 });
    expect(rep.insights.some((i: any) => /Free issue material cost/.test(i.text))).toBe(true);
    expect((await agents.finance.get('/api/reports/cost?direction=IMPORT')).body.lines.some((l: any) => l.source === 'FI')).toBe(false);
    expect((await agents.finance.get('/api/reports/cost?direction=EXPORT')).body.free_issue).toBeNull();
    expect((await agents.finance.get('/api/reports/cost.xlsx?direction=FREE_ISSUE')).status).toBe(200);
  });
});
