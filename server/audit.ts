import type { PoolClient } from 'pg';

const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'token_hash',
  'secret',
  'mfa_secret_enc',
  'mfa_recovery_hashes',
  'account_number',
  'account_number_enc',
  'nib',
  'nib_enc',
  'iban',
  'iban_enc',
  'blob_data',
]);

export function redactSensitiveFields(
  input: Record<string, unknown> | null | undefined
): Record<string, unknown> | null {
  if (!input) return null;
  const output: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      output[k] = '[PROTEGIDO]';
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      output[k] = redactSensitiveFields(v as Record<string, unknown>);
    } else {
      output[k] = v;
    }
  }
  return output;
}

export async function writeAuditLog(
  client: PoolClient,
  params: {
    companyId: string;
    actorMembershipId: string | null;
    actorEmail: string;
    action: string;
    entityType: string;
    entityId?: string | null;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    reason?: string | null;
    ipPrefix?: string | null;
    requestId?: string | null;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO audit_logs (
      company_id, actor_membership_id, actor_email, action,
      entity_type, entity_id, before_json, after_json, reason, ip_prefix, request_id
    ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11)`,
    [
      params.companyId,
      params.actorMembershipId,
      params.actorEmail,
      params.action,
      params.entityType,
      params.entityId ?? null,
      JSON.stringify(redactSensitiveFields(params.before)),
      JSON.stringify(redactSensitiveFields(params.after)),
      params.reason ?? null,
      params.ipPrefix ?? null,
      params.requestId ?? null,
    ]
  );
}
