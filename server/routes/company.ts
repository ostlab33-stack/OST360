import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import {
  acceptInviteSchema,
  bankAccountSchema,
  companyCreateSchema,
  companyUpdateSchema,
  costCenterSchema,
  departmentSchema,
  establishmentSchema,
  importRowsSchema,
  jobTitleSchema,
} from '../../shared/schemas.ts';
import type { UserRole } from '../../shared/constants.ts';
import {
  requireJwtAuth,
  requirePermission,
  requireTenant,
  resolveEffectivePermissions,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { encryptSensitive, sha256Hex } from '../crypto.ts';
import { withPlainTransaction, withTenantTransaction } from '../db.ts';

const router = Router();

const uploadLogo = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 },
});

const uploadSheet = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function hasValidImageMagic(buf: Buffer, mime: string): boolean {
  if (mime === 'image/png') {
    return buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  }
  if (mime === 'image/jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  if (mime === 'image/webp') {
    return buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  }
  return false;
}

// --- Sessao / Onboarding ---
router.get('/me', requireJwtAuth, async (req: AuthenticatedRequest, res) => {
  const authUser = req.authUser!;
  try {
    const resolved = await withPlainTransaction(async (client) => {
      const r = await client.query(`SELECT * FROM ost_resolve_membership($1)`, [authUser.id]);
      return r.rows[0] ?? null;
    });

    if (!resolved) {
      return res.json({
        authenticated: true,
        authUser: { id: authUser.id, email: authUser.email, name: authUser.name },
        hasCompany: false,
        company: null,
        membership: null,
        permissions: null,
      });
    }

    if (resolved.status !== 'active') {
      return res.status(403).json({
        error: 'A sua conta encontra-se suspensa ou removida.',
      });
    }

    const details = await withTenantTransaction(
      { companyId: resolved.company_id, membershipId: resolved.membership_id },
      async (client) => {
        const companyRes = await client.query(`SELECT * FROM companies WHERE id = $1`, [resolved.company_id]);
        const memberRes = await client.query(
          `SELECT id, company_id, auth_user_id, email, full_name, role, department_id, status, mfa_enabled, last_login_at, created_at, updated_at
           FROM company_memberships WHERE id = $1`,
          [resolved.membership_id]
        );
        const permissions = await resolveEffectivePermissions(
          client,
          resolved.company_id,
          resolved.membership_id,
          resolved.role as UserRole
        );
        const countRes = await client.query(
          `SELECT count(*)::int AS c FROM company_memberships WHERE company_id = $1 AND status = 'active'`,
          [resolved.company_id]
        );
        return {
          company: companyRes.rows[0] ?? null,
          membership: memberRes.rows[0] ?? null,
          permissions,
          activeUserCount: Number(countRes.rows[0]?.c ?? 1),
        };
      }
    );

    return res.json({
      authenticated: true,
      authUser: { id: authUser.id, email: authUser.email, name: authUser.name },
      hasCompany: Boolean(details.company),
      ...details,
    });
  } catch (err) {
    console.error('Erro em /api/me:', err);
    return res.status(500).json({ error: 'Erro ao obter dados da sessão.' });
  }
});

router.post('/onboarding/company', requireJwtAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = companyCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: parsed.error.issues[0]?.message ?? 'Dados da empresa inválidos.',
      issues: parsed.error.issues,
    });
  }
  const authUser = req.authUser!;
  const d = parsed.data;
  const adminName = d.admin_full_name || authUser.name || authUser.email.split('@')[0];

  try {
    const out = await withPlainTransaction(async (client) => {
      const result = await client.query(
        `SELECT * FROM ost_create_company_onboarding(
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20
        )`,
        [
          authUser.id,
          authUser.email,
          adminName,
          d.name,
          d.legal_name ?? null,
          d.nuit,
          d.nuel ?? null,
          d.sector_code,
          d.subsector_code ?? null,
          d.address ?? null,
          d.province ?? null,
          d.city ?? null,
          d.phone ?? null,
          d.email || null,
          d.tax_regime,
          d.tax_regime === 'ispc' ? d.ispc_activity_type ?? null : null,
          d.tax_regime === 'ispc' && d.ispc_start_date ? d.ispc_start_date : null,
          d.accounting_standard,
          req.ipPrefix ?? 'unknown',
          req.requestId ?? null,
        ]
      );
      return result.rows[0];
    });

    return res.status(201).json({
      company_id: out.out_company_id,
      membership_id: out.out_membership_id,
    });
  } catch (err: unknown) {
    const pgErr = err as { code?: string; message?: string };
    if (pgErr.code === '23505') {
      return res.status(409).json({ error: 'Já existe uma empresa registada com este NUIT.' });
    }
    return res.status(400).json({ error: pgErr.message ?? 'Não foi possível criar a empresa.' });
  }
});

router.post('/onboarding/accept-invite', requireJwtAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = acceptInviteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados de convite inválidos.' });
  }
  const authUser = req.authUser!;
  const tokenHash = sha256Hex(parsed.data.token);

  try {
    const out = await withPlainTransaction(async (client) => {
      const result = await client.query(
        `SELECT * FROM ost_accept_invitation($1,$2,$3,$4,$5,$6)`,
        [
          tokenHash,
          authUser.id,
          authUser.email,
          parsed.data.full_name,
          req.ipPrefix ?? 'unknown',
          req.requestId ?? null,
        ]
      );
      return result.rows[0];
    });
    return res.status(200).json(out);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Convite inválido ou expirado.';
    return res.status(400).json({ error: msg });
  }
});

// --- Empresa ---
router.get('/company', requireTenant, requirePermission('definicoes', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const company = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(`SELECT * FROM companies WHERE id = $1`, [t.companyId]);
    return r.rows[0] ?? null;
  });
  return res.json(company);
});

router.patch('/company', requireTenant, requirePermission('definicoes', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const parsed = companyUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;

  try {
    const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM companies WHERE id = $1 FOR UPDATE`, [t.companyId]);
      const before = beforeRes.rows[0];
      if (!before) return null;

      const fields: Array<[string, unknown]> = [];
      const mapping: Record<string, unknown> = {
        name: d.name,
        legal_name: d.legal_name,
        nuit: d.nuit,
        nuel: d.nuel,
        sector_code: d.sector_code,
        subsector_code: d.subsector_code,
        address: d.address,
        province: d.province,
        city: d.city,
        phone: d.phone,
        email: d.email === '' ? null : d.email,
        incorporation_date: d.incorporation_date === '' ? null : d.incorporation_date,
        tax_regime: d.tax_regime,
        ispc_activity_type: d.ispc_activity_type,
        ispc_start_date: d.ispc_start_date === '' ? null : d.ispc_start_date,
        accounting_standard: d.accounting_standard,
      };
      for (const [k, v] of Object.entries(mapping)) {
        if (v !== undefined) fields.push([k, v]);
      }
      if (fields.length === 0) return before;

      const setSql = fields.map(([k], idx) => `${k} = $${idx + 2}`).join(', ');
      const values = [t.companyId, ...fields.map(([, v]) => v)];
      const afterRes = await client.query(
        `UPDATE companies SET ${setSql} WHERE id = $1 RETURNING *`,
        values
      );
      const after = afterRes.rows[0];

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'company.update',
        entityType: 'companies',
        entityId: t.companyId,
        before,
        after,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return after;
    });

    return res.json(updated);
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      return res.status(409).json({ error: 'Já existe outra empresa registada com este NUIT.' });
    }
    return res.status(500).json({ error: 'Erro ao actualizar dados da empresa.' });
  }
});

router.post(
  '/company/logo',
  requireTenant,
  requirePermission('definicoes', 'can_edit'),
  uploadLogo.single('file'),
  async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'Seleccione um ficheiro de imagem (PNG, JPG ou WebP).' });
    }
    const allowed = ['image/png', 'image/jpeg', 'image/webp'];
    if (!allowed.includes(file.mimetype) || !hasValidImageMagic(file.buffer, file.mimetype)) {
      return res.status(400).json({ error: 'Formato de imagem inválido. Use PNG, JPG ou WebP válido.' });
    }

    const t = req.tenant!;
    const sha256 = sha256Hex(file.buffer);
    const saved = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const fRes = await client.query(
        `INSERT INTO company_files (company_id, storage_driver, storage_key, original_name, mime_type, size_bytes, sha256, category, blob_data, uploaded_by_membership_id)
         VALUES ($1, 'pg', $2, $3, $4, $5, $6, 'logo', $7, $8)
         RETURNING id, original_name, mime_type, size_bytes, sha256, created_at`,
        [
          t.companyId,
          `logo/${t.companyId}/${sha256.slice(0, 16)}`,
          file.originalname.slice(0, 120),
          file.mimetype,
          file.size,
          sha256,
          file.buffer,
          t.membershipId,
        ]
      );
      const fileRow = fRes.rows[0];
      await client.query(`UPDATE companies SET logo_file_id = $2 WHERE id = $1`, [t.companyId, fileRow.id]);
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'company.logo_upload',
        entityType: 'company_files',
        entityId: fileRow.id,
        after: fileRow,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return fileRow;
    });

    return res.status(201).json(saved);
  }
);

router.get('/files/:id', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador de ficheiro inválido.' });
  }
  const fileRow = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT original_name, mime_type, size_bytes, blob_data FROM company_files WHERE id = $1`,
      [id]
    );
    return r.rows[0] ?? null;
  });
  if (!fileRow || !fileRow.blob_data) {
    return res.status(404).json({ error: 'Ficheiro não encontrado ou sem acesso.' });
  }
  res.setHeader('Content-Type', fileRow.mime_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, max-age=300');
  return res.send(fileRow.blob_data);
});

// --- Estabelecimentos ---
router.get('/establishments', requireTenant, requirePermission('definicoes', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(`SELECT * FROM establishments ORDER BY is_headquarters DESC, name ASC`);
    return r.rows;
  });
  return res.json(rows);
});

router.post('/establishments', requireTenant, requirePermission('definicoes', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = establishmentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO establishments (company_id, code, name, address, province, is_headquarters, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [t.companyId, d.code, d.name, d.address ?? null, d.province ?? null, Boolean(d.is_headquarters), d.is_active ?? true]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'establishment.create',
        entityType: 'establishments',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um estabelecimento com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao criar estabelecimento.' });
  }
});

router.patch('/establishments/:id', requireTenant, requirePermission('definicoes', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  const parsed = establishmentSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM establishments WHERE id = $1`, [id]);
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      const nextHq = d.is_headquarters !== undefined ? Boolean(d.is_headquarters) : Boolean(before.is_headquarters);
      if (d.is_headquarters === true) {
        await client.query(`UPDATE establishments SET is_headquarters = false WHERE company_id = $1 AND id <> $2`, [t.companyId, id]);
      }
      const r = await client.query(
        `UPDATE establishments
         SET code = COALESCE($2, code),
             name = COALESCE($3, name),
             address = CASE WHEN $4::boolean THEN $5 ELSE address END,
             province = CASE WHEN $6::boolean THEN $7 ELSE province END,
             is_headquarters = $8,
             is_active = COALESCE($9, is_active)
         WHERE id = $1
         RETURNING *`,
        [
          id,
          d.code ?? null,
          d.name ?? null,
          d.address !== undefined,
          d.address ?? null,
          d.province !== undefined,
          d.province ?? null,
          nextHq,
          d.is_active ?? null,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'establishment.update',
        entityType: 'establishments',
        entityId: id,
        before,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Estabelecimento não encontrado.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um estabelecimento com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao actualizar estabelecimento.' });
  }
});

// --- Contas bancarias / carteiras moveis ---
router.get('/bank-accounts', requireTenant, requirePermission('definicoes', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT id, company_id, bank_name, account_type, currency, account_last4, is_default, is_active, created_at
       FROM company_bank_accounts
       ORDER BY is_default DESC, bank_name ASC`
    );
    return r.rows;
  });
  return res.json(rows);
});

router.post('/bank-accounts', requireTenant, requirePermission('definicoes', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = bankAccountSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const accountEnc = encryptSensitive(d.account_number);
    const nibEnc = d.nib ? encryptSensitive(d.nib) : null;
    const ibanEnc = d.iban ? encryptSensitive(d.iban) : null;
    const last4 = d.account_number.replace(/\s+/g, '').slice(-4);

    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      if (d.is_default) {
        await client.query(`UPDATE company_bank_accounts SET is_default = false WHERE company_id = $1`, [t.companyId]);
      }
      const r = await client.query(
        `INSERT INTO company_bank_accounts (company_id, bank_name, account_type, currency, account_number_enc, nib_enc, iban_enc, account_last4, is_default, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING id, company_id, bank_name, account_type, currency, account_last4, is_default, is_active, created_at`,
        [t.companyId, d.bank_name, d.account_type, d.currency.toUpperCase(), accountEnc, nibEnc, ibanEnc, last4, Boolean(d.is_default), d.is_active ?? true]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'bank_account.create',
        entityType: 'company_bank_accounts',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err) {
    console.error('Erro ao gravar conta bancária:', err);
    return res.status(500).json({ error: 'Não foi possível guardar a conta bancária. Tente novamente.' });
  }
});

router.patch('/bank-accounts/:id', requireTenant, requirePermission('definicoes', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  const parsed = bankAccountSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const accountEnc = d.account_number ? encryptSensitive(d.account_number) : null;
    const last4 = d.account_number ? d.account_number.replace(/\s+/g, '').slice(-4) : null;
    const nibEnc = d.nib !== undefined ? (d.nib ? encryptSensitive(d.nib) : null) : null;
    const ibanEnc = d.iban !== undefined ? (d.iban ? encryptSensitive(d.iban) : null) : null;

    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(
        `SELECT id, company_id, bank_name, account_type, currency, account_last4, is_default, is_active, created_at
         FROM company_bank_accounts WHERE id = $1`,
        [id]
      );
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      if (d.is_default === true) {
        await client.query(`UPDATE company_bank_accounts SET is_default = false WHERE company_id = $1 AND id <> $2`, [t.companyId, id]);
      }
      const r = await client.query(
        `UPDATE company_bank_accounts
         SET bank_name = COALESCE($2, bank_name),
             account_type = COALESCE($3, account_type),
             currency = COALESCE($4, currency),
             account_number_enc = COALESCE($5, account_number_enc),
             account_last4 = COALESCE($6, account_last4),
             nib_enc = CASE WHEN $7::boolean THEN $8 ELSE nib_enc END,
             iban_enc = CASE WHEN $9::boolean THEN $10 ELSE iban_enc END,
             is_default = COALESCE($11, is_default),
             is_active = COALESCE($12, is_active)
         WHERE id = $1
         RETURNING id, company_id, bank_name, account_type, currency, account_last4, is_default, is_active, created_at`,
        [
          id,
          d.bank_name ?? null,
          d.account_type ?? null,
          d.currency ? d.currency.toUpperCase() : null,
          accountEnc,
          last4,
          d.nib !== undefined,
          nibEnc,
          d.iban !== undefined,
          ibanEnc,
          d.is_default ?? null,
          d.is_active ?? null,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'bank_account.update',
        entityType: 'company_bank_accounts',
        entityId: id,
        before,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Conta bancária não encontrada.' });
    return res.json(out);
  } catch (err) {
    console.error('Erro ao actualizar conta bancária:', err);
    return res.status(500).json({ error: 'Erro ao actualizar conta bancária.' });
  }
});

// --- Departamentos, Cargos, Centros de Custo ---
router.get('/departments', requireTenant, requirePermission('definicoes', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (await client.query(`SELECT * FROM departments ORDER BY name ASC`)).rows;
  });
  return res.json(rows);
});

router.post('/departments', requireTenant, requirePermission('definicoes', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = departmentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO departments (company_id, code, name, parent_id, is_active) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [t.companyId, d.code, d.name, d.parent_id ?? null, d.is_active ?? true]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'department.create',
        entityType: 'departments',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um departamento com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao criar departamento.' });
  }
});

router.patch('/departments/:id', requireTenant, requirePermission('definicoes', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  const parsed = departmentSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM departments WHERE id = $1`, [id]);
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      const r = await client.query(
        `UPDATE departments
         SET code = COALESCE($2, code),
             name = COALESCE($3, name),
             parent_id = CASE WHEN $4 THEN $5 ELSE parent_id END,
             is_active = COALESCE($6, is_active)
         WHERE id = $1
         RETURNING *`,
        [id, d.code ?? null, d.name ?? null, d.parent_id !== undefined, d.parent_id ?? null, d.is_active ?? null]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'department.update',
        entityType: 'departments',
        entityId: id,
        before,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Departamento não encontrado.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um departamento com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao actualizar departamento.' });
  }
});

router.get('/job-titles', requireTenant, requirePermission('definicoes', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(`
        SELECT jt.*, d.name AS department_name
        FROM job_titles jt
        LEFT JOIN departments d ON d.id = jt.department_id
        ORDER BY jt.name ASC
      `)
    ).rows;
  });
  return res.json(rows);
});

router.post('/job-titles', requireTenant, requirePermission('definicoes', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = jobTitleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO job_titles (company_id, code, name, department_id, category_level, is_active) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [t.companyId, d.code, d.name, d.department_id ?? null, d.category_level ?? null, d.is_active ?? true]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'job_title.create',
        entityType: 'job_titles',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um cargo com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao criar cargo.' });
  }
});

router.patch('/job-titles/:id', requireTenant, requirePermission('definicoes', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  const parsed = jobTitleSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM job_titles WHERE id = $1`, [id]);
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      const r = await client.query(
        `UPDATE job_titles
         SET code = COALESCE($2, code),
             name = COALESCE($3, name),
             department_id = CASE WHEN $4 THEN $5 ELSE department_id END,
             category_level = CASE WHEN $6 THEN $7 ELSE category_level END,
             is_active = COALESCE($8, is_active)
         WHERE id = $1
         RETURNING *`,
        [
          id,
          d.code ?? null,
          d.name ?? null,
          d.department_id !== undefined,
          d.department_id ?? null,
          d.category_level !== undefined,
          d.category_level ?? null,
          d.is_active ?? null,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'job_title.update',
        entityType: 'job_titles',
        entityId: id,
        before,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Cargo não encontrado.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um cargo com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao actualizar cargo.' });
  }
});

router.get('/cost-centers', requireTenant, requirePermission('definicoes', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (await client.query(`SELECT * FROM cost_centers ORDER BY name ASC`)).rows;
  });
  return res.json(rows);
});

router.post('/cost-centers', requireTenant, requirePermission('definicoes', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = costCenterSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO cost_centers (company_id, code, name, is_active) VALUES ($1,$2,$3,$4) RETURNING *`,
        [t.companyId, d.code, d.name, d.is_active ?? true]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'cost_center.create',
        entityType: 'cost_centers',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um centro de custo com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao criar centro de custo.' });
  }
});

router.patch('/cost-centers/:id', requireTenant, requirePermission('definicoes', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  const parsed = costCenterSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM cost_centers WHERE id = $1`, [id]);
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      const r = await client.query(
        `UPDATE cost_centers
         SET code = COALESCE($2, code),
             name = COALESCE($3, name),
             is_active = COALESCE($4, is_active)
         WHERE id = $1
         RETURNING *`,
        [id, d.code ?? null, d.name ?? null, d.is_active ?? null]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'cost_center.update',
        entityType: 'cost_centers',
        entityId: id,
        before,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Centro de custo não encontrado.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um centro de custo com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao actualizar centro de custo.' });
  }
});

// --- Importacao Excel/CSV com pre-visualizacao de erros ---
router.post(
  '/import/preview',
  requireTenant,
  requirePermission('definicoes', 'can_create'),
  uploadSheet.single('file'),
  async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'Envie um ficheiro Excel (.xlsx) ou CSV.' });
    }
    try {
      const wb = new ExcelJS.Workbook();
      const lowerName = file.originalname.toLowerCase();
      if (lowerName.endsWith('.csv')) {
        const text = file.buffer.toString('utf8');
        const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
        const ws = wb.addWorksheet('Dados');
        for (const line of lines) {
          ws.addRow(line.split(/[,;]/).map((c) => c.trim().replace(/^"|"$/g, '')));
        }
      } else {
        await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
      }

      const sheet = wb.worksheets[0];
      if (!sheet) {
        return res.status(400).json({ error: 'O ficheiro não contém folhas de dados.' });
      }

      const validRows: Array<{ rowNumber: number; code: string; name: string; category_level?: string }> = [];
      const errors: Array<{ rowNumber: number; message: string }> = [];
      const seenCodes = new Set<string>();

      sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return; // cabecalho
        const code = String(row.getCell(1).value ?? '').trim();
        const name = String(row.getCell(2).value ?? '').trim();
        const categoryLevel = String(row.getCell(3).value ?? '').trim();
        if (!code && !name) return;

        if (!code || code.length > 20) {
          errors.push({ rowNumber, message: 'Coluna A (Código) obrigatória e máx. 20 caracteres.' });
          return;
        }
        if (!name || name.length < 2 || name.length > 120) {
          errors.push({ rowNumber, message: 'Coluna B (Nome) obrigatória (2 a 120 caracteres).' });
          return;
        }
        if (seenCodes.has(code.toUpperCase())) {
          errors.push({ rowNumber, message: `Código duplicado no ficheiro: ${code}` });
          return;
        }
        seenCodes.add(code.toUpperCase());
        validRows.push({
          rowNumber,
          code,
          name,
          ...(categoryLevel ? { category_level: categoryLevel.slice(0, 60) } : {}),
        });
      });

      return res.json({ validRows, errors, totalValid: validRows.length, totalErrors: errors.length });
    } catch {
      return res.status(400).json({ error: 'Não foi possível ler o ficheiro. Use um .xlsx ou .csv válido.' });
    }
  }
);

router.post('/import/commit', requireTenant, requirePermission('definicoes', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = importRowsSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados de importação inválidos.' });
  }
  const t = req.tenant!;
  const { target, rows } = parsed.data;
  const table = target === 'departments' ? 'departments' : target === 'job_titles' ? 'job_titles' : 'cost_centers';

  const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    let inserted = 0;
    for (const row of rows) {
      if (target === 'job_titles') {
        const r = await client.query(
          `INSERT INTO job_titles (company_id, code, name, category_level) VALUES ($1,$2,$3,$4)
           ON CONFLICT (company_id, code) DO NOTHING`,
          [t.companyId, row.code, row.name, row.category_level ?? null]
        );
        inserted += r.rowCount ?? 0;
      } else {
        const r = await client.query(
          `INSERT INTO ${table} (company_id, code, name) VALUES ($1,$2,$3)
           ON CONFLICT (company_id, code) DO NOTHING`,
          [t.companyId, row.code, row.name]
        );
        inserted += r.rowCount ?? 0;
      }
    }
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: `${target}.import`,
      entityType: table,
      after: { requested: rows.length, inserted },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { inserted, skipped: rows.length - inserted };
  });

  return res.json(result);
});

export default router;
