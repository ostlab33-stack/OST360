import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  calculateForeignQuota,
  calculateLeaveBalance,
  countLeaveBusinessDays,
  sumApprovedVacationBusinessDays,
  checkOvertimeLimits,
  getMaxProbationMonths,
} from '../shared/mozambiqueLaborEngine.ts';

test('Migração 009 — perfil completo, RLS e dependentes sem perda de legado', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/009_employee_profile_extensions.sql'),
    'utf8'
  );
  assert.match(sql, /ADD COLUMN IF NOT EXISTS marital_status/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS payment_method/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS employee_emergency_contacts/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS employee_dependents/);
  assert.match(sql, /ALTER TABLE employee_emergency_contacts ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE employee_dependents FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /IF v_count > 0 THEN/);
  assert.match(sql, /Preserva dependents_count legado/);
});

test('Quota de estrangeiros (Decreto 88/2024): 10%, 8%, 5%', () => {
  const small = calculateForeignQuota(10, 1);
  assert.equal(small.maxAllowedPercent, 10);
  assert.equal(small.maxAllowedCount, 1);
  assert.equal(small.withinQuota, true);

  const smallOver = calculateForeignQuota(10, 2);
  assert.equal(smallOver.withinQuota, false);

  const medium = calculateForeignQuota(50, 4);
  assert.equal(medium.maxAllowedPercent, 8);
  assert.equal(medium.maxAllowedCount, 4);
  assert.equal(medium.withinQuota, true);

  const large = calculateForeignQuota(200, 10);
  assert.equal(large.maxAllowedPercent, 5);
  assert.equal(large.maxAllowedCount, 10);
  assert.equal(large.withinQuota, true);
});

test('Periodo probatorio Lei 13/2023 (excluido se nao escrito)', () => {
  assert.equal(getMaxProbationMonths('basico', true), 2);
  assert.equal(getMaxProbationMonths('medio', true), 3);
  assert.equal(getMaxProbationMonths('superior_chefia', true), 6);
  assert.equal(getMaxProbationMonths('superior_chefia', false), 0);
});

test('Horas extra: limites 8h/semana, 96h/trimestre, 200h/ano', () => {
  const ok = checkOvertimeLimits({
    requestedHours: 2,
    alreadyWeekHours: 4,
    alreadyQuarterHours: 20,
    alreadyYearHours: 50,
    category: 'normal_50',
  });
  assert.equal(ok.allowed, true);
  assert.equal(ok.surchargePercent, 50);

  const overWeek = checkOvertimeLimits({
    requestedHours: 4,
    alreadyWeekHours: 6,
    alreadyQuarterHours: 10,
    alreadyYearHours: 10,
    category: 'apos_20h_100',
  });
  assert.equal(overWeek.allowed, false);
  assert.equal(overWeek.surchargePercent, 100);
  assert.ok(overWeek.warnings.length >= 1);
});

test('Ferias Lei 13/2023: 12 dias 1.o ano, 30 seguintes, limite 60', () => {
  const firstYear = calculateLeaveBalance({
    hireDateIso: '2026-08-01',
    referenceDateIso: '2026-12-27',
    carriedOverDays: 0,
    usedDays: 2,
  });
  assert.equal(firstYear.entitledDays, 12);
  assert.equal(firstYear.availableDays, 10);

  const capped = calculateLeaveBalance({
    hireDateIso: '2020-01-01',
    referenceDateIso: '2026-12-27',
    carriedOverDays: 45,
    usedDays: 5,
  });
  assert.equal(capped.entitledDays, 30);
  assert.equal(capped.cappedWarning, true);
  assert.equal(capped.availableDays, 55);
});

test('Férias conta dias úteis entre as datas e exclui fins-de-semana e feriados', () => {
  assert.equal(countLeaveBusinessDays('2026-11-03', '2026-11-17'), 11);
  assert.equal(countLeaveBusinessDays('2026-11-03', '2026-11-17', ['2026-11-11']), 10);
  assert.equal(countLeaveBusinessDays('2026-11-07', '2026-11-08'), 0);
  assert.equal(countLeaveBusinessDays('2026-02-30', '2026-03-02'), 0);
  assert.equal(countLeaveBusinessDays('2026-11-17', '2026-11-03'), 0);
});

test('Saldo desconta férias aprovadas, ignora pendentes/rejeitadas e reparte períodos entre anos', () => {
  const requests = [
    { leave_type: 'ferias', status: 'approved', start_date: '2026-11-03', end_date: '2026-11-17' },
    { leave_type: 'ferias', status: 'approved', start_date: '2025-12-29', end_date: '2026-01-05' },
    { leave_type: 'ferias', status: 'pending', start_date: '2026-11-03', end_date: '2026-11-17' },
    { leave_type: 'ferias', status: 'rejected', start_date: '2026-11-03', end_date: '2026-11-17' },
    { leave_type: 'doenca', status: 'approved', start_date: '2026-11-03', end_date: '2026-11-17' },
  ];
  assert.equal(sumApprovedVacationBusinessDays(requests, 2026, ['2026-11-11', '2026-01-01']), 12);
});

test('Schema Fase 2 aplica ENABLE e FORCE ROW LEVEL SECURITY e bloqueio de mes fechado', () => {
  const sql = fs.readFileSync(path.resolve(process.cwd(), 'migrations/003_phase2_hr_schema.sql'), 'utf8');
  const tables = [
    'employees',
    'employee_history',
    'employee_documents',
    'employment_contracts',
    'contract_amendments',
    'work_shifts',
    'attendance_closures',
    'attendance_records',
    'overtime_requests',
    'leave_requests',
    'company_holidays',
  ];
  for (const tbl of tables) {
    assert.match(sql, new RegExp(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`));
    assert.match(sql, new RegExp(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`));
  }
  assert.match(sql, /CREATE TRIGGER trg_attendance_closed_guard/);
});
