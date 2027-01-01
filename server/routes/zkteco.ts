import crypto from 'node:crypto';
import express, { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import {
  calculateWorkedAndNightHours,
  parseZktecoAttlog,
} from '../../shared/attendanceHelpers.ts';
import {
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { sha256Hex } from '../crypto.ts';
import { getPool, withTenantTransaction } from '../db.ts';
import type { PoolClient } from 'pg';

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function safeTokenEquals(expectedHashHex: string, providedToken: string): boolean {
  if (!providedToken) return false;
  const providedHash = Buffer.from(sha256Hex(providedToken), 'hex');
  const expectedHash = Buffer.from(expectedHashHex, 'hex');
  if (providedHash.length !== expectedHash.length) return false;
  return crypto.timingSafeEqual(providedHash, expectedHash);
}

function extractDeviceSerial(req: express.Request): string {
  const raw = req.query.SN ?? req.query.sn ?? req.headers['x-device-sn'] ?? '';
  return String(raw).trim().slice(0, 64);
}

function extractDeviceToken(req: express.Request): string {
  const queryToken = req.query.token;
  const headerToken = req.headers['x-device-token'];
  const raw = queryToken ?? headerToken ?? '';
  return String(raw).trim().slice(0, 200);
}

interface ResolvedDevice {
  id: string;
  company_id: string;
  is_active: boolean;
  device_token_hash: string;
  require_token: boolean;
}

async function resolveAndVerifyDevice(req: express.Request): Promise<{
  ok: true;
  device: ResolvedDevice;
} | {
  ok: false;
  status: number;
  message: string;
}> {
  const serial = extractDeviceSerial(req);
  if (!serial || !/^[A-Za-z0-9._-]{3,64}$/.test(serial)) {
    return { ok: false, status: 400, message: 'ERROR: Missing or invalid SN' };
  }

  const client = await getPool().connect();
  let device: ResolvedDevice | undefined;
  try {
    const r = await client.query<ResolvedDevice>(
      `SELECT id, company_id, is_active, device_token_hash, require_token
       FROM ost_resolve_biometric_device($1)`,
      [serial]
    );
    device = r.rows[0];
  } finally {
    client.release();
  }

  if (!device || !device.is_active) {
    return { ok: false, status: 403, message: 'ERROR: Device not registered or inactive' };
  }

  if (device.require_token) {
    const token = extractDeviceToken(req);
    if (!safeTokenEquals(device.device_token_hash, token)) {
      return { ok: false, status: 401, message: 'ERROR: Invalid device token' };
    }
  }

  return { ok: true, device };
}

/**
 * Reconcilia as picagens de um colaborador num determinado dia para attendance_records.
 * Mantém a primeira entrada e a última saída do dia e calcula horas trabalhadas/nocturnas.
 */
async function aggregatePunchIntoAttendance(
  client: PoolClient,
  companyId: string,
  employeeId: string,
  workDate: string
): Promise<{ ok: boolean; note: string }> {
  const closedRes = await client.query(
    `SELECT 1 FROM attendance_closures WHERE period_month = $1 LIMIT 1`,
    [workDate.slice(0, 7)]
  );
  if (closedRes.rowCount && closedRes.rowCount > 0) {
    return { ok: false, note: `Período ${workDate.slice(0, 7)} fechado (picagem preservada).` };
  }

  const dayPunches = await client.query<{ punch_hhmm: string }>(
    `SELECT punch_hhmm
     FROM biometric_punches_raw
     WHERE employee_id = $1 AND work_date = $2::date
     ORDER BY punch_time_local ASC`,
    [employeeId, workDate]
  );

  if (dayPunches.rowCount === 0) {
    return { ok: false, note: 'Sem picagens para agregar.' };
  }

  const firstTime = dayPunches.rows[0].punch_hhmm;
  const lastTime = dayPunches.rows.length > 1
    ? dayPunches.rows[dayPunches.rows.length - 1].punch_hhmm
    : null;

  const hoursCalc = lastTime ? calculateWorkedAndNightHours(firstTime, lastTime) : null;
  const workedHours = hoursCalc?.workedHours ?? 0;
  const nightHours = hoursCalc?.nightHours ?? 0;

  await client.query(
    `INSERT INTO attendance_records (
       company_id, employee_id, work_date, check_in, check_out, status,
       late_minutes, worked_hours, night_hours, source, notes
     ) VALUES ($1,$2,$3::date,$4,$5,'presente',0,$6,$7,'zkteco_push','Sincronizado via relógio ZKTeco ADMS')
     ON CONFLICT (company_id, employee_id, work_date) DO UPDATE SET
       check_in = CASE
         WHEN attendance_records.source IN ('zkteco_push', 'zkteco_file') OR attendance_records.check_in IS NULL
         THEN COALESCE(EXCLUDED.check_in, attendance_records.check_in)
         ELSE attendance_records.check_in
       END,
       check_out = CASE
         WHEN attendance_records.source IN ('zkteco_push', 'zkteco_file') OR attendance_records.check_out IS NULL
         THEN COALESCE(EXCLUDED.check_out, attendance_records.check_out)
         ELSE attendance_records.check_out
       END,
       worked_hours = CASE
         WHEN attendance_records.source IN ('zkteco_push', 'zkteco_file') AND EXCLUDED.worked_hours > 0
         THEN EXCLUDED.worked_hours
         ELSE attendance_records.worked_hours
       END,
       night_hours = CASE
         WHEN attendance_records.source IN ('zkteco_push', 'zkteco_file') AND EXCLUDED.worked_hours > 0
         THEN EXCLUDED.night_hours
         ELSE attendance_records.night_hours
       END,
       updated_at = now()
     WHERE attendance_records.source <> 'manual'`,
    [companyId, employeeId, workDate, firstTime, lastTime, workedHours, nightHours]
  );

  return { ok: true, note: 'Sincronizado com assiduidade.' };
}

async function processRawPunchBatch(
  client: PoolClient,
  companyId: string,
  punchIds: string[]
): Promise<{ processed: number; pending: number }> {
  if (punchIds.length === 0) return { processed: 0, pending: 0 };

  const punchesRes = await client.query<{
    id: string;
    device_pin: string;
    employee_id: string | null;
    work_date: string;
  }>(
    `SELECT id, device_pin, employee_id, work_date::text AS work_date
     FROM biometric_punches_raw
     WHERE id = ANY($1::uuid[])`,
    [punchIds]
  );

  const empRes = await client.query<{
    id: string;
    employee_code: string;
    biometric_pin: string | null;
  }>(
    `SELECT id, employee_code, biometric_pin
     FROM employees
     WHERE status = 'active'`
  );

  const byPin = new Map<string, string>();
  const byCode = new Map<string, string>();
  for (const e of empRes.rows) {
    if (e.biometric_pin) byPin.set(e.biometric_pin.trim(), e.id);
    if (e.employee_code) byCode.set(e.employee_code.trim().toLowerCase(), e.id);
  }

  let processed = 0;
  let pending = 0;
  const touchedPairs = new Set<string>();

  for (const p of punchesRes.rows) {
    const resolvedEmpId =
      p.employee_id ??
      byPin.get(p.device_pin.trim()) ??
      byCode.get(p.device_pin.trim().toLowerCase()) ??
      null;

    if (!resolvedEmpId) {
      await client.query(
        `UPDATE biometric_punches_raw
         SET processed = false, process_note = $2
         WHERE id = $1`,
        [p.id, `PIN "${p.device_pin}" sem colaborador associado.`]
      );
      pending += 1;
      continue;
    }

    await client.query(
      `UPDATE biometric_punches_raw SET employee_id = $2 WHERE id = $1`,
      [p.id, resolvedEmpId]
    );
    touchedPairs.add(`${resolvedEmpId}|${p.work_date}|${p.id}`);
  }

  const dayOutcome = new Map<string, { ok: boolean; note: string }>();
  for (const key of touchedPairs) {
    const [employeeId, workDate, punchId] = key.split('|');
    const pairKey = `${employeeId}|${workDate}`;
    let outcome = dayOutcome.get(pairKey);
    if (!outcome) {
      try {
        outcome = await aggregatePunchIntoAttendance(client, companyId, employeeId, workDate);
      } catch (err) {
        outcome = {
          ok: false,
          note: err instanceof Error ? err.message.slice(0, 200) : 'Erro ao agregar picagem.',
        };
      }
      dayOutcome.set(pairKey, outcome);
    }

    await client.query(
      `UPDATE biometric_punches_raw
       SET processed = $2, process_note = $3
       WHERE id = $1`,
      [punchId, outcome.ok, outcome.note]
    );
    if (outcome.ok) processed += 1;
    else pending += 1;
  }

  return { processed, pending };
}

// ---------------------------------------------------------------------------
// 1. Router de protocolo de dispositivo ZKTeco ADMS / iClock (mounted at /iclock)
// ---------------------------------------------------------------------------
export const zktecoIclockRouter = Router();

const deviceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'ERROR: Rate limit exceeded',
});

zktecoIclockRouter.use(deviceLimiter);
zktecoIclockRouter.use(
  express.text({
    type: ['text/plain', 'application/octet-stream', '*/*'],
    limit: '2mb',
  })
);

function handleRegistry(req: express.Request, res: express.Response) {
  void (async () => {
    const auth = await resolveAndVerifyDevice(req);
    if (!auth.ok) {
      return res.status(auth.status).type('text/plain').send(auth.message);
    }
    const { device } = auth;
    await withTenantTransaction({ companyId: device.company_id }, async (client) => {
      await client.query(
        `UPDATE biometric_devices SET last_seen_at = now(), last_ip = $2 WHERE id = $1`,
        [device.id, String(req.ip ?? '').slice(0, 64)]
      );
    });
    return res
      .status(200)
      .type('text/plain')
      .send(`RegistryCode=${device.id.slice(0, 8)}\nServerVersion=3.4.1\nPushProtVer=2.4.1\n`);
  })().catch(() => res.status(500).type('text/plain').send('ERROR: Internal error'));
}

zktecoIclockRouter.get('/registry', handleRegistry);
zktecoIclockRouter.post('/registry', handleRegistry);

zktecoIclockRouter.get('/cdata', async (req, res) => {
  try {
    const auth = await resolveAndVerifyDevice(req);
    if (!auth.ok) {
      return res.status(auth.status).type('text/plain').send(auth.message);
    }
    const { device } = auth;
    await withTenantTransaction({ companyId: device.company_id }, async (client) => {
      await client.query(
        `UPDATE biometric_devices SET last_seen_at = now(), last_ip = $2 WHERE id = $1`,
        [device.id, String(req.ip ?? '').slice(0, 64)]
      );
    });
    const serial = extractDeviceSerial(req);
    return res
      .status(200)
      .type('text/plain')
      .send(
        [
          `GET OPTION FROM: ${serial}`,
          'Stamp=0',
          'OpStamp=0',
          'ErrorDelay=60',
          'Delay=30',
          'TransTimes=00:00;14:05',
          'TransInterval=1',
          'TransFlag=TransData AttLog',
          'TimeZone=2',
          'Realtime=1',
          'Encrypt=0',
          '',
        ].join('\n')
      );
  } catch {
    return res.status(500).type('text/plain').send('ERROR: Internal error');
  }
});

zktecoIclockRouter.post('/cdata', async (req, res) => {
  try {
    const auth = await resolveAndVerifyDevice(req);
    if (!auth.ok) {
      return res.status(auth.status).type('text/plain').send(auth.message);
    }
    const { device } = auth;
    const table = String(req.query.table ?? 'ATTLOG').trim().toUpperCase();
    const rawBody = typeof req.body === 'string' ? req.body : '';

    await withTenantTransaction({ companyId: device.company_id }, async (client) => {
      await client.query(
        `UPDATE biometric_devices SET last_seen_at = now(), last_ip = $2 WHERE id = $1`,
        [device.id, String(req.ip ?? '').slice(0, 64)]
      );

      if (table !== 'ATTLOG') {
        return;
      }

      const punches = parseZktecoAttlog(rawBody);
      if (punches.length === 0) return;

      const insertedIds: string[] = [];
      for (const punch of punches) {
        const ins = await client.query<{ id: string }>(
          `INSERT INTO biometric_punches_raw (
             company_id, device_id, device_pin, punch_time_local,
             work_date, punch_hhmm, punch_status, verify_mode, raw_line
           ) VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9)
           ON CONFLICT (company_id, device_id, device_pin, punch_time_local) DO NOTHING
           RETURNING id`,
          [
            device.company_id,
            device.id,
            punch.devicePin,
            punch.punchTimeLocal,
            punch.workDate,
            punch.timeHhMm,
            punch.punchStatus,
            punch.verifyMode,
            punch.rawLine,
          ]
        );
        if (ins.rows[0]?.id) {
          insertedIds.push(ins.rows[0].id);
        }
      }

      if (insertedIds.length > 0) {
        await processRawPunchBatch(client, device.company_id, insertedIds);
      }
    });

    return res.status(200).type('text/plain').send('OK\n');
  } catch {
    return res.status(500).type('text/plain').send('ERROR: Internal error');
  }
});

zktecoIclockRouter.get('/getrequest', async (req, res) => {
  try {
    const auth = await resolveAndVerifyDevice(req);
    if (!auth.ok) {
      return res.status(auth.status).type('text/plain').send(auth.message);
    }
    await withTenantTransaction({ companyId: auth.device.company_id }, async (client) => {
      await client.query(
        `UPDATE biometric_devices SET last_seen_at = now(), last_ip = $2 WHERE id = $1`,
        [auth.device.id, String(req.ip ?? '').slice(0, 64)]
      );
    });
    return res.status(200).type('text/plain').send('OK\n');
  } catch {
    return res.status(500).type('text/plain').send('ERROR: Internal error');
  }
});

zktecoIclockRouter.post('/devicecmd', async (req, res) => {
  try {
    const auth = await resolveAndVerifyDevice(req);
    if (!auth.ok) {
      return res.status(auth.status).type('text/plain').send(auth.message);
    }
    return res.status(200).type('text/plain').send('OK\n');
  } catch {
    return res.status(500).type('text/plain').send('ERROR: Internal error');
  }
});

// ---------------------------------------------------------------------------
// 2. Router administrativo autenticado por empresa (mounted at /api)
// ---------------------------------------------------------------------------
export const zktecoAdminRouter = Router();

const createDeviceSchema = z.object({
  serial_number: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9._-]{3,64}$/, 'Número de série inválido (3 a 64 caracteres alfanuméricos).'),
  name: z.string().trim().min(2, 'Nome do terminal obrigatório.').max(120),
  location: z.string().trim().max(160).optional().nullable(),
  require_token: z.boolean().default(true),
});

const updateDeviceSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  location: z.string().trim().max(160).optional().nullable(),
  is_active: z.boolean().optional(),
  require_token: z.boolean().optional(),
  rotate_token: z.boolean().optional(),
});

const mapPinSchema = z.object({
  employee_id: z.string().uuid(),
  biometric_pin: z.string().trim().regex(/^[A-Za-z0-9._-]{1,32}$/, 'PIN inválido.').nullable(),
});

zktecoAdminRouter.get('/zkteco/devices', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [devicesRes, pendingCountRes] = await Promise.all([
      client.query(
        `SELECT id, serial_number, name, location, require_token, is_active, last_seen_at, last_ip, created_at
         FROM biometric_devices
         ORDER BY created_at DESC`
      ),
      client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM biometric_punches_raw WHERE processed = false`
      ),
    ]);
    return {
      devices: devicesRes.rows,
      pendingPunchesCount: Number(pendingCountRes.rows[0]?.cnt ?? 0),
    };
  });
  return res.json(data);
});

zktecoAdminRouter.post('/zkteco/devices', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createDeviceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  const plainToken = crypto.randomBytes(24).toString('base64url');
  const tokenHash = sha256Hex(plainToken);

  try {
    const device = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO biometric_devices (
           company_id, serial_number, name, location, device_token_hash, require_token, created_by_membership_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, serial_number, name, location, require_token, is_active, last_seen_at, created_at`,
        [t.companyId, d.serial_number, d.name, d.location ?? null, tokenHash, d.require_token, t.membershipId]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'zkteco.device_create',
        entityType: 'biometric_devices',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json({
      device,
      oneTimeToken: plainToken,
      iclockEndpoint: '/iclock/cdata',
    });
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe um terminal registado com este número de série.' });
    }
    return res.status(500).json({ error: 'Erro ao registar terminal biométrico.' });
  }
});

zktecoAdminRouter.patch('/zkteco/devices/:id', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'ID inválido.' });
  const parsed = updateDeviceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const newPlainToken = d.rotate_token ? crypto.randomBytes(24).toString('base64url') : null;
  const newTokenHash = newPlainToken ? sha256Hex(newPlainToken) : null;

  const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const prevRes = await client.query(
      `SELECT id, serial_number, name, location, require_token, is_active FROM biometric_devices WHERE id = $1`,
      [id]
    );
    if (!prevRes.rowCount) return null;

    const r = await client.query(
      `UPDATE biometric_devices SET
         name = COALESCE($2, name),
         location = CASE WHEN $3::boolean THEN $4 ELSE location END,
         is_active = COALESCE($5, is_active),
         require_token = COALESCE($6, require_token),
         device_token_hash = COALESCE($7, device_token_hash)
       WHERE id = $1
       RETURNING id, serial_number, name, location, require_token, is_active, last_seen_at, last_ip`,
      [
        id,
        d.name ?? null,
        d.location !== undefined,
        d.location ?? null,
        d.is_active ?? null,
        d.require_token ?? null,
        newTokenHash,
      ]
    );

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: newPlainToken ? 'zkteco.device_token_rotated' : 'zkteco.device_update',
      entityType: 'biometric_devices',
      entityId: id,
      before: prevRes.rows[0],
      after: r.rows[0],
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return r.rows[0];
  });

  if (!updated) return res.status(404).json({ error: 'Terminal não encontrado.' });
  return res.json({
    device: updated,
    ...(newPlainToken ? { oneTimeToken: newPlainToken } : {}),
  });
});

zktecoAdminRouter.get('/zkteco/punches', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT p.id, p.device_pin, p.punch_time_local, p.work_date::text AS work_date,
              p.punch_hhmm, p.punch_status, p.verify_mode, p.processed, p.process_note,
              d.name AS device_name, d.serial_number,
              e.full_name AS employee_name, e.employee_code
       FROM biometric_punches_raw p
       JOIN biometric_devices d ON d.id = p.device_id
       LEFT JOIN employees e ON e.id = p.employee_id
       ORDER BY p.punch_time_local DESC
       LIMIT 100`
    );
    return r.rows;
  });
  return res.json({ punches: rows });
});

zktecoAdminRouter.post('/zkteco/map-pin', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const parsed = mapPinSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const { employee_id, biometric_pin } = parsed.data;

  try {
    const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `UPDATE employees SET biometric_pin = $2 WHERE id = $1 RETURNING id, employee_code, full_name, biometric_pin`,
        [employee_id, biometric_pin]
      );
      if (!r.rowCount) return null;
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'zkteco.employee_pin_mapped',
        entityType: 'employees',
        entityId: employee_id,
        after: { biometric_pin },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!updated) return res.status(404).json({ error: 'Colaborador não encontrado.' });
    return res.json(updated);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Este PIN biométrico já está associado a outro colaborador.' });
    }
    return res.status(500).json({ error: 'Erro ao associar PIN biométrico.' });
  }
});

zktecoAdminRouter.post('/zkteco/reprocess', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const pendingRes = await client.query<{ id: string }>(
      `SELECT id FROM biometric_punches_raw WHERE processed = false ORDER BY punch_time_local ASC LIMIT 500`
    );
    const ids = pendingRes.rows.map((r) => r.id);
    if (ids.length === 0) return { processed: 0, pending: 0 };
    const out = await processRawPunchBatch(client, t.companyId, ids);
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'zkteco.reprocess_punches',
      entityType: 'biometric_punches_raw',
      entityId: null,
      after: out,
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return out;
  });
  return res.json(result);
});
