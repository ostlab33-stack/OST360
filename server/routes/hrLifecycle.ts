import crypto from 'node:crypto';
import { Router, type Response, type NextFunction } from 'express';
import {
  convertCandidateSchema,
  createDataUpdateRequestSchema,
  createDisciplinaryCaseSchema,
  createGoalSchema,
  createHrTaskSchema,
  createJobApplicationSchema,
  createJobOpeningSchema,
  createReviewSchema,
  createTerminationSchema,
  createTrainingSchema,
  updateApplicationStageSchema,
  updateDisciplinaryCaseSchema,
} from '../../shared/hrLifecycleSchemas.ts';
import {
  calculateTerminationSettlement,
  evaluateDisciplinaryRules,
} from '../../shared/mozambiqueLifecycleEngine.ts';
import {
  evaluateSegregationOfDuties,
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { encryptSensitive } from '../crypto.ts';
import { withTenantTransaction } from '../db.ts';

const router = Router();

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/**
 * M6 (Disciplina e Cessacao) possui acesso restrito apenas a Admin e RH.
 */
function requireAdminOrRh(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const role = req.tenant?.role;
  if (role !== 'admin' && role !== 'rh') {
    return res.status(403).json({
      error: 'Acesso restrito: apenas Admin e RH podem consultar ou gerir processos disciplinares e cessações.',
    });
  }
  return next();
}

// =========================================================================
// M6. DISCIPLINA (acesso restrito + limites Lei 13/2023 + decisao humana)
// =========================================================================

router.get('/hr/discipline', requireTenant, requireAdminOrRh, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT d.*, e.full_name AS employee_name, e.employee_code
       FROM disciplinary_cases d
       JOIN employees e ON e.id = d.employee_id
       ORDER BY d.created_at DESC`
    );
    return r.rows;
  });
  res.json(rows);
});

router.post('/hr/discipline', requireTenant, requireAdminOrRh, async (req: AuthenticatedRequest, res) => {
  const parsed = createDisciplinaryCaseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const empCheck = await client.query(`SELECT id, full_name FROM employees WHERE id = $1`, [parsed.data.employeeId]);
      if (!empCheck.rowCount) throw Object.assign(new Error('Colaborador não encontrado.'), { status: 404 });

      const todayIso = new Date().toISOString().slice(0, 10);
      const check = evaluateDisciplinaryRules({
        infractionDate: parsed.data.infractionDate,
        referenceDate: todayIso,
        sanctionType: 'nenhuma',
      });

      const caseNumber = `DISC-${todayIso.slice(0, 4)}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
      const r = await client.query(
        `INSERT INTO disciplinary_cases (
           company_id, employee_id, case_number, infraction_date, summary,
           charge_sheet_text, response_deadline, status, warnings_json, created_by_membership_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
         RETURNING *`,
        [
          t.companyId,
          parsed.data.employeeId,
          caseNumber,
          parsed.data.infractionDate,
          parsed.data.summary,
          parsed.data.chargeSheetText ?? null,
          parsed.data.responseDeadline ?? null,
          parsed.data.chargeSheetText ? 'nota_culpa' : 'aberto',
          JSON.stringify(check.warnings),
          t.membershipId,
        ]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'disciplinary_case.create',
        entityType: 'disciplinary_case',
        entityId: r.rows[0].id,
        after: { case_number: caseNumber, employee_id: parsed.data.employeeId, warnings: check.warnings },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return r.rows[0];
    });
    res.status(201).json(created);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

router.patch('/hr/discipline/:id', requireTenant, requireAdminOrRh, async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = updateDisciplinaryCaseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  try {
    const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const curRes = await client.query(`SELECT * FROM disciplinary_cases WHERE id = $1`, [id]);
      if (!curRes.rowCount) throw Object.assign(new Error('Processo não encontrado.'), { status: 404 });
      const cur = curRes.rows[0];
      if (cur.status === 'decidido') {
        throw Object.assign(new Error('Este processo disciplinar já foi decidido e é imutável.'), { status: 409 });
      }

      const nextStatus = parsed.data.status ?? cur.status;
      const nextSanction = parsed.data.sanctionType ?? cur.sanction_type;
      const nextSusp = parsed.data.suspensionDays ?? Number(cur.suspension_days);
      const nextFine = parsed.data.fineDays ?? Number(cur.fine_days);
      const year = String(cur.infraction_date).slice(0, 4);

      const prevSuspRes = await client.query(
        `SELECT COALESCE(SUM(suspension_days), 0)::int AS total
         FROM disciplinary_cases
         WHERE employee_id = $1 AND id <> $2 AND status = 'decidido'
           AND EXTRACT(YEAR FROM infraction_date)::text = $3`,
        [cur.employee_id, id, year]
      );
      const check = evaluateDisciplinaryRules({
        infractionDate: String(cur.infraction_date).slice(0, 10),
        referenceDate: new Date().toISOString().slice(0, 10),
        sanctionType: nextSanction,
        suspensionDays: nextSusp,
        existingSuspensionDaysThisYear: Number(prevSuspRes.rows[0]?.total ?? 0),
        fineDays: nextFine,
      });

      if (check.blockedReasons.length > 0) {
        throw Object.assign(new Error(check.blockedReasons.join(' ')), { status: 400 });
      }

      let singleUserOverride = false;
      if (nextStatus === 'decidido') {
        const decisionText = parsed.data.decisionText ?? cur.decision_text;
        if (!decisionText || String(decisionText).trim().length < 5) {
          throw Object.assign(
            new Error('A decisão disciplinar exige fundamentação escrita explícita de um responsável humano.'),
            { status: 400 }
          );
        }
        const sod = await evaluateSegregationOfDuties(client, t.companyId, cur.created_by_membership_id, t.membershipId);
        if (!sod.allowed) {
          throw Object.assign(new Error(sod.reason ?? 'Quem instruiu o processo não pode decidi-lo.'), { status: 403 });
        }
        singleUserOverride = sod.singleUserOverride;
      }

      const r = await client.query(
        `UPDATE disciplinary_cases
         SET status = $2,
             charge_sheet_text = COALESCE($3, charge_sheet_text),
             employee_response = COALESCE($4, employee_response),
             union_opinion = COALESCE($5, union_opinion),
             decision_text = COALESCE($6, decision_text),
             sanction_type = $7,
             suspension_days = $8,
             fine_days = $9,
             warnings_json = $10::jsonb,
             decided_by_membership_id = CASE WHEN $2 = 'decidido' THEN $11 ELSE decided_by_membership_id END,
             decided_at = CASE WHEN $2 = 'decidido' THEN now() ELSE decided_at END
         WHERE id = $1
         RETURNING *`,
        [
          id,
          nextStatus,
          parsed.data.chargeSheetText ?? null,
          parsed.data.employeeResponse ?? null,
          parsed.data.unionOpinion ?? null,
          parsed.data.decisionText ?? null,
          nextSanction,
          nextSusp,
          nextFine,
          JSON.stringify(check.warnings),
          t.membershipId,
        ]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: nextStatus === 'decidido' ? 'disciplinary_case.decide' : 'disciplinary_case.update',
        entityType: 'disciplinary_case',
        entityId: id,
        before: { status: cur.status, sanction_type: cur.sanction_type },
        after: { status: nextStatus, sanction_type: nextSanction, suspension_days: nextSusp, fine_days: nextFine },
        reason: singleUserOverride ? 'Excepção auditada: único utilizador activo.' : null,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return r.rows[0];
    });
    res.json(updated);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

// =========================================================================
// M6. CESSACAO (calculo assistido + confirmacao humana + bloqueio de acesso)
// =========================================================================

router.get('/hr/terminations', requireTenant, requireAdminOrRh, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT tm.*, e.full_name AS employee_name, e.employee_code
       FROM terminations tm
       JOIN employees e ON e.id = tm.employee_id
       ORDER BY tm.created_at DESC`
    );
    return r.rows;
  });
  res.json(rows);
});

router.post('/hr/terminations', requireTenant, requireAdminOrRh, async (req: AuthenticatedRequest, res) => {
  const parsed = createTerminationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const empRes = await client.query(
        `SELECT e.id, e.full_name, e.hire_date::text AS hire_date, e.base_salary,
                COALESCE((SELECT c.contract_type FROM employment_contracts c WHERE c.employee_id = e.id ORDER BY c.start_date DESC LIMIT 1), 'sem_termo') AS contract_type
         FROM employees e WHERE e.id = $1`,
        [parsed.data.employeeId]
      );
      if (!empRes.rowCount) throw Object.assign(new Error('Colaborador não encontrado.'), { status: 404 });
      const emp = empRes.rows[0];

      const calc = calculateTerminationSettlement({
        hireDate: emp.hire_date,
        terminationDate: parsed.data.terminationDate,
        contractType: emp.contract_type,
        baseSalary: Number(emp.base_salary),
        sectorMinWage: parsed.data.sectorMinWage,
        reason: parsed.data.reason,
        noticeGivenDays: parsed.data.noticeGivenDays,
        unusedLeaveDays: parsed.data.unusedLeaveDays,
      });

      const r = await client.query(
        `INSERT INTO terminations (
           company_id, employee_id, reason, termination_date,
           notice_required_days, notice_given_days, unused_leave_days,
           unused_leave_amount, severance_amount, total_final_settlement,
           asset_return_notes, status, notes, explanation_json, created_by_membership_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'rascunho',$12,$13::jsonb,$14)
         RETURNING *`,
        [
          t.companyId,
          emp.id,
          parsed.data.reason,
          parsed.data.terminationDate,
          calc.requiredNoticeDays,
          parsed.data.noticeGivenDays,
          parsed.data.unusedLeaveDays,
          calc.unusedLeaveAmount,
          calc.severanceAmount,
          calc.totalFinalSettlement,
          parsed.data.assetReturnNotes ?? null,
          parsed.data.notes ?? null,
          JSON.stringify(calc.explanation),
          t.membershipId,
        ]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'termination.create_draft',
        entityType: 'termination',
        entityId: r.rows[0].id,
        after: { employee_id: emp.id, reason: parsed.data.reason, total: calc.totalFinalSettlement },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return r.rows[0];
    });
    res.status(201).json(created);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

router.post('/hr/terminations/:id/confirm', requireTenant, requireAdminOrRh, async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  try {
    const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const curRes = await client.query(`SELECT * FROM terminations WHERE id = $1`, [id]);
      if (!curRes.rowCount) throw Object.assign(new Error('Registo de cessação não encontrado.'), { status: 404 });
      const cur = curRes.rows[0];
      if (cur.status === 'concluida') {
        throw Object.assign(new Error('Esta cessação já foi concluída.'), { status: 409 });
      }

      const sod = await evaluateSegregationOfDuties(client, t.companyId, cur.created_by_membership_id, t.membershipId);
      if (!sod.allowed) {
        throw Object.assign(new Error(sod.reason ?? 'Quem preparou a cessação não pode confirmá-la.'), { status: 403 });
      }

      // Marca colaborador como cessado e bloqueia acesso se tiver utilizador ligado
      const empRes = await client.query(
        `UPDATE employees SET status = 'terminated' WHERE id = $1 RETURNING membership_id`,
        [cur.employee_id]
      );
      const linkedMembershipId = empRes.rows[0]?.membership_id as string | null;
      let accessRevoked = false;
      if (linkedMembershipId) {
        await client.query(`UPDATE company_memberships SET status = 'suspended' WHERE id = $1`, [linkedMembershipId]);
        await client.query(`UPDATE user_sessions SET revoked_at = now() WHERE membership_id = $1 AND revoked_at IS NULL`, [linkedMembershipId]);
        accessRevoked = true;
      }

      const r = await client.query(
        `UPDATE terminations
         SET status = 'concluida', access_revoked = $2, confirmed_by_membership_id = $3, confirmed_at = now()
         WHERE id = $1 RETURNING *`,
        [id, accessRevoked, t.membershipId]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'termination.confirm',
        entityType: 'termination',
        entityId: id,
        before: { status: 'rascunho' },
        after: { status: 'concluida', access_revoked: accessRevoked, total: cur.total_final_settlement },
        reason: sod.singleUserOverride ? 'Excepção auditada: único utilizador activo.' : null,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return r.rows[0];
    });
    res.json(result);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

// =========================================================================
// M7. RECRUTAMENTO (vagas, candidaturas com consentimento, conversao)
// =========================================================================

router.get('/hr/recruitment', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [openings, applications] = await Promise.all([
      client.query(
        `SELECT o.*, d.name AS department_name,
                (SELECT count(*)::int FROM job_applications a WHERE a.opening_id = o.id) AS applications_count
         FROM job_openings o
         LEFT JOIN departments d ON d.id = o.department_id
         ORDER BY o.created_at DESC`
      ),
      client.query(
        `SELECT a.*, o.title AS opening_title
         FROM job_applications a
         JOIN job_openings o ON o.id = a.opening_id
         ORDER BY a.created_at DESC`
      ),
    ]);
    return {
      openings: openings.rows,
      applications: applications.rows,
      publicPortalStatus: 'Não integrado (submissão externa anónima desactivada para preservar isolamento estrito RLS)',
    };
  });
  res.json(data);
});

router.post('/hr/recruitment/openings', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createJobOpeningSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const slug = `vaga-${crypto.randomBytes(4).toString('hex')}`;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `INSERT INTO job_openings (company_id, public_slug, title, department_id, location, description, is_public, closes_at, created_by_membership_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        t.companyId,
        slug,
        parsed.data.title,
        parsed.data.departmentId ?? null,
        parsed.data.location,
        parsed.data.description,
        parsed.data.isPublic,
        parsed.data.closesAt ?? null,
        t.membershipId,
      ]
    );
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'job_opening.create',
      entityType: 'job_opening',
      entityId: r.rows[0].id,
      after: { title: parsed.data.title, public_slug: slug },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return r.rows[0];
  });
  res.status(201).json(created);
});

router.post('/hr/recruitment/openings/:id/applications', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const openingId = String(req.params.id);
  if (!isUuid(openingId)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = createJobApplicationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const check = await client.query(`SELECT id, status FROM job_openings WHERE id = $1`, [openingId]);
      if (!check.rowCount) throw Object.assign(new Error('Vaga não encontrada.'), { status: 404 });
      if (check.rows[0].status !== 'open') throw Object.assign(new Error('Esta vaga está fechada.'), { status: 409 });

      const r = await client.query(
        `INSERT INTO job_applications (company_id, opening_id, candidate_name, candidate_email, candidate_phone, cover_note, consent_accepted)
         VALUES ($1,$2,$3,$4,$5,$6,true)
         RETURNING *`,
        [
          t.companyId,
          openingId,
          parsed.data.candidateName,
          parsed.data.candidateEmail,
          parsed.data.candidatePhone ?? null,
          parsed.data.coverNote ?? null,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'job_application.create',
        entityType: 'job_application',
        entityId: r.rows[0].id,
        after: { opening_id: openingId, candidate_email: parsed.data.candidateEmail, consent_accepted: true },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    res.status(201).json(created);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

router.patch('/hr/recruitment/applications/:id', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = updateApplicationStageSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `UPDATE job_applications
       SET stage = $2, interview_date = COALESCE($3, interview_date), interview_notes = COALESCE($4, interview_notes)
       WHERE id = $1 RETURNING *`,
      [id, parsed.data.stage, parsed.data.interviewDate ?? null, parsed.data.interviewNotes ?? null]
    );
    if (!r.rowCount) return null;
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'job_application.stage_change',
      entityType: 'job_application',
      entityId: id,
      after: { stage: parsed.data.stage },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return r.rows[0];
  });
  if (!updated) return res.status(404).json({ error: 'Candidatura não encontrada.' });
  res.json(updated);
});

router.post('/hr/recruitment/applications/:id/convert', requireTenant, requirePermission('pessoas', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = convertCandidateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  try {
    const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const appRes = await client.query(
        `SELECT a.*, o.department_id
         FROM job_applications a
         JOIN job_openings o ON o.id = a.opening_id
         WHERE a.id = $1`,
        [id]
      );
      if (!appRes.rowCount) throw Object.assign(new Error('Candidatura não encontrada.'), { status: 404 });
      const app = appRes.rows[0];
      if (app.converted_employee_id) {
        throw Object.assign(new Error('Esta candidatura já foi convertida em colaborador.'), { status: 409 });
      }

      const idEnc = encryptSensitive(parsed.data.idDocNumber);
      const last4 = parsed.data.idDocNumber.slice(-4);
      const empRes = await client.query(
        `INSERT INTO employees (
           company_id, employee_code, full_name, email, phone,
           id_doc_type, id_doc_number_enc, id_doc_last4, department_id,
           hire_date, base_salary, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'active')
         RETURNING id, employee_code, full_name`,
        [
          t.companyId,
          parsed.data.employeeCode,
          app.candidate_name,
          app.candidate_email,
          app.candidate_phone,
          parsed.data.idDocType,
          idEnc,
          last4,
          app.department_id,
          parsed.data.hireDate,
          parsed.data.baseSalary,
        ]
      );
      const employee = empRes.rows[0];

      await client.query(
        `UPDATE job_applications SET stage = 'contratada', converted_employee_id = $2 WHERE id = $1`,
        [id, employee.id]
      );
      await client.query(
        `INSERT INTO employee_history (company_id, employee_id, effective_date, change_type, new_salary, reason, recorded_by_membership_id)
         VALUES ($1,$2,$3,'admissao',$4,'Conversão de candidatura recrutamento',$5)`,
        [t.companyId, employee.id, parsed.data.hireDate, parsed.data.baseSalary, t.membershipId]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'job_application.convert_to_employee',
        entityType: 'job_application',
        entityId: id,
        after: { employee_id: employee.id, employee_code: employee.employee_code },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return employee;
    });
    res.status(201).json(result);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

// =========================================================================
// M7. DESEMPENHO (objectivos, avaliacoes, formacao, tarefas)
// =========================================================================

router.get('/hr/performance', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [goals, reviews, trainings, tasks] = await Promise.all([
      client.query(
        `SELECT g.*, e.full_name AS employee_name FROM performance_goals g JOIN employees e ON e.id = g.employee_id ORDER BY g.created_at DESC`
      ),
      client.query(
        `SELECT r.*, e.full_name AS employee_name FROM performance_reviews r JOIN employees e ON e.id = r.employee_id ORDER BY r.created_at DESC`
      ),
      client.query(
        `SELECT tr.*, e.full_name AS employee_name FROM training_records tr JOIN employees e ON e.id = tr.employee_id ORDER BY tr.training_date DESC`
      ),
      client.query(
        `SELECT tk.*, e.full_name AS employee_name FROM hr_tasks tk LEFT JOIN employees e ON e.id = tk.employee_id ORDER BY tk.status ASC, tk.due_date ASC NULLS LAST`
      ),
    ]);
    return { goals: goals.rows, reviews: reviews.rows, trainings: trainings.rows, tasks: tasks.rows };
  });
  res.json(data);
});

router.post('/hr/performance/goals', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createGoalSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const r = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const resIns = await client.query(
      `INSERT INTO performance_goals (company_id, employee_id, title, description, target_date, weight_percent)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [t.companyId, parsed.data.employeeId, parsed.data.title, parsed.data.description ?? null, parsed.data.targetDate ?? null, parsed.data.weightPercent]
    );
    return resIns.rows[0];
  });
  res.status(201).json(r);
});

router.post('/hr/performance/reviews', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createReviewSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const r = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const resIns = await client.query(
      `INSERT INTO performance_reviews (company_id, employee_id, reviewer_membership_id, period_label, score, strengths, improvements)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [t.companyId, parsed.data.employeeId, t.membershipId, parsed.data.periodLabel, parsed.data.score, parsed.data.strengths ?? null, parsed.data.improvements ?? null]
    );
    return resIns.rows[0];
  });
  res.status(201).json(r);
});

router.post('/hr/performance/trainings', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createTrainingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const r = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const resIns = await client.query(
      `INSERT INTO training_records (company_id, employee_id, title, provider, training_date, hours, cost_mzn)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [t.companyId, parsed.data.employeeId, parsed.data.title, parsed.data.provider ?? null, parsed.data.trainingDate, parsed.data.hours, parsed.data.costMzn]
    );
    return resIns.rows[0];
  });
  res.status(201).json(r);
});

router.post('/hr/performance/tasks', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createHrTaskSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const r = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const resIns = await client.query(
      `INSERT INTO hr_tasks (company_id, employee_id, title, due_date, created_by_membership_id)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [t.companyId, parsed.data.employeeId ?? null, parsed.data.title, parsed.data.dueDate ?? null, t.membershipId]
    );
    return resIns.rows[0];
  });
  res.status(201).json(r);
});

router.patch('/hr/performance/tasks/:id/done', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;
  const r = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const resUpd = await client.query(`UPDATE hr_tasks SET status = 'done' WHERE id = $1 RETURNING *`, [id]);
    return resUpd.rows[0] ?? null;
  });
  if (!r) return res.status(404).json({ error: 'Tarefa não encontrada.' });
  res.json(r);
});

// =========================================================================
// M7. PORTAL DO COLABORADOR (dados proprios + pedidos de actualizacao)
// =========================================================================

router.get('/hr/portal/me', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const empRes = await client.query(
      `SELECT id, employee_code, full_name, email, phone, address, bank_name, dependents_count, status, hire_date::text AS hire_date
       FROM employees
       WHERE membership_id = $1 OR (email IS NOT NULL AND lower(email) = lower($2))
       LIMIT 1`,
      [t.membershipId, t.email]
    );

    const pendingApprovals =
      t.role === 'admin' || t.role === 'rh'
        ? (
            await client.query(
              `SELECT r.*, e.full_name AS employee_name
               FROM employee_data_update_requests r
               JOIN employees e ON e.id = r.employee_id
               ORDER BY r.status ASC, r.created_at DESC`
            )
          ).rows
        : [];

    if (!empRes.rowCount) {
      return { linkedEmployee: null, leaves: [], absences: [], myRequests: [], pendingApprovals };
    }
    const emp = empRes.rows[0];
    const [leaves, absences, myRequests] = await Promise.all([
      client.query(`SELECT id, leave_type, start_date::text, end_date::text, business_days, status FROM leave_requests WHERE employee_id = $1 ORDER BY start_date DESC LIMIT 20`, [emp.id]),
      client.query(`SELECT id, work_date::text, status, notes FROM attendance_records WHERE employee_id = $1 AND status IN ('falta_injustificada','falta_justificada') ORDER BY work_date DESC LIMIT 20`, [emp.id]),
      client.query(`SELECT * FROM employee_data_update_requests WHERE employee_id = $1 ORDER BY created_at DESC LIMIT 20`, [emp.id]),
    ]);
    return {
      linkedEmployee: emp,
      leaves: leaves.rows,
      absences: absences.rows,
      myRequests: myRequests.rows,
      pendingApprovals,
    };
  });
  res.json(data);
});

router.post('/hr/portal/update-requests', requireTenant, async (req: AuthenticatedRequest, res) => {
  const parsed = createDataUpdateRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const empRes = await client.query(
        `SELECT id FROM employees WHERE membership_id = $1 OR (email IS NOT NULL AND lower(email) = lower($2)) LIMIT 1`,
        [t.membershipId, t.email]
      );
      if (!empRes.rowCount) {
        throw Object.assign(new Error('O seu utilizador ainda não está associado a uma ficha de colaborador.'), { status: 404 });
      }
      const empId = empRes.rows[0].id;
      const r = await client.query(
        `INSERT INTO employee_data_update_requests (company_id, employee_id, requested_by_membership_id, field_name, requested_value, reason)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [t.companyId, empId, t.membershipId, parsed.data.fieldName, parsed.data.requestedValue, parsed.data.reason ?? null]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'employee_data_update.request',
        entityType: 'employee_data_update_request',
        entityId: r.rows[0].id,
        after: { field_name: parsed.data.fieldName, requested_value: parsed.data.requestedValue },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    res.status(201).json(created);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

router.post('/hr/portal/update-requests/:id/:decision', requireTenant, requireAdminOrRh, async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  const decision = String(req.params.decision);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  if (decision !== 'approve' && decision !== 'reject') {
    return res.status(400).json({ error: 'Decisão inválida.' });
  }
  const t = req.tenant!;

  try {
    const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const curRes = await client.query(`SELECT * FROM employee_data_update_requests WHERE id = $1`, [id]);
      if (!curRes.rowCount) throw Object.assign(new Error('Pedido não encontrado.'), { status: 404 });
      const cur = curRes.rows[0];
      if (cur.status !== 'pending') throw Object.assign(new Error('Este pedido já foi analisado.'), { status: 409 });

      const sod = await evaluateSegregationOfDuties(client, t.companyId, cur.requested_by_membership_id, t.membershipId);
      if (!sod.allowed) {
        throw Object.assign(new Error(sod.reason ?? 'Não pode aprovar o seu próprio pedido.'), { status: 403 });
      }

      if (decision === 'approve') {
        const field = String(cur.field_name);
        if (field === 'phone') {
          await client.query(`UPDATE employees SET phone = $2 WHERE id = $1`, [cur.employee_id, cur.requested_value]);
        } else if (field === 'address') {
          await client.query(`UPDATE employees SET address = $2 WHERE id = $1`, [cur.employee_id, cur.requested_value]);
        } else if (field === 'email') {
          await client.query(`UPDATE employees SET email = $2 WHERE id = $1`, [cur.employee_id, cur.requested_value]);
        } else if (field === 'bank_name') {
          await client.query(`UPDATE employees SET bank_name = $2 WHERE id = $1`, [cur.employee_id, cur.requested_value]);
        } else if (field === 'dependents_count') {
          const dep = Math.max(0, Math.min(20, Number.parseInt(cur.requested_value, 10) || 0));
          await client.query(`UPDATE employees SET dependents_count = $2 WHERE id = $1`, [cur.employee_id, dep]);
        }
      }

      const nextStatus = decision === 'approve' ? 'approved' : 'rejected';
      const upd = await client.query(
        `UPDATE employee_data_update_requests SET status = $2, reviewed_by_membership_id = $3, reviewed_at = now() WHERE id = $1 RETURNING *`,
        [id, nextStatus, t.membershipId]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: `employee_data_update.${nextStatus}`,
        entityType: 'employee_data_update_request',
        entityId: id,
        after: { status: nextStatus, field_name: cur.field_name },
        reason: sod.singleUserOverride ? 'Excepção auditada: único utilizador activo.' : null,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return upd.rows[0];
    });
    res.json(result);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

export default router;
