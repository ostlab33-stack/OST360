import { Router } from 'express';
import {
  DEFAULT_ROLE_MATRIX,
  MODULE_KEYS,
  USER_ROLES,
  type UserRole,
} from '../../shared/constants.ts';
import {
  inviteUserSchema,
  mfaVerifySchema,
  rolePermissionUpdateSchema,
  updateMemberSchema,
} from '../../shared/schemas.ts';
import { requirePermission, requireTenant, type AuthenticatedRequest } from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import {
  decryptSensitive,
  encryptSensitive,
  generateRecoveryCodes,
  generateSecureToken,
  generateTotpSecret,
  sha256Hex,
  verifyTotpCode,
} from '../crypto.ts';
import { withTenantTransaction } from '../db.ts';

const router = Router();

router.get('/users', requireTenant, requirePermission('utilizadores', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const members = await client.query(
      `SELECT id, company_id, auth_user_id, email, full_name, role, department_id, status, mfa_enabled, last_login_at, created_at, updated_at
       FROM company_memberships
       ORDER BY created_at ASC`
    );
    const invitations = await client.query(
      `SELECT id, email, role, department_id, expires_at, accepted_at, revoked_at, created_at
       FROM user_invitations
       WHERE accepted_at IS NULL AND revoked_at IS NULL
       ORDER BY created_at DESC`
    );
    return { members: members.rows, invitations: invitations.rows };
  });
  return res.json(data);
});

router.post('/users/invite', requireTenant, requirePermission('utilizadores', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = inviteUserSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  const { token, tokenHash } = generateSecureToken(32);

  try {
    const inv = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const existing = await client.query(
        `SELECT id FROM company_memberships WHERE lower(email) = lower($1) AND status <> 'removed' LIMIT 1`,
        [d.email]
      );
      if (existing.rowCount && existing.rowCount > 0) {
        throw new Error('Já existe um utilizador activo ou suspenso com este e-mail.');
      }

      const r = await client.query(
        `INSERT INTO user_invitations (company_id, email, role, department_id, token_hash, expires_at, created_by_membership_id)
         VALUES ($1, lower($2), $3, $4, $5, now() + interval '72 hours', $6)
         RETURNING id, email, role, department_id, expires_at, accepted_at, revoked_at, created_at`,
        [t.companyId, d.email, d.role, d.department_id ?? null, tokenHash, t.membershipId]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'invitation.create',
        entityType: 'user_invitations',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return r.rows[0];
    });

    const baseUrl = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
    const inviteUrl = `${baseUrl.replace(/\/+$/, '')}/?convite=${encodeURIComponent(token)}`;

    return res.status(201).json({
      invitation: inv,
      inviteUrl,
      emailDeliveryStatus: 'Não integrado',
    });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao criar convite.' });
  }
});

router.delete('/users/invitations/:id', requireTenant, requirePermission('utilizadores', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `UPDATE user_invitations SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL RETURNING id, email`,
      [id]
    );
    if (r.rowCount && r.rowCount > 0) {
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'invitation.revoke',
        entityType: 'user_invitations',
        entityId: id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
    }
  });
  return res.json({ ok: true });
});

router.patch('/users/:id', requireTenant, requirePermission('utilizadores', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const parsed = updateMemberSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const targetId = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(targetId)) {
    return res.status(400).json({ error: 'Identificador de utilizador inválido.' });
  }
  const d = parsed.data;

  // Regra critica: ninguem altera o proprio perfil ou estado
  if (targetId === t.membershipId && (d.role !== undefined || d.status !== undefined)) {
    return res.status(403).json({
      error: 'Por segurança, nenhum utilizador pode alterar o próprio perfil ou estado.',
    });
  }

  try {
    const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(
        `SELECT id, email, full_name, role, department_id, status FROM company_memberships WHERE id = $1 FOR UPDATE`,
        [targetId]
      );
      const before = beforeRes.rows[0];
      if (!before) return null;

      const r = await client.query(
        `UPDATE company_memberships
         SET role = COALESCE($2, role),
             department_id = CASE WHEN $3::boolean THEN $4::uuid ELSE department_id END,
             status = COALESCE($5, status),
             full_name = COALESCE($6, full_name)
         WHERE id = $1
         RETURNING id, company_id, auth_user_id, email, full_name, role, department_id, status, mfa_enabled, last_login_at, created_at, updated_at`,
        [
          targetId,
          d.role ?? null,
          d.department_id !== undefined,
          d.department_id ?? null,
          d.status ?? null,
          d.full_name ?? null,
        ]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'user.update',
        entityType: 'company_memberships',
        entityId: targetId,
        before,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });

    if (!updated) {
      return res.status(404).json({ error: 'Utilizador não encontrado nesta empresa.' });
    }
    return res.json(updated);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Erro ao actualizar utilizador.';
    return res.status(400).json({ error: msg });
  }
});

// --- Matriz de Permissoes ---
router.get('/permissions', requireTenant, requirePermission('utilizadores', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const customRes = await client.query(
      `SELECT role, module_key, can_view, can_create, can_edit, can_approve, can_export FROM role_permissions`
    );
    const customMap = new Map<string, (typeof customRes.rows)[number]>();
    for (const r of customRes.rows) {
      customMap.set(`${r.role}:${r.module_key}`, r);
    }

    const result = [];
    for (const role of USER_ROLES) {
      for (const moduleKey of MODULE_KEYS) {
        const override = customMap.get(`${role}:${moduleKey}`);
        const def = DEFAULT_ROLE_MATRIX[role as UserRole][moduleKey];
        result.push({
          role,
          module_key: moduleKey,
          can_view: override ? Boolean(override.can_view) : def.can_view,
          can_create: override ? Boolean(override.can_create) : def.can_create,
          can_edit: override ? Boolean(override.can_edit) : def.can_edit,
          can_approve: override ? Boolean(override.can_approve) : def.can_approve,
          can_export: override ? Boolean(override.can_export) : def.can_export,
        });
      }
    }
    return result;
  });
  return res.json(rows);
});

router.put('/permissions', requireTenant, requirePermission('utilizadores', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  if (t.role !== 'admin') {
    return res.status(403).json({ error: 'Apenas o Admin da empresa pode alterar a matriz de permissões.' });
  }
  const parsed = rolePermissionUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Dados de permissões inválidos.' });
  }

  await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    for (const p of parsed.data.permissions) {
      // Garantir que Admin nunca se bloqueia do modulo utilizadores ou definicoes
      if (p.role === 'admin' && (p.module_key === 'utilizadores' || p.module_key === 'definicoes')) {
        continue;
      }
      await client.query(
        `INSERT INTO role_permissions (company_id, role, module_key, can_view, can_create, can_edit, can_approve, can_export)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (company_id, role, module_key) DO UPDATE
         SET can_view = EXCLUDED.can_view,
             can_create = EXCLUDED.can_create,
             can_edit = EXCLUDED.can_edit,
             can_approve = EXCLUDED.can_approve,
             can_export = EXCLUDED.can_export,
             updated_at = now()`,
        [t.companyId, p.role, p.module_key, p.can_view, p.can_create, p.can_edit, p.can_approve, p.can_export]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'permissions.update',
      entityType: 'role_permissions',
      after: { updatedCount: parsed.data.permissions.length },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
  });

  return res.json({ ok: true });
});

// --- Sessoes ---
router.get('/sessions', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const isAdmin = t.role === 'admin';
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    if (isAdmin) {
      return (
        await client.query(`
          SELECT s.id, s.membership_id, m.full_name, m.email, s.user_agent, s.ip_prefix, s.created_at, s.last_seen_at, s.revoked_at, s.expires_at
          FROM user_sessions s
          JOIN company_memberships m ON m.id = s.membership_id
          ORDER BY s.last_seen_at DESC
          LIMIT 50
        `)
      ).rows;
    }
    return (
      await client.query(
        `SELECT id, membership_id, user_agent, ip_prefix, created_at, last_seen_at, revoked_at, expires_at
         FROM user_sessions
         WHERE membership_id = $1
         ORDER BY last_seen_at DESC
         LIMIT 20`,
        [t.membershipId]
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/sessions/:id/revoke', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  const ok = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const cond = t.role === 'admin' ? '' : 'AND membership_id = $2';
    const params = t.role === 'admin' ? [id] : [id, t.membershipId];
    const r = await client.query(
      `UPDATE user_sessions SET revoked_at = now() WHERE id = $1 ${cond} AND revoked_at IS NULL RETURNING id, membership_id`,
      params
    );
    if (r.rowCount && r.rowCount > 0) {
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'session.revoke',
        entityType: 'user_sessions',
        entityId: id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return true;
    }
    return false;
  });
  if (!ok) {
    return res.status(404).json({ error: 'Sessão não encontrada ou já encerrada.' });
  }
  return res.json({ ok: true });
});

// --- MFA TOTP real (RFC 6238) ---
router.post('/mfa/setup', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  try {
    const secret = generateTotpSecret();
    const encrypted = encryptSensitive(secret);
    await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      await client.query(
        `UPDATE company_memberships SET mfa_secret_enc = $2, mfa_enabled = false WHERE id = $1`,
        [t.membershipId, encrypted]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'mfa.setup_initiated',
        entityType: 'company_memberships',
        entityId: t.membershipId,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
    });
    const otpauthUrl = `otpauth://totp/OST%20Business360:${encodeURIComponent(t.email)}?secret=${secret}&issuer=OST%20Business360&digits=6&period=30`;
    return res.json({ secret, otpauthUrl });
  } catch {
    return res.status(500).json({ error: 'Não foi possível preparar a segurança adicional. Tente novamente.' });
  }
});

router.post('/mfa/enable', requireTenant, async (req: AuthenticatedRequest, res) => {
  const parsed = mfaVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Código inválido.' });
  }
  const t = req.tenant!;
  const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(`SELECT mfa_secret_enc FROM company_memberships WHERE id = $1`, [t.membershipId]);
    const enc = r.rows[0]?.mfa_secret_enc;
    if (!enc) return { ok: false as const, error: 'Inicie primeiro a configuração de MFA.' };
    const secret = decryptSensitive(enc);
    if (!verifyTotpCode(secret, parsed.data.code)) {
      return { ok: false as const, error: 'Código TOTP incorrecto ou expirado.' };
    }
    const recovery = generateRecoveryCodes(8);
    await client.query(
      `UPDATE company_memberships SET mfa_enabled = true, mfa_recovery_hashes = $2 WHERE id = $1`,
      [t.membershipId, recovery.hashes]
    );
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'mfa.enabled',
      entityType: 'company_memberships',
      entityId: t.membershipId,
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { ok: true as const, recoveryCodes: recovery.plain };
  });

  if (!result.ok) {
    return res.status(400).json({ error: result.error });
  }
  return res.json({ enabled: true, recoveryCodes: result.recoveryCodes });
});

router.post('/mfa/disable', requireTenant, async (req: AuthenticatedRequest, res) => {
  const parsed = mfaVerifySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Código inválido.' });
  }
  const t = req.tenant!;
  const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(`SELECT mfa_secret_enc FROM company_memberships WHERE id = $1`, [t.membershipId]);
    const enc = r.rows[0]?.mfa_secret_enc;
    if (!enc) return { ok: false as const };
    const secret = decryptSensitive(enc);
    if (!verifyTotpCode(secret, parsed.data.code)) return { ok: false as const };
    await client.query(
      `UPDATE company_memberships SET mfa_enabled = false, mfa_secret_enc = NULL, mfa_recovery_hashes = NULL WHERE id = $1`,
      [t.membershipId]
    );
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'mfa.disabled',
      entityType: 'company_memberships',
      entityId: t.membershipId,
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { ok: true as const };
  });
  if (!result.ok) {
    return res.status(400).json({ error: 'Código TOTP incorrecto.' });
  }
  return res.json({ enabled: false });
});

// Helper exportado para validacao de recovery code no futuro
export function isValidRecoveryCode(code: string, hashes: string[] | null): boolean {
  if (!hashes) return false;
  const h = sha256Hex(code.trim().toUpperCase());
  return hashes.includes(h);
}

export default router;
