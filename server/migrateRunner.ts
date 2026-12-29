import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';

export interface MigrationRunResult {
  applied: string[];
  skipped: string[];
  appUserExists: boolean;
  appUserSafe: boolean;
  error?: string;
}

/**
 * Executa migracoes SQL idempotentes usando apenas MIGRATION_DATABASE_URL (owner).
 * Nunca expoe strings de ligacao nem credenciais nos logs.
 */
export async function runMigrations(): Promise<MigrationRunResult> {
  const migrationUrl = process.env.MIGRATION_DATABASE_URL?.trim();
  if (!migrationUrl) {
    return {
      applied: [],
      skipped: [],
      appUserExists: false,
      appUserSafe: false,
      error: 'MIGRATION_DATABASE_URL não está definida.',
    };
  }

  const isLocal = migrationUrl.includes('localhost') || migrationUrl.includes('127.0.0.1');
  const pool = new Pool({
    connectionString: migrationUrl,
    max: 1,
    connectionTimeoutMillis: 10_000,
    ssl: isLocal ? false : { rejectUnauthorized: true },
  });

  const applied: string[] = [];
  const skipped: string[] = [];
  let appUserExists = false;
  let appUserSafe = false;

  let client = null;
  try {
    client = await pool.connect();
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    const migrationsDir = path.resolve(process.cwd(), 'migrations');
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const check = await client.query('SELECT 1 FROM schema_migrations WHERE version = $1', [file]);
      if (check.rowCount && check.rowCount > 0) {
        console.log(`[MIGRATE][SKIP] ${file} (já aplicada)`);
        skipped.push(file);
        continue;
      }

      const sql = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
      console.log(`[MIGRATE][APPLY] ${file} ...`);
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
        await client.query('COMMIT');
        console.log(`[MIGRATE][OK] ${file}`);
        applied.push(file);
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        const msg = err instanceof Error ? err.message : String(err);
        console.error(`[MIGRATE][FAIL] ${file}: ${msg}`);
        return { applied, skipped, appUserExists, appUserSafe, error: `${file}: ${msg}` };
      }
    }

    // Se o papel app_user existir, aplica privilegios minimos automaticamente (sem BYPASSRLS)
    const appUserCheck = await client.query(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'app_user'`
    );
    if (appUserCheck.rowCount && appUserCheck.rowCount > 0) {
      appUserExists = true;
      const roleInfo = appUserCheck.rows[0];
      if (roleInfo.rolsuper || roleInfo.rolbypassrls) {
        console.error('[MIGRATE][WARN] O papel app_user possui SUPERUSER ou BYPASSRLS!');
        appUserSafe = false;
      } else {
        appUserSafe = true;
        await client.query(`GRANT USAGE ON SCHEMA public TO app_user;`);
        await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;`);
        await client.query(`REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM app_user;`);
        await client.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user;`);
        await client.query(`GRANT EXECUTE ON FUNCTION ost_resolve_membership(text) TO app_user;`);
        await client.query(
          `GRANT EXECUTE ON FUNCTION ost_create_company_onboarding(text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,text,date,text,text,text) TO app_user;`
        );
        await client.query(
          `GRANT EXECUTE ON FUNCTION ost_accept_invitation(text,text,text,text,text,text) TO app_user;`
        );
        console.log('[MIGRATE][OK] Privilégios mínimos aplicados ao papel app_user (audit_logs append-only).');
      }
    } else {
      console.log('[MIGRATE][INFO] Papel app_user ainda não existe nesta base de dados.');
    }

    return { applied, skipped, appUserExists, appUserSafe };
  } finally {
    client?.release();
    await pool.end();
  }
}
