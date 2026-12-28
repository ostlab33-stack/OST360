import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { PoolClient } from 'pg';
import {
  DEFAULT_ROLE_MATRIX,
  MODULE_KEYS,
  type ActionKey,
  type ModuleKey,
  type UserRole,
} from '../shared/constants.ts';
import type { PermissionSet } from '../shared/types.ts';
import { maskIpPrefix, sha256Hex } from './crypto.ts';
import { withPlainTransaction, withTenantTransaction } from './db.ts';

export interface AuthenticatedRequest extends Request {
  requestId?: string;
  ipPrefix?: string;
  authUser?: {
    id: string;
    email: string;
    name?: string | null;
    jtiHash: string;
  };
  tenant?: {
    companyId: string;
    membershipId: string;
    email: string;
    fullName: string;
    role: UserRole;
    departmentId: string | null;
    mfaEnabled: boolean;
    permissions: Record<ModuleKey, PermissionSet>;
    activeUserCount: number;
  };
}

let cachedJwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let cachedJwksUrl = '';

function getJwks() {
  const authBaseUrl = process.env.NEON_AUTH_BASE_URL?.trim().replace(/\/+$/, '');
  if (!authBaseUrl) {
    throw new Error('NEON_AUTH_BASE_URL não configurada.');
  }
  const jwksUrl =
    process.env.NEON_AUTH_JWKS_URL?.trim() || `${authBaseUrl}/.well-known/jwks.json`;
  if (!cachedJwks || cachedJwksUrl !== jwksUrl) {
    cachedJwks = createRemoteJWKSet(new URL(jwksUrl));
    cachedJwksUrl = jwksUrl;
  }
  const origin = new URL(authBaseUrl).origin;
  const issuer = origin === authBaseUrl ? origin : [origin, authBaseUrl];
  return { jwks: cachedJwks, issuer };
}

export async function verifyBearerJwt(token: string): Promise<{
  id: string;
  email: string;
  name?: string | null;
  jtiHash: string;
}> {
  const { jwks, issuer } = getJwks();
  const audience = process.env.NEON_AUTH_AUDIENCE?.trim() || undefined;
  const { payload } = await jwtVerify(token, jwks, {
    issuer,
    ...(audience ? { audience } : {}),
  });

  const sub = typeof payload.sub === 'string' ? payload.sub : '';
  const email = typeof payload.email === 'string' ? payload.email : '';
  if (!sub || !email) {
    throw new Error('Token JWT sem identificador de utilizador ou e-mail.');
  }

  const jtiSource = typeof payload.jti === 'string' ? payload.jti : token;
  return {
    id: sub,
    email: email.toLowerCase(),
    name: typeof payload.name === 'string' ? payload.name : null,
    jtiHash: sha256Hex(jtiSource),
  };
}

export async function resolveEffectivePermissions(
  client: PoolClient,
  companyId: string,
  membershipId: string,
  role: UserRole
): Promise<Record<ModuleKey, PermissionSet>> {
  const base = structuredClone(DEFAULT_ROLE_MATRIX[role]);

  const roleRes = await client.query(
    `SELECT module_key, can_view, can_create, can_edit, can_approve, can_export
     FROM role_permissions
     WHERE company_id = $1 AND role = $2`,
    [companyId, role]
  );

  for (const row of roleRes.rows) {
    const key = row.module_key as ModuleKey;
    if (MODULE_KEYS.includes(key)) {
      base[key] = {
        can_view: Boolean(row.can_view),
        can_create: Boolean(row.can_create),
        can_edit: Boolean(row.can_edit),
        can_approve: Boolean(row.can_approve),
        can_export: Boolean(row.can_export),
      };
    }
  }

  const overrideRes = await client.query(
    `SELECT module_key, can_view, can_create, can_edit, can_approve, can_export
     FROM user_permission_overrides
     WHERE company_id = $1 AND membership_id = $2`,
    [companyId, membershipId]
  );

  for (const row of overrideRes.rows) {
    const key = row.module_key as ModuleKey;
    if (MODULE_KEYS.includes(key)) {
      base[key] = {
        can_view: Boolean(row.can_view),
        can_create: Boolean(row.can_create),
        can_edit: Boolean(row.can_edit),
        can_approve: Boolean(row.can_approve),
        can_export: Boolean(row.can_export),
      };
    }
  }

  return base;
}

/**
 * Middleware: valida apenas o JWT via JWKS (para onboarding / aceitacao de convite).
 */
export async function requireJwtAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  req.ipPrefix = maskIpPrefix(req.ip);

  if (!process.env.NEON_AUTH_BASE_URL?.trim() || !process.env.DATABASE_URL?.trim()) {
    return res.status(503).json({
      error: 'O início de sessão ou o armazenamento ainda não está configurado.',
    });
  }

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Sessão em falta. Inicie sessão novamente.' });
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    return res.status(401).json({ error: 'Token de sessão inválido.' });
  }

  try {
    req.authUser = await verifyBearerJwt(token);
    return next();
  } catch {
    return res.status(401).json({ error: 'Sessão inválida ou expirada. Inicie sessão novamente.' });
  }
}

/**
 * Middleware: valida JWT e resolve company_id + role + permissoes exclusivamente no servidor.
 * Nunca aceita company_id ou perfil do browser.
 */
export async function requireTenant(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) {
  await requireJwtAuth(req, res, async () => {
    try {
      const authUser = req.authUser!;
      const resolved = await withPlainTransaction(async (client) => {
        const result = await client.query(
          `SELECT * FROM ost_resolve_membership($1)`,
          [authUser.id]
        );
        return result.rows[0] ?? null;
      });

      if (!resolved) {
        return res.status(403).json({
          code: 'NO_COMPANY',
          error: 'Utilizador ainda não associado a nenhuma empresa. Conclua o assistente inicial.',
        });
      }

      if (resolved.status !== 'active') {
        return res.status(403).json({
          code: 'ACCOUNT_SUSPENDED',
          error: 'A sua conta encontra-se suspensa ou removida. Contacte o administrador da sua empresa.',
        });
      }

      const tenantData = await withTenantTransaction(
        { companyId: resolved.company_id, membershipId: resolved.membership_id },
        async (client) => {
          // Verificar se a sessao foi revogada manualmente
          const sessCheck = await client.query(
            `SELECT id, revoked_at FROM user_sessions WHERE jti_hash = $1 LIMIT 1`,
            [authUser.jtiHash]
          );
          if (sessCheck.rowCount && sessCheck.rows[0].revoked_at) {
            return { revoked: true as const };
          }

          if (!sessCheck.rowCount) {
            await client.query(
              `INSERT INTO user_sessions (company_id, membership_id, jti_hash, user_agent, ip_prefix, expires_at)
               VALUES ($1, $2, $3, $4, $5, now() + interval '12 hours')
               ON CONFLICT (jti_hash) DO UPDATE SET last_seen_at = now()`,
              [
                resolved.company_id,
                resolved.membership_id,
                authUser.jtiHash,
                String(req.headers['user-agent'] ?? '').slice(0, 240),
                req.ipPrefix ?? 'unknown',
              ]
            );
          } else {
            await client.query(
              `UPDATE user_sessions SET last_seen_at = now() WHERE id = $1`,
              [sessCheck.rows[0].id]
            );
          }

          const permissions = await resolveEffectivePermissions(
            client,
            resolved.company_id,
            resolved.membership_id,
            resolved.role as UserRole
          );

          const countRes = await client.query(
            `SELECT count(*)::int AS active_count
             FROM company_memberships
             WHERE company_id = $1 AND status = 'active'`,
            [resolved.company_id]
          );

          return {
            revoked: false as const,
            permissions,
            activeUserCount: Number(countRes.rows[0]?.active_count ?? 1),
          };
        }
      );

      if (tenantData.revoked) {
        return res.status(401).json({
          error: 'Esta sessão foi encerrada. Inicie sessão novamente.',
        });
      }

      req.tenant = {
        companyId: resolved.company_id,
        membershipId: resolved.membership_id,
        email: resolved.email,
        fullName: resolved.full_name,
        role: resolved.role as UserRole,
        departmentId: resolved.department_id,
        mfaEnabled: Boolean(resolved.mfa_enabled),
        permissions: tenantData.permissions,
        activeUserCount: tenantData.activeUserCount,
      };

      return next();
    } catch (err) {
      console.error('Erro ao resolver contexto da empresa:', err);
      return res.status(500).json({ error: 'Erro interno ao validar acesso à empresa.' });
    }
  });
}

export function requirePermission(moduleKey: ModuleKey, action: ActionKey) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    if (!req.tenant) {
      return res.status(401).json({ error: 'Sessão inválida.' });
    }
    const perm = req.tenant.permissions[moduleKey];
    if (!perm || !perm[action]) {
      return res.status(403).json({
        error: 'Sem permissão para executar esta acção nesta área.',
      });
    }
    return next();
  };
}

/**
 * Regra de segregacao de funcoes: "quem cria nao aprova".
 * Quando a empresa possui apenas 1 utilizador activo, permite e retorna
 * singleUserOverride = true para ser obrigatoriamente auditado.
 */
export async function evaluateSegregationOfDuties(
  client: PoolClient,
  companyId: string,
  creatorMembershipId: string | null,
  approverMembershipId: string
): Promise<{ allowed: boolean; singleUserOverride: boolean; reason?: string }> {
  if (!creatorMembershipId || creatorMembershipId !== approverMembershipId) {
    return { allowed: true, singleUserOverride: false };
  }

  const countRes = await client.query(
    `SELECT count(*)::int AS active_count
     FROM company_memberships
     WHERE company_id = $1 AND status = 'active'`,
    [companyId]
  );
  const activeCount = Number(countRes.rows[0]?.active_count ?? 1);

  if (activeCount <= 1) {
    return {
      allowed: true,
      singleUserOverride: true,
      reason: 'Excepção auditada: empresa com apenas um utilizador activo.',
    };
  }

  return {
    allowed: false,
    singleUserOverride: false,
    reason: 'Segregação de funções: quem criou o registo não pode aprová-lo quando existem outros utilizadores activos.',
  };
}
