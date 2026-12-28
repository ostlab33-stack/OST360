import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('Migração 010 atualiza prazos IRPC sem alterar a migração 002', () => {
  const migration = fs.readFileSync('migrations/010_irpc_calendar_validation.sql', 'utf8');
  const seed = fs.readFileSync('migrations/002_seed_legal_tables.sql', 'utf8');

  assert.match(migration, /ADD COLUMN IF NOT EXISTS legal_reference text/);
  assert.match(migration, /confirmed_by_membership_id uuid/);
  assert.match(migration, /confirmed_at timestamptz/);
  assert.match(migration, /31\/05/);
  assert.match(migration, /31\/07/);
  assert.match(migration, /30\/09/);
  assert.match(migration, /30\/06/);
  assert.match(migration, /31\/08/);
  assert.match(migration, /31\/10/);
  assert.match(migration, /"month_after_close":5/);
  assert.match(migration, /"months":\[5,7,9\]/);
  assert.match(migration, /"months":\[6,8,10\]/);
  assert.match(migration, /verification_status = 'por_confirmar'/);
  assert.match(migration, /BEFORE UPDATE OF due_rule/);
  assert.match(migration, /NEW\.verification_status := 'por_confirmar'/);
  assert.match(seed, /"dates":\["31\/05","31\/07","30\/09"\]/);
});

test('Confirmação IRPC exige referência legal, papel autorizado e auditoria', () => {
  const route = fs.readFileSync('server/routes/taxAndReports.ts', 'utf8');

  assert.match(route, /legalReference: z\.string\(\)\.trim\(\)\.min\(3/);
  assert.match(route, /t\.role !== 'admin' && t\.role !== 'contabilista'/);
  assert.match(route, /action: 'tax_calendar\.confirm'/);
  assert.match(route, /confirmed_by_membership_id = \$3/);
  assert.match(route, /confirmed_at = now\(\)/);
});
