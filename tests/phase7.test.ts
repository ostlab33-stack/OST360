import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  calculateTerminationSettlement,
  evaluateDisciplinaryRules,
} from '../shared/mozambiqueLifecycleEngine.ts';

test('Fase 7 — Disciplina Lei 13/2023: suspensão 10d/30d, multa 20d e prescrição 6 meses', () => {
  const suspOk = evaluateDisciplinaryRules({
    infractionDate: '2026-10-01',
    referenceDate: '2026-10-15',
    sanctionType: 'suspensao',
    suspensionDays: 10,
    existingSuspensionDaysThisYear: 15,
  });
  assert.equal(suspOk.blockedReasons.length, 0);
  assert.equal(suspOk.prescriptionExpired, false);

  const suspOver = evaluateDisciplinaryRules({
    infractionDate: '2026-10-01',
    referenceDate: '2026-10-15',
    sanctionType: 'suspensao',
    suspensionDays: 12,
    existingSuspensionDaysThisYear: 22,
  });
  assert.equal(suspOver.blockedReasons.length, 2);

  const fineOver = evaluateDisciplinaryRules({
    infractionDate: '2026-01-01',
    referenceDate: '2026-10-15',
    sanctionType: 'multa',
    fineDays: 25,
  });
  assert.equal(fineOver.prescriptionExpired, true);
  assert.equal(fineOver.blockedReasons.length, 1);
});

test('Fase 7 — Cessação Lei 13/2023: indemnização por motivos económicos (30 / 15 / 5 dias por ano)', () => {
  // Ate 7 salarios minimos -> 30 dias/ano
  const lowTier = calculateTerminationSettlement({
    hireDate: '2024-01-01',
    terminationDate: '2026-01-01',
    contractType: 'sem_termo',
    baseSalary: 30_000,
    sectorMinWage: 10_000,
    reason: 'motivos_economicos',
    noticeGivenDays: 30,
    unusedLeaveDays: 10,
  });
  assert.equal(lowTier.severanceDaysPerYear, 30);
  assert.equal(lowTier.unusedLeaveAmount, 10_000);
  assert.ok(lowTier.severanceAmount > 0);

  // Acima de 18 salarios minimos -> 5 dias/ano
  const highTier = calculateTerminationSettlement({
    hireDate: '2024-01-01',
    terminationDate: '2026-01-01',
    contractType: 'sem_termo',
    baseSalary: 200_000,
    sectorMinWage: 10_000,
    reason: 'motivos_economicos',
    noticeGivenDays: 30,
    unusedLeaveDays: 0,
  });
  assert.equal(highTier.severanceDaysPerYear, 5);
});

test('Fase 7 — Cessação Lei 13/2023: aviso prévio em contrato sem termo e a prazo', () => {
  const fixedTerm = calculateTerminationSettlement({
    hireDate: '2026-01-01',
    terminationDate: '2026-08-01',
    contractType: 'prazo_certo',
    baseSalary: 15_000,
    sectorMinWage: 10_845,
    reason: 'denuncia_trabalhador',
    noticeGivenDays: 10,
    unusedLeaveDays: 0,
  });
  assert.equal(fixedTerm.requiredNoticeDays, 30);
  assert.equal(fixedTerm.missingNoticeDays, 20);

  const indefiniteShort = calculateTerminationSettlement({
    hireDate: '2025-01-01',
    terminationDate: '2026-06-01',
    contractType: 'sem_termo',
    baseSalary: 15_000,
    sectorMinWage: 10_845,
    reason: 'denuncia_trabalhador',
    noticeGivenDays: 15,
    unusedLeaveDays: 0,
  });
  assert.equal(indefiniteShort.requiredNoticeDays, 15);
  assert.equal(indefiniteShort.missingNoticeDays, 0);
});

test('Fase 7 — Migração 008 impõe FORCE RLS em todas as 9 tabelas e gatilhos de imutabilidade', () => {
  const sql = fs.readFileSync('migrations/008_phase7_hr_lifecycle_schema.sql', 'utf8');
  for (const tbl of [
    'disciplinary_cases',
    'terminations',
    'job_openings',
    'job_applications',
    'performance_goals',
    'performance_reviews',
    'training_records',
    'hr_tasks',
    'employee_data_update_requests',
  ]) {
    assert.ok(sql.includes(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`), `Falta ENABLE RLS em ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`), `Falta FORCE RLS em ${tbl}`);
  }
  assert.ok(sql.includes('trg_protect_decided_disciplinary'));
  assert.ok(sql.includes('trg_protect_completed_terminations'));
});
