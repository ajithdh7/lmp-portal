import { describe, expect, it } from 'vitest';
import { classify, readRows, toDate } from '../src/sapParser.js';

const taxCodes = new Map([['IMPVAT', 'IMPORT'], ['EXPZERO', 'EXPORT'], ['STD5', 'LOCAL']] as const);

describe('SAP B1 parser', () => {
  it('reads dates in SAP and UAE formats', () => {
    expect(toDate('2025-07-10')).toBe('2025-07-10');
    expect(toDate('10/07/2025')).toBe('2025-07-10');
    expect(toDate('10.07.25')).toBe('2025-07-10');
    expect(toDate(45848)).toBe('2025-07-10');
    expect(toDate('n/a')).toBeNull();
  });

  it('classifies by tax code and groups partial consignments', async () => {
    const csv = [
      'DocNum,CardName,DocTotal,DocDueDate,Project,TaxCode,U_ConsNo,U_BL,U_Vessel,U_QtyPct',
      'PO-1,Siemens AG,"142,000.00",2025-07-10,PRJ-07,IMPVAT,1,BL-1,MSC A,60',
      'PO-1,Siemens AG,"142,000.00",2025-07-10,PRJ-07,IMPVAT,2,BL-2,MSC B,40',
      'PO-2,Bosch,87500,2025-07-18,PRJ-05,IMPVAT,,,,',
      'PO-3,Local Co,1000,2025-07-18,PRJ-01,STD5,,,,',
      'PO-4,Odd Co,1000,2025-07-18,PRJ-01,XYZ,,,,',
      'PO-5,Export Co,1000,2025-07-18,PRJ-01,EXPZERO,,,,',
    ].join('\n');
    const rows = await readRows(Buffer.from(csv), 'po.csv');
    const r = classify(rows, taxCodes as any, 'IMPORT');
    expect(r.docs.map((d) => d.number)).toEqual(['PO-1', 'PO-2']);
    expect(r.docs[0]).toMatchObject({ partial: true, value: 142000, projectCode: 'PRJ-07' });
    expect(r.docs[0].consignments.map((c) => c.blAwb)).toEqual(['BL-1', 'BL-2']);
    expect(r.docs[1].partial).toBe(false);
    expect(r.local).toEqual(['PO-3']);
    expect(r.skipped.map((s) => s.number)).toEqual(['PO-4', 'PO-5']);
  });

  it('lets the U_LMPType UDF override the tax code', async () => {
    const rows = await readRows(Buffer.from('DocNum;CardName;TaxCode;U_LMPType\nSO-1;Cust;STD5;EXPORT\n'), 'so.csv');
    expect(classify(rows, taxCodes as any, 'EXPORT').docs).toHaveLength(1);
  });

  it('rejects files without a document number column', async () => {
    const rows = await readRows(Buffer.from('Foo,Bar\n1,2\n'), 'x.csv');
    expect(() => classify(rows, taxCodes as any, 'IMPORT')).toThrow(/document number/);
  });
});
