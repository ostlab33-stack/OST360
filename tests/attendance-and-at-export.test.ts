import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildAtMonthlyXml,
  calculateWorkedAndNightHours,
  escapeXml,
  isNonWorkingAttendanceStatus,
  normalizeAttendanceDate,
  normalizeAttendanceStatus,
  normalizeAttendanceTime,
  parseZktecoAttlog,
} from '../shared/attendanceHelpers.ts';

test('calculateWorkedAndNightHours handles daytime, partial night, and overnight shifts (Lei 13/2023)', () => {
  const day = calculateWorkedAndNightHours('08:00', '17:00', 60);
  assert.deepEqual(day, { workedHours: 8, nightHours: 0 });

  const evening = calculateWorkedAndNightHours('18:00', '22:00');
  assert.deepEqual(evening, { workedHours: 4, nightHours: 2 });

  const overnight = calculateWorkedAndNightHours('22:00', '06:00');
  assert.deepEqual(overnight, { workedHours: 8, nightHours: 8 });

  assert.equal(isNonWorkingAttendanceStatus('falta_injustificada'), true);
  assert.equal(isNonWorkingAttendanceStatus('ferias'), true);
  assert.equal(isNonWorkingAttendanceStatus('presente'), false);
});

test('normalizeAttendanceDate/Time/Status handles Excel dates, serials, and Portuguese labels', () => {
  assert.equal(normalizeAttendanceDate('2027-01-04'), '2027-01-04');
  assert.equal(normalizeAttendanceDate('04/01/2027'), '2027-01-04');
  assert.equal(normalizeAttendanceDate(new Date(Date.UTC(2027, 0, 4))), '2027-01-04');
  // Serial Excel 46391 => 2027-01-04
  assert.equal(normalizeAttendanceDate(46391), '2027-01-04');
  assert.equal(normalizeAttendanceDate('2027-02-31'), null);

  assert.equal(normalizeAttendanceTime('08:05'), '08:05');
  assert.equal(normalizeAttendanceTime('2027-01-04 17:30:00'), '17:30');
  assert.equal(normalizeAttendanceTime(0.5), '12:00');

  assert.equal(normalizeAttendanceStatus('Falta Injustificada'), 'falta_injustificada');
  assert.equal(normalizeAttendanceStatus('FJ'), 'falta_justificada');
  assert.equal(normalizeAttendanceStatus('P'), 'presente');
  assert.equal(normalizeAttendanceStatus('inexistente'), null);
});

test('parseZktecoAttlog parses valid ADMS tab-separated lines and drops malformed ones', () => {
  const sample = [
    '104\t2027-01-04 08:02:11\t0\t1\t0\t0\t0',
    '104\t2027-01-04 17:15:40\t1\t1\t0\t0\t0',
    'bad line without timestamp',
    '../evil\t2027-01-04 09:00:00\t0\t1',
    'EMP-9\t2027-01-04 22:00:00\t0\t15',
  ].join('\n');

  const punches = parseZktecoAttlog(sample);
  assert.equal(punches.length, 3);
  assert.equal(punches[0].devicePin, '104');
  assert.equal(punches[0].workDate, '2027-01-04');
  assert.equal(punches[0].timeHhMm, '08:02');
  assert.equal(punches[2].devicePin, 'EMP-9');
  assert.equal(punches[2].verifyMode, 15);
});

test('buildAtMonthlyXml escapes XML characters and nets credit notes accurately', () => {
  assert.equal(escapeXml('<a&"b\'>'), '&lt;a&amp;&quot;b&apos;&gt;');

  const xml = buildAtMonthlyXml({
    companyName: 'OST <Test> & Co',
    companyNuit: '400123456',
    taxRegime: 'geral',
    month: '2027-01',
    generatedAtIso: '2027-01-31T10:00:00Z',
    invoices: [
      {
        docNumber: 'FT 2027/000001',
        docType: 'factura',
        issueDate: '2027-01-05',
        customerName: 'Cliente & Filhos',
        customerNuit: '400999888',
        subtotal: 1000,
        taxTotal: 160,
        grandTotal: 1160,
        currency: 'MZN',
        status: 'issued',
      },
      {
        docNumber: 'NC 2027/000001',
        docType: 'nota_credito',
        issueDate: '2027-01-10',
        customerName: 'Cliente & Filhos',
        customerNuit: '400999888',
        subtotal: 200,
        taxTotal: 32,
        grandTotal: 232,
        currency: 'MZN',
        status: 'issued',
      },
    ],
  });

  assert.match(xml, /Aviso-40-AT-DGI-2025/);
  assert.match(xml, /<Empresa>OST &lt;Test&gt; &amp; Co<\/Empresa>/);
  assert.match(xml, /<TotalBaseTributavel>800\.00<\/TotalBaseTributavel>/);
  assert.match(xml, /<TotalIVA>128\.00<\/TotalIVA>/);
  assert.match(xml, /<TotalBruto>928\.00<\/TotalBruto>/);
});

test('migration 016 enforces FORCE RLS and secures SECURITY DEFINER device lookup', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/016_zkteco_and_attendance_push.sql'),
    'utf8'
  );
  assert.match(sql, /'zkteco_push'/);
  assert.match(sql, /ALTER TABLE biometric_devices ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /ALTER TABLE biometric_devices FORCE ROW LEVEL SECURITY;/);
  assert.match(sql, /ALTER TABLE biometric_punches_raw ENABLE ROW LEVEL SECURITY;/);
  assert.match(sql, /ALTER TABLE biometric_punches_raw FORCE ROW LEVEL SECURITY;/);
  assert.match(sql, /SET search_path = public, pg_temp/);
  assert.match(sql, /REVOKE ALL ON FUNCTION ost_resolve_biometric_device\(text\) FROM PUBLIC;/);
});
