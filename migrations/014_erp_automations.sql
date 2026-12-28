-- OST Business360 — Fase 9: Automacoes ERP (ligacao Tesouraria ↔ Vendas/POS/Compras/Salarios/Impostos)
-- Adiciona rastreabilidade de origem aos movimentos de tesouraria e indices para contabilizacao automatica.

ALTER TABLE treasury_movements
  ADD COLUMN IF NOT EXISTS source_entity text,
  ADD COLUMN IF NOT EXISTS source_id uuid;

CREATE INDEX IF NOT EXISTS idx_treasury_movements_source
  ON treasury_movements (company_id, source_entity, source_id)
  WHERE source_entity IS NOT NULL AND source_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_journal_entries_source
  ON journal_entries (company_id, source_entity, source_id)
  WHERE source_entity IS NOT NULL AND source_id IS NOT NULL;
