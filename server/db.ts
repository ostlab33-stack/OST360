import { Pool, type PoolClient } from 'pg';
import type { EnvironmentStatus } from '../shared/types.ts';
import { parseEncryptionKey } from './crypto.ts';

let poolInstance: Pool | null = null;

export function getPool(): Pool {
  if (!poolInstance) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL não configurada no servidor.');
    }
    const isLocal =
      connectionString.includes('localhost') ||
      connectionString.includes('127.0.0.1');
    poolInstance = new Pool({
      connectionString,
      max: 15,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 8_000,
      ssl: isLocal ? false : { rejectUnauthorized: true },
    });
  }
  return poolInstance;
}

export async function getEnvironmentStatus(): Promise<EnvironmentStatus> {
  const databaseConfigured = Boolean(process.env.DATABASE_URL?.trim());
  const migrationDatabaseConfigured = Boolean(process.env.MIGRATION_DATABASE_URL?.trim());
  const neonAuthConfigured = Boolean(process.env.NEON_AUTH_BASE_URL?.trim());
  const emailServiceConfigured =
    Boolean(process.env.RESEND_API_KEY?.trim()) &&
    Boolean(process.env.RESEND_FROM_EMAIL?.trim());
  const rawEncryptionKey = process.env.ENCRYPTION_KEY?.trim();
  const parsedEncryptionKey = parseEncryptionKey(rawEncryptionKey);
  const encryptionKeyConfigured = parsedEncryptionKey !== null;
  const encryptionKeyState: 'ok' | 'missing' | 'invalid' = encryptionKeyConfigured
    ? 'ok'
    : rawEncryptionKey
      ? 'invalid'
      : 'missing';

  const missingVars: string[] = [];
  if (!databaseConfigured) missingVars.push('DATABASE_URL');
  if (!migrationDatabaseConfigured) missingVars.push('MIGRATION_DATABASE_URL');
  if (!neonAuthConfigured) missingVars.push('NEON_AUTH_BASE_URL');
  if (!emailServiceConfigured) missingVars.push('RESEND_API_KEY', 'RESEND_FROM_EMAIL');
  if (!encryptionKeyConfigured) missingVars.push('ENCRYPTION_KEY');

  let databaseReachable = false;
  let schemaReady = false;
  let rlsVerified = false;
  let appRoleInfo: EnvironmentStatus['appRoleInfo'];
  let errorMessage: string | undefined;

  if (databaseConfigured) {
    let client: PoolClient | null = null;
    try {
      client = await getPool().connect();
      databaseReachable = true;

      const roleRes = await client.query(`
        SELECT current_user AS role_name, r.rolbypassrls, r.rolsuper
        FROM pg_roles r
        WHERE r.rolname = current_user
        LIMIT 1
      `);
      if (roleRes.rowCount && roleRes.rowCount > 0) {
        const row = roleRes.rows[0];
        appRoleInfo = {
          roleName: row.role_name,
          bypassRls: Boolean(row.rolbypassrls),
          isSuperuser: Boolean(row.rolsuper),
        };
      }

      const migRes = await client.query(
        `SELECT to_regclass('public.companies') IS NOT NULL AS ready`
      );
      schemaReady = Boolean(migRes.rows[0]?.ready);

      if (schemaReady) {
        const rlsRes = await client.query(`
          SELECT count(*)::int AS unprotected
          FROM pg_class c
          JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = 'public'
            AND c.relname IN (
              'companies', 'establishments', 'company_bank_accounts',
              'departments', 'job_titles', 'cost_centers',
              'company_memberships', 'role_permissions', 'user_permission_overrides',
              'user_invitations', 'user_sessions', 'company_files',
              'audit_logs', 'approval_policies', 'data_exports',
              'legal_rule_sets', 'legal_irps_brackets', 'legal_tax_rates',
              'legal_min_wages', 'legal_calendar_rules',
              'employees', 'employee_history', 'employee_documents',
              'employment_contracts', 'contract_amendments', 'contract_alerts',
              'contract_alert_email_logs', 'work_shifts',
              'attendance_closures', 'attendance_records', 'overtime_requests',
              'leave_requests', 'company_holidays',
              'payroll_items', 'payroll_runs', 'payroll_adjustments', 'payroll_lines',
              'customers', 'suppliers', 'catalog_items', 'warehouses',
              'stock_balances', 'stock_movements', 'document_sequences',
              'sales_documents', 'sales_document_lines', 'sales_payments', 'recurring_invoices',
              'purchase_budgets', 'purchase_documents', 'purchase_document_lines', 'purchase_payments',
              'treasury_accounts', 'treasury_movements', 'cash_closures', 'bank_statement_lines',
              'exchange_rates', 'chart_of_accounts', 'accounting_mappings', 'accounting_period_closures',
              'journal_entries', 'journal_entry_lines', 'fixed_assets',
              'tax_obligations', 'tax_obligation_items', 'document_templates', 'issued_report_documents',
              'disciplinary_cases', 'terminations', 'job_openings', 'job_applications',
              'performance_goals', 'performance_reviews', 'training_records', 'hr_tasks',
              'employee_data_update_requests',
              'pos_registers', 'pos_shifts', 'pos_cash_movements',
              'document_series', 'purchase_orders', 'purchase_order_lines',
              'stock_lots', 'stock_inventories', 'stock_inventory_lines', 'treasury_cheques',
              'biometric_devices', 'biometric_punches_raw'
            )
            AND (NOT c.relrowsecurity OR NOT c.relforcerowsecurity)
        `);
        const unprotected = Number(rlsRes.rows[0]?.unprotected ?? 1);
        rlsVerified =
          unprotected === 0 &&
          appRoleInfo !== undefined &&
          !appRoleInfo.bypassRls &&
          !appRoleInfo.isSuperuser;
      }
    } catch (err) {
      errorMessage = 'Não foi possível ligar ao armazenamento de dados.';
    } finally {
      client?.release();
    }
  }

  const ready =
    databaseConfigured &&
    neonAuthConfigured &&
    encryptionKeyConfigured &&
    databaseReachable &&
    schemaReady &&
    rlsVerified;

  return {
    databaseConfigured,
    migrationDatabaseConfigured,
    neonAuthConfigured,
    emailServiceConfigured,
    encryptionKeyConfigured,
    encryptionKeyState,
    fileStorageDriver: 'pg',
    missingVars,
    databaseReachable,
    schemaReady,
    rlsVerified,
    ready,
    appRoleInfo,
    errorMessage,
  };
}

export interface TenantTxContext {
  companyId: string;
  membershipId?: string | null;
}

/**
 * Executa operacoes dentro de uma transaccao PostgreSQL com SET LOCAL
 * para isolamento estrito por empresa (RLS com FORCE).
 * Como o pool reutiliza ligacoes, SET LOCAL e limpo automaticamente no COMMIT/ROLLBACK.
 */
export async function withTenantTransaction<T>(
  ctx: TenantTxContext,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.current_company_id', $1, true)`,
      [ctx.companyId]
    );
    if (ctx.membershipId) {
      await client.query(
        `SELECT set_config('app.current_membership_id', $1, true)`,
        [ctx.membershipId]
      );
    }
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function withPlainTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
