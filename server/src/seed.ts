import bcrypt from 'bcryptjs';
import { one, pool, tx } from './db.js';
import { migrate } from './migrate.js';
import { createActivities, postCosts } from './workflow.js';

const ACCOUNTS: [string, string, 'IMPORT' | 'EXPORT' | 'BOTH'][] = [
  ['ALAAN Corporate Card', 'Corporate Card', 'BOTH'],
  ['Dubai Customs CDR', 'Government Portal', 'BOTH'],
  ['Dubai Customs DR', 'Government Debit', 'IMPORT'],
  ['DP World Account', 'Port Authority', 'BOTH'],
  ['TT (Bank Transfer)', 'Bank Wire', 'BOTH'],
  ['DCCI Prepaid Account', 'Chamber of Commerce', 'EXPORT'],
];

const IMPORT_STEPS: [string, string][] = [
  ['DO Payment', 'ALAAN Corporate Card'],
  ['MOFA / Duty Exemption', 'ALAAN Corporate Card'],
  ['BOE (Customs Declaration)', 'Dubai Customs CDR'],
  ['Duty Deposit', 'Dubai Customs DR'],
  ['Port Charges', 'DP World Account'],
  ['Freight Invoice', 'TT (Bank Transfer)'],
];

const EXPORT_STEPS: [string, string][] = [
  ['BOE (Export Declaration)', 'Dubai Customs CDR'],
  ['Port Charges', 'DP World Account'],
  ['Freight Invoice', 'TT (Bank Transfer)'],
  ['Certificate of Origin', 'DCCI Prepaid Account'],
  ['GCC Certificate', 'ALAAN Corporate Card'],
];

/** Reference data every install needs. Safe to run repeatedly: it never overwrites edits made in Settings. */
export async function seedBase(log = console.log) {
  await tx(async (db) => {
    for (const [code, description, cls] of [
      ['IMPVAT', 'Import VAT / Customs Duty', 'IMPORT'],
      ['EXPZERO', 'Export Zero-Rated', 'EXPORT'],
      ['STD5', 'Standard Local 5%', 'LOCAL'],
    ]) {
      await db.query('INSERT INTO tax_codes (code, description, classification) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [code, description, cls]);
    }
    for (const [name, type, direction] of ACCOUNTS) {
      await db.query('INSERT INTO payment_accounts (name, type, direction) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [name, type, direction]);
    }
    for (const [kind, steps] of [['IMPORT', IMPORT_STEPS], ['EXPORT', EXPORT_STEPS]] as const) {
      for (const [i, [name, acct]] of steps.entries()) {
        await db.query(
          `INSERT INTO activity_templates (kind, seq, name, payment_account_id)
           VALUES ($1,$2,$3,(SELECT id FROM payment_accounts WHERE name=$4)) ON CONFLICT DO NOTHING`,
          [kind, i + 1, name, acct],
        );
      }
    }
    const { n } = (await one('SELECT count(*) AS n FROM users', [], db))!;
    if (n === 0) {
      const email = (process.env.ADMIN_EMAIL ?? 'admin@fabtech.ae').toLowerCase();
      const password = process.env.ADMIN_PASSWORD ?? 'ChangeMe123!';
      await db.query(`INSERT INTO users (name, email, role, password_hash) VALUES ('Administrator', $1, 'admin', $2)`, [
        email, await bcrypt.hash(password, 10),
      ]);
      log(`created admin user ${email} (change the password after first sign-in)`);
    }
  });
}

const daysFromNow = (d: number) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);

/** Sample team and orders matching the original portal prototype, for demos and training. */
export async function seedDemo(log = console.log) {
  const exists = await one(`SELECT 1 FROM purchase_orders WHERE po_number = 'PO-2025-1041'`);
  if (exists) {
    log('demo data already present');
    return;
  }
  const password = process.env.DEMO_PASSWORD ?? 'Fabtech@2025';
  const hash = await bcrypt.hash(password, 10);
  await tx(async (db) => {
    for (const [name, email, role] of [
      ['Jyothish', 'jyothish@fabtech.ae', 'admin'],
      ['Jeffrey', 'jeffrey@fabtech.ae', 'customs'],
      ['Glorian', 'glorian@fabtech.ae', 'logistics'],
      ['Stephan', 'stephan@fabtech.ae', 'finance'],
    ]) {
      await db.query('INSERT INTO users (name, email, role, password_hash) VALUES ($1,$2,$3,$4) ON CONFLICT (email) DO NOTHING', [name, email, role, hash]);
    }
    const admin = (await one(`SELECT id FROM users WHERE email='jyothish@fabtech.ae'`, [], db))!.id;
    const customs = (await one(`SELECT id FROM users WHERE email='jeffrey@fabtech.ae'`, [], db))!.id;

    const po = async (n: string, vendor: string, inc: string, val: number, days: number, eta: number, proj: string, status: string, partial: boolean) =>
      (await one(
        `INSERT INTO purchase_orders (po_number, vendor, incoterms, value, po_date, eta, project_code, tax_code, ship_status, is_partial)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'IMPVAT',$8,$9) RETURNING id`,
        [n, vendor, inc, val, daysFromNow(-days), daysFromNow(eta), proj, status, partial],
        db,
      ))!.id as number;
    const cons = async (poId: number, rows: [string, string, number, number, string, boolean][]) => {
      for (const [i, [bl, vessel, pct, eta, wt, ok]] of rows.entries()) {
        await db.query('INSERT INTO po_consignments (po_id, seq, bl_awb, vessel, qty_pct, eta, weight, arrived, arrived_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)', [
          poId, i + 1, bl, vessel, pct, daysFromNow(eta), wt, ok, ok ? new Date() : null,
        ]);
      }
    };
    const p1 = await po('PO-2025-1041', 'Siemens AG', 'CIF', 142000, 26, 4, 'PRJ-07', 'Partial', true);
    await cons(p1, [['MSCA-789241', 'MSC Allegria', 60, -2, '4,200 kg', true], ['MSCA-789242', 'MSC Bellini', 40, 10, '2,800 kg', false]]);
    const p2 = await po('PO-2025-0988', 'Bosch GmbH', 'FOB', 87500, 30, -1, 'PRJ-05', 'Arrived', false);
    const p3 = await po('PO-2025-0944', 'Schneider Electric', 'EXW', 210000, 38, 20, 'PRJ-09', 'Partial', true);
    await cons(p3, [['DHL-3391', 'DHL Air', 35, -5, '980 kg', true], ['DHL-3392', 'DHL Air', 35, 8, '980 kg', false], ['DHL-3393', 'DHL Air', 30, 20, '840 kg', false]]);
    const p4 = await po('PO-2025-0901', 'ABB Ltd', 'DAP', 56000, 48, -12, 'PRJ-03', 'Arrived', false);
    void p2;

    // Incoterm follow-up demo: approved forwarders, an assigned Logistics Officer, a booking and supplier notices.
    const logistics = (await one(`SELECT id FROM users WHERE email='glorian@fabtech.ae'`, [], db))!.id;
    await db.query('UPDATE purchase_orders SET logistics_officer_id = $1', [logistics]);
    const ff: number[] = [];
    for (const [name, contact, email, phone, modes] of [
      ['Creek Freight Services', 'Ravi Menon', 'bookings@creekfreight.example', '+971 4 555 0101', 'Sea, Air'],
      ['Falcon Air & Sea Logistics', 'Sara Haddad', 'ops@falconairsea.example', '+971 6 555 0102', 'Sea, Air, Road'],
      ['Jebel Cargo Partners', 'Omar Khan', 'desk@jebelcargo.example', '+971 4 555 0103', 'Sea, Road'],
    ]) {
      ff.push((await one('INSERT INTO freight_forwarders (name, contact_name, email, phone, modes) VALUES ($1,$2,$3,$4,$5) RETURNING id', [name, contact, email, phone, modes], db))!.id);
    }
    const consId = async (poId: number, seq: number) => (await one('SELECT id FROM po_consignments WHERE po_id=$1 AND seq=$2', [poId, seq], db))!.id;
    // EXW, Schneider: consignment 2 booked and confirmed (ETA in 2 days, so pre-filing alert); consignment 3 still to arrange.
    await db.query(`UPDATE po_consignments SET eta=$1, etd=$2 WHERE po_id=$3 AND seq=2`, [daysFromNow(2), daysFromNow(-3), p3]);
    await db.query(
      `INSERT INTO freight_bookings (po_id, consignment_id, forwarder_id, status, mode, origin, destination, cargo_ready_date, cargo_details,
         booking_ref, vessel, etd, eta, requested_by, confirmed_by, confirmed_at)
       VALUES ($1,$2,$3,'Confirmed','Air','Frankfurt (FRA)','Dubai (DXB)',$4,'2 pallets switchgear, 980 kg','FAS-AIR-22817','DHL Air',$5,$6,$7,$7,now())`,
      [p3, await consId(p3, 2), ff[1], daysFromNow(-5), daysFromNow(-3), daysFromNow(2), logistics],
    );
    // CIF, Siemens: supplier submitted details for consignment 2, waiting for review.
    await db.query(
      `INSERT INTO supplier_notifications (po_id, consignment_id, token, status, supplier_email, expires_at, ship_date, bl_awb, etd, eta, vessel, mode, submitted_at, created_by)
       VALUES ($1,$2,$3,'Submitted','logistics@siemens.example', now() + interval '14 days',$4,'MSCA-789242','2026-12-01',$5,'MSC Bellini','Sea', now() - interval '2 hours',$6)`,
      [p1, await consId(p1, 2), 'demo-siemens-c2-' + Math.random().toString(36).slice(2, 12), daysFromNow(-8), daysFromNow(10), logistics],
    );
    await db.query(`INSERT INTO notifications (user_id, title, body, link) VALUES ($1,$2,$3,$4)`, [
      logistics, 'Supplier shipment notice: PO-2025-1041 consignment 2',
      `Siemens AG submitted BL/AWB MSCA-789242, MSC Bellini, ETA ${daysFromNow(10)}. Review and confirm.`, `/pos/${p1}`,
    ]);
    // FOB, new PO still pending: freight to arrange. CFR, new PO: awaiting supplier notification.
    await po('PO-2025-1063', 'Danfoss A/S', 'FOB', 64300, 6, 24, 'PRJ-11', 'Pending', false);
    await po('PO-2025-1070', 'Hitachi Energy', 'CFR', 98200, 4, 30, 'PRJ-07', 'Pending', false);
    await db.query('UPDATE purchase_orders SET logistics_officer_id = $1 WHERE logistics_officer_id IS NULL', [logistics]);

    const openClearance = async (poId: number, consignmentSeq?: number) => {
      const consId = consignmentSeq
        ? (await one('SELECT id FROM po_consignments WHERE po_id = $1 AND seq = $2', [poId, consignmentSeq], db))!.id
        : null;
      const c = (await one(`INSERT INTO clearances (ref, po_id, consignment_id, assigned_to, created_by) VALUES ('tmp-' || gen_random_uuid(), $1, $2, $3, $4) RETURNING id`, [poId, consId, customs, admin], db))!;
      const ref = `CLR-${new Date().getFullYear()}-${String(c.id).padStart(4, '0')}`;
      await db.query('UPDATE clearances SET ref=$1 WHERE id=$2', [ref, c.id]);
      await createActivities(db, 'IMPORT', { clearanceId: c.id });
      return { id: c.id as number, ref };
    };
    const record = (where: string, id: number, seq: number, status: string, ref = '', amt: number | null = null) =>
      db.query(`UPDATE activities SET status=$1, reference=$2, amount=$3, paid_on=$4, updated_by=$5 WHERE ${where}=$6 AND seq=$7`, [
        status, ref, amt, status === 'done' ? daysFromNow(-3) : null, customs, id, seq,
      ]);

    const c1 = await openClearance(p1, 1);
    await record('clearance_id', c1.id, 1, 'done', 'DO-441', 850);
    await record('clearance_id', c1.id, 2, 'done', 'MOFA-N/A', 0);
    await record('clearance_id', c1.id, 3, 'done', 'BOE-7821', 4200);
    await record('clearance_id', c1.id, 4, 'na');

    const c4 = await openClearance(p4);
    for (const [seq, ref, amt] of [[1, 'DO-388', 850], [2, 'MOFA-112', 0], [3, 'BOE-7710', 4200], [5, 'DPW-5531', 2100], [6, 'TT-90021', 14400]] as const) {
      await record('clearance_id', c4.id, seq, 'done', ref, amt);
    }
    await record('clearance_id', c4.id, 4, 'na');
    await postCosts(db, { direction: 'IMPORT', projectCode: 'PRJ-03', sourceRef: c4.ref, orderNumber: 'PO-2025-0901', clearanceId: c4.id, userId: customs });
    await db.query(`UPDATE clearances SET status='Cleared', cleared_by=$1, cleared_at=now() - interval '2 days', created_at=now() - interval '9 days' WHERE id=$2`, [customs, c4.id]);

    const so = async (n: string, cust: string, dest: string, inc: string, val: number, ship: number, proj: string, partial: boolean) =>
      (await one(
        `INSERT INTO sales_orders (so_number, customer, destination, incoterms, value, ship_date, project_code, tax_code, is_partial)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'EXPZERO',$8) RETURNING id`,
        [n, cust, dest, inc, val, daysFromNow(ship), proj, partial],
        db,
      ))!.id as number;
    const s1 = await so('SO-2025-0512', 'Al Madina Corp', 'Saudi Arabia', 'DAP', 98000, 8, 'PRJ-06', true);
    for (const [i, [boe, dep, ok]] of ([['EXBOE-001', -2, true], ['EXBOE-002', 8, false]] as const).entries()) {
      await db.query('INSERT INTO so_consignments (so_id, seq, boe, carrier, qty_pct, dispatch_date, weight, shipped, shipped_at) VALUES ($1,$2,$3,$4,50,$5,$6,$7,$8)', [
        s1, i + 1, boe, 'Agility', daysFromNow(dep), '3,100 kg', ok, ok ? new Date() : null,
      ]);
    }
    // Partial SO: export steps run per consignment; consignment 1 (shipped) is under way.
    const sc1 = (await one('SELECT id FROM so_consignments WHERE so_id = $1 AND seq = 1', [s1], db))!.id as number;
    await createActivities(db, 'EXPORT', { soId: s1, soConsignmentId: sc1 });
    await db.query(`UPDATE so_consignments SET doc_status='In Progress' WHERE id=$1`, [sc1]);
    await record('so_id', s1, 1, 'done', 'EXBOE-339', 0);
    await record('so_id', s1, 2, 'done', 'DPW-991', 1100);
    await db.query(`UPDATE sales_orders SET doc_status='In Progress' WHERE id=$1`, [s1]);

    await so('SO-2025-0488', 'Gulf Trading LLC', 'Kuwait', 'FOB', 45000, 18, 'PRJ-04', false);

    const s3 = await so('SO-2025-0455', 'Riyadh Industries', 'Saudi Arabia', 'CIF', 178000, 5, 'PRJ-08', false);
    await createActivities(db, 'EXPORT', { soId: s3 });
    for (const [seq, amt] of [[1, 0], [2, 1200], [3, 9800], [4, 450], [5, 0]] as const) {
      await record('so_id', s3, seq, 'done', `REF-EXP-${seq}`, amt);
    }
    await postCosts(db, { direction: 'EXPORT', projectCode: 'PRJ-08', sourceRef: 'SO-2025-0455', orderNumber: 'SO-2025-0455', soId: s3, userId: customs });
    await db.query(`UPDATE sales_orders SET doc_status='Completed', completed_by=$1, completed_at=now() WHERE id=$2`, [customs, s3]);

    // Free issue material: customer-supplied lines keyed in by hand (no SAP PO).
    const fi = async (v: (string | number | null)[], ship: string, eta: number | null) => {
      const r = (await one(`INSERT INTO free_issues (fi_number, project_code, customer, invoice_ref, invoice_amount, currency, incoterms, pl_ref, uom, quantity, origin, destination, ref, agent_name,
          ship_status, bl_awb, eta, arrived_at, created_by) VALUES ('tmp-' || gen_random_uuid(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Sharjah, UAE',$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
        [...v, ship, ship === 'Pending' ? '' : `BL-FI-${v[2]}`, eta === null ? null : daysFromNow(eta), ship === 'Arrived' ? new Date() : null, logistics], db))!.id as number;
      await db.query(`UPDATE free_issues SET fi_number = 'FI-' || EXTRACT(YEAR FROM now())::int || '-' || lpad(id::text, 4, '0') WHERE id=$1`, [r]);
      return r;
    };
    await fi(['PRJ-07', 'ADNOC Offshore', 'CI-88120', 46500, 'USD', 'DAP', 'PL-88120', 'SET', 4, 'Rotterdam, NL', 'ADN-PO-5512', 'Gulf Clearing LLC'], 'In Transit', 6);
    await fi(['PRJ-03', 'Emirates Steel', 'INV-ES-2291', 18250, 'AED', 'EXW', 'PL-2291', 'MT', 12.5, 'Abu Dhabi, UAE', 'ES-FI-031', 'Al Futtaim Logistics'], 'Arrived', -1);
    const fi3 = await fi(['PRJ-11', 'Dubai Electricity & Water Authority', 'DEWA-INV-7740', 132000, 'AED', 'CIF', 'PL-7740', 'EA', 36, 'Ningbo, CN', 'DEWA-CR-118', 'Kanoo Shipping'], 'Arrived', -4);
    // DEWA line ships in two lots: consignment 1 arrived and is in clearance, consignment 2 is at sea.
    await db.query(`INSERT INTO fi_consignments (fi_id, seq, quantity, bl_awb, vessel, eta, weight, arrived, arrived_at) VALUES
      ($1, 1, 20, 'COSU-6631207', 'COSCO Shipping Leo', $2, '8,400 kg', TRUE, now() - interval '4 days'),
      ($1, 2, 16, 'COSU-6631988', 'COSCO Shipping Aries', $3, '6,700 kg', FALSE, NULL)`, [fi3, daysFromNow(-4), daysFromNow(9)]);
    await db.query(`UPDATE free_issues SET is_partial = TRUE, ship_status = 'Partial', bl_awb = '', arrived_at = NULL WHERE id = $1`, [fi3]);
    const fc1 = (await one('SELECT id FROM fi_consignments WHERE fi_id = $1 AND seq = 1', [fi3], db))!.id;
    const c5 = (await one(`INSERT INTO clearances (ref, fi_id, fi_consignment_id, assigned_to, created_by) VALUES ('tmp-' || gen_random_uuid(), $1, $2, $3, $4) RETURNING id`, [fi3, fc1, customs, admin], db))!.id as number;
    await db.query(`UPDATE clearances SET ref = 'CLR-' || EXTRACT(YEAR FROM now())::int || '-' || lpad(id::text, 4, '0') WHERE id=$1`, [c5]);
    await createActivities(db, 'IMPORT', { clearanceId: c5 });
    await record('clearance_id', c5, 1, 'done', 'DO-FI-551', 650);
    await record('clearance_id', c5, 2, 'na');
    // A line already cleared, with its costs posted to the project.
    const fi5 = await fi(['PRJ-07', 'ADNOC Offshore', 'CI-87905', 61200, 'AED', 'CIF', 'PL-87905', 'SET', 3, 'Genoa, IT', 'ADN-PO-5490', 'Gulf Clearing LLC'], 'Arrived', -12);
    const c6 = (await one(`INSERT INTO clearances (ref, fi_id, assigned_to, created_by) VALUES ('tmp-' || gen_random_uuid(), $1, $2, $3) RETURNING id`, [fi5, customs, admin], db))!.id as number;
    const c6ref = (await one(`UPDATE clearances SET ref = 'CLR-' || EXTRACT(YEAR FROM now())::int || '-' || lpad(id::text, 4, '0') WHERE id=$1 RETURNING ref`, [c6], db))!.ref as string;
    await createActivities(db, 'IMPORT', { clearanceId: c6 });
    for (const [seq, ref, amt] of [[1, 'DO-FI-498', 700], [3, 'BOE-FI-3310', 1850], [5, 'DPW-FI-772', 940], [6, 'TT-FI-1182', 2600]] as const) await record('clearance_id', c6, seq, 'done', ref, amt);
    await record('clearance_id', c6, 2, 'na');
    await record('clearance_id', c6, 4, 'na');
    await postCosts(db, { direction: 'IMPORT', projectCode: 'PRJ-07', sourceRef: c6ref, orderNumber: 'FI-' + new Date().getFullYear() + '-' + String(fi5).padStart(4, '0'), clearanceId: c6, userId: customs });
    await db.query(`UPDATE clearances SET status='Cleared', cleared_by=$1, cleared_at=now() - interval '5 days', created_at=now() - interval '9 days' WHERE id=$2`, [customs, c6]);
    await fi(['PRJ-05', 'Siemens Energy LLC', 'SE-INV-30418', 9800, 'EUR', 'FCA', '', 'BOX', 8, 'Erlangen, DE', '', 'DHL Global Forwarding'], 'Pending', null);
  });
  log(`demo data loaded; demo users jyothish/jeffrey/glorian/stephan@fabtech.ae use password ${password}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  (async () => {
    await migrate();
    await seedBase();
    if (process.argv.includes('--demo')) await seedDemo();
    await pool.end();
  })().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
