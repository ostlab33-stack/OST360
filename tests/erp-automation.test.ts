import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ACCOUNTING_MAPPING_DEFINITIONS,
  ACCOUNTING_MAPPING_KEYS,
  advanceRecurringDate,
} from '../shared/accountingMappings.ts';

test('advanceRecurringDate avança datas mensais, trimestrais e anuais com clamp de fim de mês', () => {
  assert.equal(advanceRecurringDate('2026-01-15', 'monthly'), '2026-02-15');
  assert.equal(advanceRecurringDate('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(advanceRecurringDate('2024-01-31', 'monthly'), '2024-02-29');
  assert.equal(advanceRecurringDate('2026-11-10', 'quarterly'), '2027-02-10');
  assert.equal(advanceRecurringDate('2026-02-28', 'annual'), '2027-02-28');
  assert.equal(advanceRecurringDate('2024-02-29', 'annual'), '2025-02-28');
});

test('ACCOUNTING_MAPPING_DEFINITIONS tem chaves únicas e nunca inventa códigos PGC', () => {
  const uniqueKeys = new Set(ACCOUNTING_MAPPING_KEYS);
  assert.equal(uniqueKeys.size, ACCOUNTING_MAPPING_DEFINITIONS.length);
  assert.ok(ACCOUNTING_MAPPING_DEFINITIONS.length >= 15);

  for (const def of ACCOUNTING_MAPPING_DEFINITIONS) {
    assert.ok(def.key.trim().length > 0);
    assert.ok(def.label.trim().length > 0);
    assert.ok(def.description.trim().length > 0);
    assert.ok(def.group.trim().length > 0);
    assert.ok(['ativo', 'passivo', 'capital_proprio', 'rendimento', 'gasto'].includes(def.expectedClass));
    assert.equal('defaultCode' in def, false, `Não deve inventar código PGC em ${def.key}`);
  }
});

test('Migração 014 adiciona colunas de origem e índices para rastreabilidade automática', () => {
  const sqlPath = path.resolve(process.cwd(), 'migrations/014_erp_automations.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  assert.ok(sql.includes('source_entity'), 'Falta coluna source_entity');
  assert.ok(sql.includes('source_id'), 'Falta coluna source_id');
  assert.ok(sql.includes('treasury_movements'), 'Falta referência a treasury_movements');
  assert.ok(sql.includes('journal_entries'), 'Falta referência a journal_entries');
  assert.ok(sql.includes('CREATE INDEX IF NOT EXISTS'), 'Falta índice de rastreabilidade');
});

test('Motor server/erpAutomation.ts usa SAVEPOINTs para nunca bloquear operações operacionais', () => {
  const srcPath = path.resolve(process.cwd(), 'server/erpAutomation.ts');
  const src = fs.readFileSync(srcPath, 'utf8');
  assert.ok(src.includes('SAVEPOINT sp_auto_treasury'));
  assert.ok(src.includes('SAVEPOINT sp_auto_journal'));
  assert.ok(src.includes('ROLLBACK TO SAVEPOINT'));
  assert.ok(src.includes('validateDoubleEntry'));
});
