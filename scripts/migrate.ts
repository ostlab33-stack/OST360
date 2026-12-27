import 'dotenv/config';
import { runMigrations } from '../server/migrateRunner.ts';

async function main() {
  const result = await runMigrations();
  if (result.error) {
    console.error('Falha na migração:', result.error);
    process.exit(1);
  }
  if (result.appUserExists && !result.appUserSafe) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Falha na migração:', err instanceof Error ? err.message : err);
  process.exit(1);
});
