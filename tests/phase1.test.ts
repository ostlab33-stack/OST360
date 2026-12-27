import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  STATUTORY_IRPS_2026_BRACKETS,
  calculateIrpsAndInss,
  calculateIspc,
  calculateVat,
} from '../shared/mozambiqueTaxEngine.ts';
import {
  computeTotpCode,
  decryptSensitive,
  encryptSensitive,
  generateTotpSecret,
  verifyTotpCode,
} from '../server/crypto.ts';
import { redactSensitiveFields } from '../server/audit.ts';
import { employeeUpdateSchema } from '../shared/hrSchemas.ts';

test('PATCH parcial de colaborador — não aplica defaults nem altera campos omitidos', () => {
  const parsed = employeeUpdateSchema.parse({
    phone: '',
    id_doc_number: '',
    bank_account_number: '',
  });
  assert.equal(parsed.phone, '');
  assert.equal(parsed.id_doc_number, '');
  assert.equal(parsed.bank_account_number, '');
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'dependents_count'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'nationality'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'is_foreign'), false);
});

test('IRPS 2026 — Bruto 20.800 MT, 0 dependentes = 55 MT', () => {
  const res = calculateIrpsAndInss(20800, 0);
  assert.equal(res.irps, 55);
});

test('IRPS + INSS 2026 — Bruto 45.000 MT, 0 dependentes', () => {
  const res = calculateIrpsAndInss(45000, 0);
  assert.equal(res.irps, 4225);
  assert.equal(res.inssEmployee, 1350);
  assert.equal(res.inssEmployer, 1800);
  assert.equal(res.netSalary, 39425);
});

test('IRPS 2026 — Bruto 200.000 MT, 0 dependentes = 46.055 MT', () => {
  const res = calculateIrpsAndInss(200000, 0);
  assert.equal(res.irps, 46055);
});

test('IRPS 2026 — abaixo de 20.250 MT e isento de retencao', () => {
  const res = calculateIrpsAndInss(20249.99, 0);
  assert.equal(res.irps, 0);
});

test('IRPS 2026 — nova tabela com nova vigencia nao altera tabela anterior', () => {
  const customTable = STATUTORY_IRPS_2026_BRACKETS.map((b) =>
    b.sort_order === 8 ? { ...b, coefficient: '0.2500' } : b
  );
  const oldCalc = calculateIrpsAndInss(45000, 0, STATUTORY_IRPS_2026_BRACKETS);
  const newCalc = calculateIrpsAndInss(45000, 0, customTable);
  assert.equal(oldCalc.irps, 4225);
  assert.notEqual(newCalc.irps, oldCalc.irps);
});

test('IVA — Factura 10.000 + 16% = 11.600 MT e preco com IVA incluido', () => {
  const forward = calculateVat(10000, 16, false);
  assert.equal(forward.vatAmount, 1600);
  assert.equal(forward.totalAmount, 11600);

  const reverse = calculateVat(11600, 16, true);
  assert.equal(reverse.baseAmount, 10000);
  assert.equal(reverse.vatAmount, 1600);
});

test('ISPC — comercio 3%, servicos 12% e minimo de 500 MT', () => {
  const trade = calculateIspc(200000, 'comercio_industria_agraria', 800000);
  assert.equal(trade.ratePercent, 3);
  assert.equal(trade.totalTaxDue, 6000);
  assert.equal(trade.paymentRequired, true);

  const services = calculateIspc(100000, 'servicos_especificos', 400000);
  assert.equal(services.ratePercent, 12);
  assert.equal(services.totalTaxDue, 12000);

  const small = calculateIspc(10000, 'comercio_industria_agraria', 40000);
  assert.equal(small.taxCalculated, 300);
  assert.equal(small.paymentRequired, false);
  assert.equal(small.declarationRequired, true);
  assert.equal(small.totalTaxDue, 0);
});

test('Cifra AES-256-GCM e MFA TOTP RFC 6238', () => {
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
  const sample = '000100000012345678901';
  const enc = encryptSensitive(sample);
  assert.notEqual(enc, sample);
  assert.equal(decryptSensitive(enc), sample);

  const secret = generateTotpSecret();
  const code = computeTotpCode(secret);
  assert.equal(verifyTotpCode(secret, code), true);
  assert.equal(verifyTotpCode(secret, '000000'), false);
});

test('Auditoria mascara campos sensiveis', () => {
  const clean = redactSensitiveFields({
    bank_name: 'BIM',
    account_number: '123456789',
    nib: '00010000',
    nested: { password: 'secret-password' },
  });
  assert.equal(clean?.bank_name, 'BIM');
  assert.equal(clean?.account_number, '[PROTEGIDO]');
  assert.equal(clean?.nib, '[PROTEGIDO]');
  assert.equal((clean?.nested as Record<string, unknown>).password, '[PROTEGIDO]');
});

test('Schema SQL aplica ENABLE e FORCE ROW LEVEL SECURITY em todas as tabelas de negocio', () => {
  const sql = fs.readFileSync(path.resolve(process.cwd(), 'migrations/001_phase1_schema.sql'), 'utf8');
  const tables = [
    'companies',
    'establishments',
    'company_files',
    'company_bank_accounts',
    'departments',
    'job_titles',
    'cost_centers',
    'company_memberships',
    'role_permissions',
    'user_permission_overrides',
    'user_invitations',
    'user_sessions',
    'approval_policies',
    'audit_logs',
    'data_exports',
    'legal_rule_sets',
    'legal_irps_brackets',
    'legal_tax_rates',
    'legal_min_wages',
    'legal_calendar_rules',
  ];

  for (const tbl of tables) {
    assert.match(sql, new RegExp(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`));
    assert.match(sql, new RegExp(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`));
  }
  assert.match(sql, /CREATE TRIGGER trg_audit_logs_immutable/);
  assert.match(sql, /CREATE TRIGGER trg_protect_last_admin/);
});
