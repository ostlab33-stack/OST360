import type { PoolClient } from 'pg';
import type { AccountingMappingKey } from '../shared/accountingMappings.ts';
import { validateDoubleEntry } from '../shared/mozambiqueFinanceEngine.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface AutoResult {
  posted: boolean;
  id?: string;
  reason?: string;
}

function paymentMethodToTreasuryTypes(method: string): string[] {
  if (method === 'numerario') return ['caixa', 'banco'];
  if (method === 'mpesa') return ['mpesa', 'banco'];
  if (method === 'emola') return ['emola', 'banco'];
  if (method === 'mkesh') return ['mkesh', 'banco'];
  return ['banco', 'caixa'];
}

/**
 * Regista automaticamente um movimento de tesouraria e actualiza o saldo da conta.
 * Usa SAVEPOINT para nunca bloquear uma venda/compra/folha caso falte configuracao.
 */
export async function recordAutoTreasuryMovement(
  client: PoolClient,
  params: {
    companyId: string;
    membershipId: string | null;
    movementType: 'entrada' | 'saida';
    movementDate: string;
    amount: number;
    method: string;
    preferredAccountId?: string | null;
    description: string;
    reference?: string | null;
    sourceEntity: string;
    sourceId: string;
  }
): Promise<AutoResult> {
  const amount = round2(params.amount);
  if (amount <= 0) return { posted: false, reason: 'Valor igual a zero.' };

  await client.query('SAVEPOINT sp_auto_treasury');
  try {
    let accountId: string | null = null;
    if (params.preferredAccountId) {
      const chk = await client.query(
        `SELECT id FROM treasury_accounts WHERE id = $1 AND is_active = true LIMIT 1`,
        [params.preferredAccountId]
      );
      if (chk.rowCount) accountId = chk.rows[0].id;
    }

    if (!accountId) {
      const candidateTypes = paymentMethodToTreasuryTypes(params.method);
      for (const accType of candidateTypes) {
        const res = await client.query(
          `SELECT id FROM treasury_accounts WHERE account_type = $1 AND is_active = true ORDER BY created_at ASC LIMIT 1`,
          [accType]
        );
        if (res.rowCount) {
          accountId = res.rows[0].id;
          break;
        }
      }
    }

    if (!accountId) {
      const anyRes = await client.query(
        `SELECT id FROM treasury_accounts WHERE is_active = true ORDER BY created_at ASC LIMIT 1`
      );
      if (anyRes.rowCount) accountId = anyRes.rows[0].id;
    }

    if (!accountId) {
      await client.query('RELEASE SAVEPOINT sp_auto_treasury');
      return { posted: false, reason: 'Nenhuma conta de tesouraria activa configurada.' };
    }

    const ins = await client.query(
      `INSERT INTO treasury_movements (
        company_id, account_id, movement_type, movement_date,
        amount, currency, fx_rate, amount_mzn, description, reference,
        source_entity, source_id, created_by_membership_id
      ) VALUES ($1,$2,$3,$4,$5,'MZN',1,$5,$6,$7,$8,$9,$10)
      RETURNING id`,
      [
        params.companyId,
        accountId,
        params.movementType,
        params.movementDate.slice(0, 10),
        amount,
        params.description.slice(0, 240),
        params.reference ?? null,
        params.sourceEntity,
        params.sourceId,
        params.membershipId,
      ]
    );

    const delta = params.movementType === 'entrada' ? amount : -amount;
    await client.query(
      `UPDATE treasury_accounts SET current_balance = current_balance + $2 WHERE id = $1`,
      [accountId, delta]
    );

    await client.query('RELEASE SAVEPOINT sp_auto_treasury');
    return { posted: true, id: ins.rows[0].id };
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT sp_auto_treasury');
    await client.query('RELEASE SAVEPOINT sp_auto_treasury');
    return {
      posted: false,
      reason: err instanceof Error ? err.message : 'Erro ao registar movimento automático em tesouraria.',
    };
  }
}

export async function getAccountingMappingMap(
  client: PoolClient,
  keys: AccountingMappingKey[]
): Promise<Partial<Record<AccountingMappingKey, string>>> {
  const res = await client.query(
    `SELECT mapping_key, account_id FROM accounting_mappings WHERE mapping_key = ANY($1::text[])`,
    [keys]
  );
  const map: Partial<Record<AccountingMappingKey, string>> = {};
  for (const row of res.rows) {
    map[row.mapping_key as AccountingMappingKey] = row.account_id;
  }
  return map;
}

export interface AutoJournalLine {
  mappingKey: AccountingMappingKey;
  description?: string;
  debit?: number;
  credit?: number;
}

/**
 * Lanca automaticamente um movimento contabilistico em partidas dobradas
 * usando exclusivamente os codigos PGC mapeados pela propria empresa em accounting_mappings.
 * Nunca inventa contas e nunca bloqueia a operacao comercial se o mapeamento nao estiver pronto
 * ou se o periodo contabilistico estiver fechado.
 */
export async function postAutoJournalEntry(
  client: PoolClient,
  params: {
    companyId: string;
    membershipId: string | null;
    journalCode: string;
    entryDate: string;
    description: string;
    reference?: string | null;
    sourceEntity: string;
    sourceId: string;
    lines: AutoJournalLine[];
  }
): Promise<AutoResult> {
  const normalizedLines = params.lines
    .map((l) => ({
      mappingKey: l.mappingKey,
      description: l.description ?? params.description,
      debit: round2(l.debit ?? 0),
      credit: round2(l.credit ?? 0),
    }))
    .filter((l) => l.debit > 0 || l.credit > 0);

  if (normalizedLines.length < 2) {
    return { posted: false, reason: 'Linhas insuficientes para lançamento contabilístico.' };
  }

  const check = validateDoubleEntry(normalizedLines.map((l) => ({ debit: l.debit, credit: l.credit })));
  if (!check.balanced) {
    return {
      posted: false,
      reason: `Lançamento automático desequilibrado (${check.totalDebit.toFixed(2)} ≠ ${check.totalCredit.toFixed(2)}).`,
    };
  }

  const requiredKeys = Array.from(new Set(normalizedLines.map((l) => l.mappingKey)));

  await client.query('SAVEPOINT sp_auto_journal');
  try {
    const map = await getAccountingMappingMap(client, requiredKeys);
    const missing = requiredKeys.filter((k) => !map[k]);
    if (missing.length > 0) {
      await client.query('RELEASE SAVEPOINT sp_auto_journal');
      return {
        posted: false,
        reason: `Mapeamento contabilístico em falta: ${missing.join(', ')}.`,
      };
    }

    const entryDate = params.entryDate.slice(0, 10);
    const periodMonth = entryDate.slice(0, 7);

    const closedRes = await client.query(
      `SELECT 1 FROM accounting_period_closures WHERE period_month = $1 LIMIT 1`,
      [periodMonth]
    );
    if (closedRes.rowCount) {
      await client.query('RELEASE SAVEPOINT sp_auto_journal');
      return { posted: false, reason: `Período contabilístico ${periodMonth} já fechado.` };
    }

    const numRes = await client.query(
      `SELECT COALESCE(MAX(entry_number), 0)::int + 1 AS next_num FROM journal_entries`
    );
    const nextNum = Number(numRes.rows[0].next_num);

    const entryRes = await client.query(
      `INSERT INTO journal_entries (
        company_id, entry_number, journal_code, entry_date, period_month,
        description, reference, source_entity, source_id, status,
        total_debit, total_credit, created_by_membership_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'posted',$10,$11,$12)
      RETURNING id`,
      [
        params.companyId,
        nextNum,
        params.journalCode.toUpperCase(),
        entryDate,
        periodMonth,
        params.description.slice(0, 240),
        params.reference ?? null,
        params.sourceEntity,
        params.sourceId,
        check.totalDebit,
        check.totalCredit,
        params.membershipId,
      ]
    );
    const entryId = entryRes.rows[0].id;

    for (let i = 0; i < normalizedLines.length; i++) {
      const l = normalizedLines[i];
      await client.query(
        `INSERT INTO journal_entry_lines (company_id, entry_id, account_id, description, debit, credit, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [params.companyId, entryId, map[l.mappingKey]!, l.description.slice(0, 200), l.debit, l.credit, i]
      );
    }

    await client.query('RELEASE SAVEPOINT sp_auto_journal');
    return { posted: true, id: entryId };
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT sp_auto_journal');
    await client.query('RELEASE SAVEPOINT sp_auto_journal');
    return {
      posted: false,
      reason: err instanceof Error ? err.message : 'Erro ao contabilizar automaticamente.',
    };
  }
}
