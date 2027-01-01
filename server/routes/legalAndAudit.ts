import { Router } from 'express';
import { z } from 'zod';
import {
  calculateIrpsAndInss,
  calculateIspc,
  calculateVat,
} from '../../shared/mozambiqueTaxEngine.ts';
import { legalRuleDraftSchema } from '../../shared/schemas.ts';
import {
  evaluateSegregationOfDuties,
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { sha256Hex } from '../crypto.ts';
import { withTenantTransaction } from '../db.ts';

const router = Router();

// --- Dashboard "O que fazer hoje" (apenas dados reais da base de dados) ---
router.get('/dashboard/today', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const companyRes = await client.query(`SELECT * FROM companies WHERE id = $1`, [t.companyId]);
    const company = companyRes.rows[0];
    let activeEmployees = 0;
    let openSalesCount = 0;
    let overdueSalesCount = 0;
    let overdueSalesAmount = 0;
    let openPurchasesCount = 0;
    let treasuryBalance = 0;
    let lowStockCount = 0;
    let pendingPayrollRuns = 0;
    let pendingTaxObligations = 0;
    const bankCount = Number((await client.query(`SELECT count(*)::int AS c FROM company_bank_accounts`)).rows[0].c);
    const deptCount = Number((await client.query(`SELECT count(*)::int AS c FROM departments`)).rows[0].c);
    const estCount = Number((await client.query(`SELECT count(*)::int AS c FROM establishments`)).rows[0].c);
    const pendingInvites = Number(
      (await client.query(`SELECT count(*)::int AS c FROM user_invitations WHERE accepted_at IS NULL AND revoked_at IS NULL`)).rows[0].c
    );
    const draftLegal = Number(
      (await client.query(`SELECT count(*)::int AS c FROM legal_rule_sets WHERE company_id = $1 AND status = 'draft'`, [t.companyId])).rows[0].c
    );
    const unconfirmedLegal = Number(
      (await client.query(`SELECT count(*)::int AS c FROM legal_rule_sets WHERE verification_status = 'por_confirmar' AND status = 'active'`)).rows[0].c
    );
    const tasks: Array<{
      id: string;
      title: string;
      detail: string;
      severity: 'info' | 'warning' | 'action';
      targetSection: string;
    }> = [];

    if (!company.address || !company.province) {
      tasks.push({
        id: 'company-address',
        title: 'Completar endereço fiscal da empresa',
        detail: 'Indique província, cidade e endereço para emissão de documentos oficiais.',
        severity: 'action',
        targetSection: 'empresa',
      });
    }
    if (!company.logo_file_id) {
      tasks.push({
        id: 'company-logo',
        title: 'Carregar logótipo da empresa',
        detail: 'Usado nos recibos, facturas e declarações das próximas fases.',
        severity: 'info',
        targetSection: 'empresa',
      });
    }
    if (bankCount === 0) {
      tasks.push({
        id: 'bank-setup',
        title: 'Registar conta bancária ou carteira móvel',
        detail: 'Necessário para tesouraria e pagamentos de salários.',
        severity: 'action',
        targetSection: 'bancos',
      });
    }
    if (deptCount === 0) {
      tasks.push({
        id: 'dept-setup',
        title: 'Configurar departamentos e cargos',
        detail: 'Pode criar manualmente ou importar via Excel com pré-visualização.',
        severity: 'info',
        targetSection: 'estrutura',
      });
    }
    if (!t.mfaEnabled) {
      tasks.push({
        id: 'mfa-enable',
        title: 'Activar autenticação em dois factores (MFA)',
        detail: 'Reforce a segurança da sua conta com código TOTP de 6 dígitos.',
        severity: 'warning',
        targetSection: 'seguranca',
      });
    }
    if (pendingInvites > 0) {
      tasks.push({
        id: 'pending-invites',
        title: `${pendingInvites} convite(s) por aceitar`,
        detail: 'Partilhe o link seguro ou revogue convites que já não são necessários.',
        severity: 'info',
        targetSection: 'utilizadores',
      });
    }
    if (draftLegal > 0) {
      tasks.push({
        id: 'draft-legal',
        title: `${draftLegal} tabela(s) legal(is) em rascunho a aguardar aprovação`,
        detail: 'Reveja e aprove para entrar em vigor sem alterar períodos anteriores.',
        severity: 'warning',
        targetSection: 'tabelas_legais',
      });
    }
    if (unconfirmedLegal > 0) {
      tasks.push({
        id: 'confirm-legal',
        title: `${unconfirmedLegal} tabela(s) legal(is) marcada(s) "Por confirmar"`,
        detail: 'Confirme no texto oficial/regulamento antes de fechar períodos fiscais.',
        severity: 'warning',
        targetSection: 'tabelas_legais',
      });
    }

    // Alertas reais da Fase 2 (M2-M4), caso a migracao 003 esteja aplicada
    const hrReadyRes = await client.query(`SELECT to_regclass('public.employees') IS NOT NULL AS ok`);
    if (hrReadyRes.rows[0]?.ok) {
      const [expContracts, expProbation, pendingOt, pendingLeave, employeeCount] = await Promise.all([
        client.query(
          `SELECT count(*)::int AS c FROM employment_contracts WHERE status = 'active' AND end_date IS NOT NULL AND end_date <= (CURRENT_DATE + interval '30 days')`
        ),
        client.query(
          `SELECT count(*)::int AS c FROM employment_contracts WHERE status = 'active' AND probation_end_date IS NOT NULL AND probation_end_date BETWEEN CURRENT_DATE AND (CURRENT_DATE + interval '30 days')`
        ),
        client.query(`SELECT count(*)::int AS c FROM overtime_requests WHERE status = 'pending'`),
        client.query(`SELECT count(*)::int AS c FROM leave_requests WHERE status = 'pending'`),
        client.query(`SELECT count(*)::int AS c FROM employees WHERE status = 'active'`),
      ]);
      const cExp = Number(expContracts.rows[0]?.c ?? 0);
      const cProb = Number(expProbation.rows[0]?.c ?? 0);
      const cOt = Number(pendingOt.rows[0]?.c ?? 0);
      const cLeave = Number(pendingLeave.rows[0]?.c ?? 0);
      activeEmployees = Number(employeeCount.rows[0]?.c ?? 0);

      if (cExp > 0) {
        tasks.push({
          id: 'hr-contracts-expiring',
          title: `${cExp} contrato(s) a terminar nos próximos 30 dias`,
          detail: 'Reveja renovações ou adendas na área Pessoas.',
          severity: 'warning',
          targetSection: 'pessoas:contratos',
        });
      }
      if (cProb > 0) {
        tasks.push({
          id: 'hr-probation-ending',
          title: `${cProb} período(s) probatório(s) a terminar`,
          detail: 'Avalie a continuidade antes do termo do probatório.',
          severity: 'info',
          targetSection: 'pessoas:contratos',
        });
      }
      if (cOt > 0) {
        tasks.push({
          id: 'hr-overtime-pending',
          title: `${cOt} pedido(s) de horas extra pendente(s)`,
          detail: 'Aprove ou recuse respeitando a segregação de funções.',
          severity: 'action',
          targetSection: 'pessoas:assiduidade',
        });
      }
      if (cLeave > 0) {
        tasks.push({
          id: 'hr-leave-pending',
          title: `${cLeave} pedido(s) de férias/licença pendente(s)`,
          detail: 'Confirme saldos e plano anual antes de aprovar.',
          severity: 'action',
          targetSection: 'pessoas:ferias',
        });
      }
    }

    // Alertas reais da Fase 3 (M5: Salarios), caso a migracao 004 esteja aplicada
    const payrollReadyRes = await client.query(`SELECT to_regclass('public.payroll_runs') IS NOT NULL AS ok`);
    if (payrollReadyRes.rows[0]?.ok) {
      const [reviewRes, approvedRes] = await Promise.all([
        client.query(`SELECT count(*)::int AS c FROM payroll_runs WHERE status = 'in_review'`),
        client.query(`SELECT count(*)::int AS c FROM payroll_runs WHERE status = 'approved'`),
      ]);
      const cReview = Number(reviewRes.rows[0]?.c ?? 0);
      const cApproved = Number(approvedRes.rows[0]?.c ?? 0);
      pendingPayrollRuns = cReview;
      if (cReview > 0) {
        tasks.push({
          id: 'payroll-review-pending',
          title: `${cReview} folha(s) de salários em revisão a aguardar aprovação`,
          detail: 'Valide alertas, totais de IRPS (dia 20) e INSS (dia 10) antes de aprovar.',
          severity: 'action',
          targetSection: 'salarios:processamento',
        });
      }
      if (cApproved > 0) {
        tasks.push({
          id: 'payroll-close-pending',
          title: `${cApproved} folha(s) aprovada(s) pronta(s) para fecho imutável`,
          detail: 'Após o fecho, os recibos ficam disponíveis no Portal do Colaborador.',
          severity: 'warning',
          targetSection: 'salarios:processamento',
        });
      }
      const todayDay = new Date().getDate();
      if (todayDay <= 10) {
        tasks.push({
          id: 'payroll-inss-deadline',
          title: 'Prazo INSS do mês anterior: até ao dia 10',
          detail: 'Exporte o mapa INSS (3% + 4%) na área Salários.',
          severity: 'info',
          targetSection: 'salarios:mapas',
        });
      } else if (todayDay <= 20) {
        tasks.push({
          id: 'payroll-irps-deadline',
          title: 'Prazo IRPS do mês anterior: até ao dia 20',
          detail: 'Exporte o mapa IRPS para entrega dentro do prazo legal.',
          severity: 'info',
          targetSection: 'salarios:mapas',
        });
      }
    }

    // Alertas reais da Fase 4 (M8-M10: Vendas, Compras e Stock), caso a migracao 005 esteja aplicada
    const commReadyRes = await client.query(`SELECT to_regclass('public.sales_documents') IS NOT NULL AS ok`);
    if (commReadyRes.rows[0]?.ok) {
      const [overdueRes, openSalesRes, draftPurchRes, openPurchRes, lowStockRes] = await Promise.all([
        client.query(
          `SELECT count(*)::int AS c FROM sales_documents
           WHERE status = 'issued' AND doc_type IN ('factura','nota_debito')
             AND payment_status <> 'paid' AND due_date < CURRENT_DATE`
        ),
        client.query(
          `SELECT count(*)::int AS c FROM sales_documents
           WHERE status = 'issued' AND payment_status <> 'paid'`
        ),
        client.query(`SELECT count(*)::int AS c FROM purchase_documents WHERE status = 'draft'`),
        client.query(
          `SELECT count(*)::int AS c FROM purchase_documents
           WHERE status IN ('draft', 'approved')`
        ),
        client.query(
          `SELECT count(*)::int AS c FROM stock_balances b
           JOIN catalog_items i ON i.id = b.item_id
           WHERE i.track_stock = true AND b.qty_on_hand <= i.min_stock`
        ),
      ]);
      const cOverdue = Number(overdueRes.rows[0]?.c ?? 0);
      const cDraftP = Number(draftPurchRes.rows[0]?.c ?? 0);
      const cLowStock = Number(lowStockRes.rows[0]?.c ?? 0);
      openSalesCount = Number(openSalesRes.rows[0]?.c ?? 0);
      overdueSalesCount = cOverdue;
      openPurchasesCount = Number(openPurchRes.rows[0]?.c ?? 0);
      lowStockCount = cLowStock;

      const overdueAmountRes = await client.query(
        `SELECT COALESCE(SUM(grand_total - amount_paid), 0)::numeric AS amount
         FROM sales_documents
         WHERE status = 'issued' AND doc_type IN ('factura','nota_debito')
           AND payment_status <> 'paid' AND due_date < CURRENT_DATE`
      );
      overdueSalesAmount = Number(overdueAmountRes.rows[0]?.amount ?? 0);

      if (cOverdue > 0) {
        tasks.push({
          id: 'sales-overdue',
          title: `${cOverdue} factura(s) de venda vencida(s) por cobrar`,
          detail: 'Consulte a antiguidade de saldos e registe cobranças na área Vendas.',
          severity: 'warning',
          targetSection: 'vendas:antiguidade',
        });
      }
      if (cDraftP > 0) {
        tasks.push({
          id: 'purchases-draft',
          title: `${cDraftP} compra(s) / despesa(s) a aguardar aprovação`,
          detail: 'Aprove para deduzir IVA, registar retenções e actualizar stock.',
          severity: 'action',
          targetSection: 'compras:documentos',
        });
      }
      if (cLowStock > 0) {
        tasks.push({
          id: 'stock-low',
          title: `${cLowStock} artigo(s) no stock mínimo ou abaixo`,
          detail: 'Reveja reposição na área Compras > Stock e armazéns.',
          severity: 'warning',
          targetSection: 'compras:stock',
        });
      }
    }

    // Alertas reais da Fase 5 (M11-M12: Tesouraria e Contabilidade), caso a migracao 006 esteja aplicada
    const finReadyRes = await client.query(`SELECT to_regclass('public.bank_statement_lines') IS NOT NULL AS ok`);
    if (finReadyRes.rows[0]?.ok) {
      const [unrecRes, pgcRes, treasuryRes] = await Promise.all([
        client.query(`SELECT count(*)::int AS c FROM bank_statement_lines WHERE reconciled_at IS NULL`),
        client.query(`SELECT count(*)::int AS c FROM chart_of_accounts`),
        client.query(
          `SELECT COALESCE(SUM(current_balance), 0)::numeric AS balance
           FROM treasury_accounts WHERE is_active = true`
        ),
      ]);
      const cUnrec = Number(unrecRes.rows[0]?.c ?? 0);
      const cPgc = Number(pgcRes.rows[0]?.c ?? 0);
      treasuryBalance = Number(treasuryRes.rows[0]?.balance ?? 0);
      if (cUnrec > 0) {
        tasks.push({
          id: 'treasury-unreconciled',
          title: `${cUnrec} linha(s) de extracto bancário por reconciliar`,
          detail: 'Associe os movimentos na área Dinheiro > Reconciliação.',
          severity: 'warning',
          targetSection: 'dinheiro:reconciliacao',
        });
      }
      if (cPgc === 0) {
        tasks.push({
          id: 'accounting-pgc-missing',
          title: 'Importar plano de contas oficial (PGC-NIRF / PGC-PE)',
          detail: 'O sistema não inventa contas; importe o ficheiro oficial em Contabilidade.',
          severity: 'action',
          targetSection: 'contabilidade:plano',
        });
      } else {
        const mappingsReadyRes = await client.query(`SELECT to_regclass('public.accounting_mappings') IS NOT NULL AS ok`);
        if (mappingsReadyRes.rows[0]?.ok) {
          const mapCount = Number((await client.query(`SELECT count(*)::int AS c FROM accounting_mappings`)).rows[0]?.c ?? 0);
          if (mapCount === 0) {
            tasks.push({
              id: 'accounting-mappings-missing',
              title: 'Configurar ligação ERP (mapeamento contabilístico PGC)',
              detail: 'Associe as contas do plano importado para activar os lançamentos automáticos de Vendas, POS, Compras e Salários.',
              severity: 'warning',
              targetSection: 'contabilidade:mapeamento',
            });
          }
        }
      }
    }

    // Alertas reais de facturação recorrente vencida
    const recReadyRes = await client.query(`SELECT to_regclass('public.recurring_invoices') IS NOT NULL AS ok`);
    if (recReadyRes.rows[0]?.ok) {
      const dueRecRes = await client.query(
        `SELECT count(*)::int AS c FROM recurring_invoices
         WHERE is_active = true AND next_run_date <= CURRENT_DATE`
      );
      const cDueRec = Number(dueRecRes.rows[0]?.c ?? 0);
      if (cDueRec > 0) {
        tasks.push({
          id: 'sales-recurring-due',
          title: `${cDueRec} plano(s) de facturação recorrente vencido(s)`,
          detail: 'Execute «Gerar facturas vencidas» em Vendas > Recorrentes para criar os rascunhos do período.',
          severity: 'action',
          targetSection: 'vendas:recorrentes',
        });
      }
    }

    // Alertas reais de turnos POS abertos
    const posReadyRes = await client.query(`SELECT to_regclass('public.pos_shifts') IS NOT NULL AS ok`);
    if (posReadyRes.rows[0]?.ok) {
      const [openPosRes, oldPosRes] = await Promise.all([
        client.query(`SELECT count(*)::int AS c FROM pos_shifts WHERE status = 'open'`),
        client.query(
          `SELECT count(*)::int AS c FROM pos_shifts
           WHERE status = 'open' AND opened_at < (now() - interval '18 hours')`
        ),
      ]);
      const cOpenPos = Number(openPosRes.rows[0]?.c ?? 0);
      const cOldPos = Number(oldPosRes.rows[0]?.c ?? 0);
      if (cOpenPos > 0) {
        tasks.push({
          id: 'pos-open-shifts',
          title:
            cOldPos > 0
              ? `${cOpenPos} turno(s) de POS aberto(s) (${cOldPos} há mais de 18h)`
              : `${cOpenPos} turno(s) de POS actualmente aberto(s)`,
          detail: 'Verifique os movimentos de caixa e efectue o Fecho Z no fim do expediente.',
          severity: cOldPos > 0 ? 'warning' : 'info',
          targetSection: 'pos',
        });
      }
    }

    // Alertas reais da Fase 6 (M13: Impostos), caso a migracao 007 esteja aplicada
    const taxReadyRes = await client.query(`SELECT to_regclass('public.tax_obligations') IS NOT NULL AS ok`);
    if (taxReadyRes.rows[0]?.ok) {
      const [prepTaxRes, subTaxRes] = await Promise.all([
        client.query(`SELECT count(*)::int AS c FROM tax_obligations WHERE status = 'preparado'`),
        client.query(`SELECT count(*)::int AS c FROM tax_obligations WHERE status = 'submetido'`),
      ]);
      const cPrepTax = Number(prepTaxRes.rows[0]?.c ?? 0);
      const cSubTax = Number(subTaxRes.rows[0]?.c ?? 0);
      pendingTaxObligations = cPrepTax + cSubTax;
      if (cPrepTax > 0) {
        tasks.push({
          id: 'tax-pending-submit',
          title: `${cPrepTax} obrigação(ões) fiscal(is) preparada(s) por submeter`,
          detail: 'Exporte o mapa CSV, submeta manualmente e registe a referência em Impostos.',
          severity: 'warning',
          targetSection: 'impostos:obrigacoes',
        });
      }
      if (cSubTax > 0) {
        tasks.push({
          id: 'tax-pending-pay',
          title: `${cSubTax} obrigação(ões) fiscal(is) submetida(s) por pagar`,
          detail: 'Anexe o comprovativo de pagamento e marque como paga em Impostos.',
          severity: 'action',
          targetSection: 'impostos:obrigacoes',
        });
      }
    }

    // Alertas reais da Fase 7 (M6-M7), restritos a Admin/RH quando aplicavel
    if (t.role === 'admin' || t.role === 'rh') {
      const lcReadyRes = await client.query(`SELECT to_regclass('public.disciplinary_cases') IS NOT NULL AS ok`);
      if (lcReadyRes.rows[0]?.ok) {
        const [discRes, termRes, updReqRes] = await Promise.all([
          client.query(`SELECT count(*)::int AS c FROM disciplinary_cases WHERE status NOT IN ('decidido', 'arquivado')`),
          client.query(`SELECT count(*)::int AS c FROM terminations WHERE status = 'rascunho'`),
          client.query(`SELECT count(*)::int AS c FROM employee_data_update_requests WHERE status = 'pending'`),
        ]);
        const cDisc = Number(discRes.rows[0]?.c ?? 0);
        const cTerm = Number(termRes.rows[0]?.c ?? 0);
        const cUpd = Number(updReqRes.rows[0]?.c ?? 0);
        if (cDisc > 0) {
          tasks.push({
            id: 'hr-discipline-open',
            title: `${cDisc} processo(s) disciplinar(es) em curso (acesso restrito)`,
            detail: 'Reveja prazos, resposta e decisão humana no separador Pessoas > Disciplina.',
            severity: 'warning',
            targetSection: 'pessoas:disciplina',
          });
        }
        if (cTerm > 0) {
          tasks.push({
            id: 'hr-termination-draft',
            title: `${cTerm} cessação(ões) em rascunho a aguardar confirmação`,
            detail: 'Confirme o acerto final e devolução de bens em Pessoas > Cessação.',
            severity: 'action',
            targetSection: 'pessoas:cessacao',
          });
        }
        if (cUpd > 0) {
          tasks.push({
            id: 'hr-portal-updates',
            title: `${cUpd} pedido(s) de actualização de dados no portal`,
            detail: 'Aprove ou recuse em Pessoas > Portal.',
            severity: 'info',
            targetSection: 'pessoas:portal',
          });
        }
      }
    }

    // Alertas reais do nucleo ERP avancado (migracao 015), protegidos com to_regclass
    const [lotsTbl, chequesTbl, poTbl, invTbl] = await Promise.all([
      client.query(`SELECT to_regclass('public.stock_lots') IS NOT NULL AS ok`),
      client.query(`SELECT to_regclass('public.treasury_cheques') IS NOT NULL AS ok`),
      client.query(`SELECT to_regclass('public.purchase_orders') IS NOT NULL AS ok`),
      client.query(`SELECT to_regclass('public.stock_inventories') IS NOT NULL AS ok`),
    ]);

    if (lotsTbl.rows[0]?.ok) {
      const expLotsRes = await client.query(
        `SELECT count(*)::int AS c FROM stock_lots
         WHERE qty_on_hand > 0 AND expiry_date IS NOT NULL
           AND expiry_date <= (CURRENT_DATE + interval '30 days')`
      );
      const cExpLots = Number(expLotsRes.rows[0]?.c ?? 0);
      if (cExpLots > 0) {
        tasks.push({
          id: 'stock-lots-expiring',
          title: `${cExpLots} lote(s) em stock expirado(s) ou a expirar em 30 dias`,
          detail: 'Verifique prazos de validade e rotação FIFO/FEFO em Compras > Lotes e validades.',
          severity: 'warning',
          targetSection: 'compras:lotes',
        });
      }
    }

    if (chequesTbl.rows[0]?.ok) {
      const dueChequesRes = await client.query(
        `SELECT count(*)::int AS c FROM treasury_cheques
         WHERE status IN ('em_carteira', 'depositado')
           AND due_date <= (CURRENT_DATE + interval '7 days')`
      );
      const cDueCheques = Number(dueChequesRes.rows[0]?.c ?? 0);
      if (cDueCheques > 0) {
        tasks.push({
          id: 'treasury-cheques-due',
          title: `${cDueCheques} cheque(s) pré-datado(s) a vencer nos próximos 7 dias`,
          detail: 'Acompanhe depósito ou compensação em Dinheiro > Cheques.',
          severity: 'action',
          targetSection: 'dinheiro:cheques',
        });
      }
    }

    if (poTbl.rows[0]?.ok) {
      const openPoRes = await client.query(
        `SELECT count(*)::int AS c FROM purchase_orders
         WHERE status IN ('approved', 'partial_received')`
      );
      const cOpenPo = Number(openPoRes.rows[0]?.c ?? 0);
      if (cOpenPo > 0) {
        tasks.push({
          id: 'purchases-orders-open',
          title: `${cOpenPo} encomenda(s) a fornecedor por recepcionar`,
          detail: 'Registe entregas parciais ou totais em Compras > Encomendas.',
          severity: 'info',
          targetSection: 'compras:encomendas',
        });
      }
    }

    if (invTbl.rows[0]?.ok) {
      const draftInvRes = await client.query(
        `SELECT count(*)::int AS c FROM stock_inventories WHERE status = 'draft'`
      );
      const cDraftInv = Number(draftInvRes.rows[0]?.c ?? 0);
      if (cDraftInv > 0) {
        tasks.push({
          id: 'stock-inventories-draft',
          title: `${cDraftInv} inventário(s) físico(s) em contagem`,
          detail: 'Conclua as contagens e confirme o acerto em Compras > Inventário.',
          severity: 'info',
          targetSection: 'compras:inventario',
        });
      }
    }

    return {
      summary: {
        establishments: estCount,
        bankAccounts: bankCount,
        departments: deptCount,
        activeUsers: t.activeUserCount,
        pendingInvites,
        unconfirmedLegal,
        activeEmployees,
        openSalesCount,
        overdueSalesCount,
        overdueSalesAmount,
        openPurchasesCount,
        treasuryBalance,
        lowStockCount,
        pendingPayrollRuns,
        pendingTaxObligations,
      },
      tasks,
    };
  });

  return res.json(data);
});

// --- Tabelas legais versionadas ---
router.get('/legal-rules', requireTenant, requirePermission('tabelas_legais', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const referenceDate = typeof req.query.referenceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.referenceDate)
    ? req.query.referenceDate
    : null;

  const rules = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const setsRes = await client.query(
      `SELECT * FROM legal_rule_sets
       WHERE (company_id IS NULL OR company_id = $1)
         ${referenceDate ? `AND effective_from <= $2::date AND (effective_to IS NULL OR effective_to >= $2::date)` : ''}
       ORDER BY rule_code ASC, effective_from DESC, company_id NULLS LAST`,
      referenceDate ? [t.companyId, referenceDate] : [t.companyId]
    );

    const sets = setsRes.rows;
    const ids = sets.map((s) => s.id);
    if (ids.length === 0) return [];

    const [irpsRes, taxRes, wageRes, calRes] = await Promise.all([
      client.query(`SELECT * FROM legal_irps_brackets WHERE rule_set_id = ANY($1::uuid[]) ORDER BY sort_order ASC`, [ids]),
      client.query(`SELECT * FROM legal_tax_rates WHERE rule_set_id = ANY($1::uuid[]) ORDER BY threshold_min NULLS FIRST, rate_code ASC`, [ids]),
      client.query(`SELECT * FROM legal_min_wages WHERE rule_set_id = ANY($1::uuid[]) ORDER BY sector_name ASC, subsector_name ASC`, [ids]),
      client.query(`SELECT * FROM legal_calendar_rules WHERE rule_set_id = ANY($1::uuid[]) ORDER BY tax_type ASC`, [ids]),
    ]);

    return sets.map((s) => ({
      ...s,
      irps_brackets: irpsRes.rows.filter((r) => r.rule_set_id === s.id),
      tax_rates: taxRes.rows.filter((r) => r.rule_set_id === s.id),
      min_wages: wageRes.rows.filter((r) => r.rule_set_id === s.id),
      calendar_rules: calRes.rows.filter((r) => r.rule_set_id === s.id),
    }));
  });

  return res.json(rules);
});

router.post('/legal-rules', requireTenant, requirePermission('tabelas_legais', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = legalRuleDraftSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados de tabela legal inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, effective_to, status, created_by_membership_id, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'draft',$8,$9)
       RETURNING *`,
      [
        t.companyId,
        d.rule_code,
        d.name,
        d.legal_source,
        d.verification_status,
        d.effective_from,
        d.effective_to || null,
        t.membershipId,
        d.notes ?? null,
      ]
    );
    const ruleSetId = r.rows[0].id;

    if (d.irps_brackets && d.irps_brackets.length > 0) {
      for (const b of d.irps_brackets) {
        await client.query(
          `INSERT INTO legal_irps_brackets (rule_set_id, company_id, lower_limit, fixed_dep_0, fixed_dep_1, fixed_dep_2, fixed_dep_3, fixed_dep_4_plus, coefficient, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [ruleSetId, t.companyId, b.lower_limit, b.fixed_dep_0, b.fixed_dep_1, b.fixed_dep_2, b.fixed_dep_3, b.fixed_dep_4_plus, b.coefficient, b.sort_order]
        );
      }
    }

    if (d.tax_rates && d.tax_rates.length > 0) {
      for (const rate of d.tax_rates) {
        await client.query(
          `INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, threshold_min, threshold_max, applies_to_regime, is_exempt, legal_ref, verification_status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            ruleSetId,
            t.companyId,
            rate.rate_code,
            rate.label,
            rate.rate_percent,
            rate.threshold_min ?? null,
            rate.threshold_max ?? null,
            rate.applies_to_regime ?? 'todos',
            Boolean(rate.is_exempt),
            rate.legal_ref ?? d.legal_source,
            rate.verification_status ?? d.verification_status,
          ]
        );
      }
    }

    if (d.min_wages && d.min_wages.length > 0) {
      for (const w of d.min_wages) {
        await client.query(
          `INSERT INTO legal_min_wages (rule_set_id, company_id, sector_code, sector_name, subsector_code, subsector_name, monthly_amount, is_custom)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [ruleSetId, t.companyId, w.sector_code, w.sector_name, w.subsector_code, w.subsector_name, w.monthly_amount, w.is_custom ?? true]
        );
      }
    }

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'legal_rule.draft_create',
      entityType: 'legal_rule_sets',
      entityId: ruleSetId,
      after: r.rows[0],
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return r.rows[0];
  });

  return res.status(201).json(created);
});

router.post('/legal-rules/:id/approve', requireTenant, requirePermission('tabelas_legais', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }

  try {
    const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(
        `SELECT * FROM legal_rule_sets WHERE id = $1 AND company_id = $2 FOR UPDATE`,
        [id, t.companyId]
      );
      const draft = beforeRes.rows[0];
      if (!draft) return { status: 404, error: 'Tabela legal não encontrada ou não editável.' };
      if (draft.status !== 'draft') return { status: 400, error: 'Apenas versões em rascunho podem ser aprovadas.' };

      const sod = await evaluateSegregationOfDuties(
        client,
        t.companyId,
        draft.created_by_membership_id,
        t.membershipId
      );
      if (!sod.allowed) {
        return { status: 403, error: sod.reason ?? 'Aprovação recusada por segregação de funções.' };
      }

      // Fecha a vigencia anterior da mesma empresa (sem apagar historico!)
      await client.query(
        `UPDATE legal_rule_sets
         SET effective_to = ($3::date - interval '1 day')::date,
             status = 'superseded'
         WHERE company_id = $1
           AND rule_code = $2
           AND status = 'active'
           AND effective_from < $3::date`,
        [t.companyId, draft.rule_code, draft.effective_from]
      );

      const afterRes = await client.query(
        `UPDATE legal_rule_sets
         SET status = 'active', approved_by_membership_id = $2, approved_at = now()
         WHERE id = $1
         RETURNING *`,
        [id, t.membershipId]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: sod.singleUserOverride ? 'legal_rule.approve_single_user_override' : 'legal_rule.approve',
        entityType: 'legal_rule_sets',
        entityId: id,
        before: draft,
        after: { ...afterRes.rows[0], single_user_override: sod.singleUserOverride },
        reason: sod.reason ?? 'Aprovação de nova vigência legal',
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return { status: 200, data: afterRes.rows[0], singleUserOverride: sod.singleUserOverride };
    });

    if (result.status !== 200) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.json({ ruleSet: result.data, singleUserOverride: result.singleUserOverride });
  } catch (err) {
    console.error('Erro ao aprovar tabela legal:', err);
    return res.status(500).json({ error: 'Erro ao aprovar tabela legal.' });
  }
});

// Calculo verificado no servidor usando a tabela legal vigente na data pedida
const calcSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('irps_inss'),
    grossSalary: z.number().min(0).max(100_000_000),
    dependents: z.number().int().min(0).max(20),
    referenceDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }),
  z.object({
    kind: z.literal('vat'),
    amount: z.number().min(0).max(100_000_000_000),
    ratePercent: z.number().min(0).max(100).default(16),
    priceIncludesVat: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal('ispc'),
    quarterlyTurnover: z.number().min(0).max(100_000_000_000),
    activityType: z.enum(['comercio_industria_agraria', 'servicos_especificos', 'profissao_liberal']),
    annualVolumeForBracket: z.number().min(0).max(100_000_000_000).optional(),
  }),
]);

router.post('/legal-rules/calculate', requireTenant, requirePermission('tabelas_legais', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const parsed = calcSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Parâmetros inválidos.' });
  }
  const input = parsed.data;
  const t = req.tenant!;

  if (input.kind === 'irps_inss') {
    const refDate = input.referenceDate ?? new Date().toISOString().slice(0, 10);
    const activeTable = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const setRes = await client.query(
        `SELECT * FROM legal_rule_sets
         WHERE rule_code = 'irps_salary_table'
           AND status IN ('active', 'superseded')
           AND (company_id IS NULL OR company_id = $1)
           AND effective_from <= $2::date
           AND (effective_to IS NULL OR effective_to >= $2::date)
         ORDER BY company_id NULLS LAST, effective_from DESC
         LIMIT 1`,
        [t.companyId, refDate]
      );
      const set = setRes.rows[0];
      if (!set) return null;
      const bRes = await client.query(
        `SELECT lower_limit, fixed_dep_0, fixed_dep_1, fixed_dep_2, fixed_dep_3, fixed_dep_4_plus, coefficient, sort_order
         FROM legal_irps_brackets WHERE rule_set_id = $1 ORDER BY sort_order ASC`,
        [set.id]
      );
      return { set, brackets: bRes.rows };
    });

    if (!activeTable || activeTable.brackets.length === 0) {
      return res.status(404).json({ error: `Nenhuma tabela IRPS vigente encontrada para ${refDate}.` });
    }
    return res.json(
      calculateIrpsAndInss(
        input.grossSalary,
        input.dependents,
        activeTable.brackets,
        0.03,
        0.04,
        activeTable.set.legal_source,
        activeTable.set.verification_status
      )
    );
  }

  if (input.kind === 'vat') {
    return res.json(calculateVat(input.amount, input.ratePercent, input.priceIncludesVat));
  }

  return res.json(
    calculateIspc(input.quarterlyTurnover, input.activityType, input.annualVolumeForBracket)
  );
});

// --- Auditoria inalteravel ---
router.get('/audit-logs', requireTenant, requirePermission('auditoria', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const entity = typeof req.query.entity === 'string' && req.query.entity.trim() ? req.query.entity.trim() : null;
  const search = typeof req.query.search === 'string' && req.query.search.trim() ? `%${req.query.search.trim()}%` : null;
  const limit = Math.min(200, Math.max(10, Number(req.query.limit ?? 50)));

  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT id, company_id, actor_membership_id, actor_email, action, entity_type, entity_id,
              before_json, after_json, reason, ip_prefix, request_id, created_at
       FROM audit_logs
       WHERE ($1::text IS NULL OR entity_type = $1)
         AND ($2::text IS NULL OR action ILIKE $2 OR actor_email ILIKE $2 OR COALESCE(reason,'') ILIKE $2)
       ORDER BY created_at DESC
       LIMIT $3`,
      [entity, search, limit]
    );
    return r.rows;
  });
  return res.json(rows);
});

// --- Exportacoes e copias de seguranca isoladas ---
router.get('/exports', requireTenant, requirePermission('exportacoes', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (await client.query(`SELECT * FROM data_exports ORDER BY created_at DESC LIMIT 30`)).rows;
  });
  return res.json(rows);
});

router.post('/exports', requireTenant, requirePermission('exportacoes', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const exportTypeSchema = z.object({
    export_type: z.enum(['full_json', 'legal_tables', 'audit_csv']),
  });
  const parsed = exportTypeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Tipo de exportação inválido.' });
  }
  const t = req.tenant!;
  const exportType = parsed.data.export_type;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    let buffer: Buffer;
    let mimeType = 'application/json';
    let ext = 'json';

    if (exportType === 'full_json') {
      const [company, est, banks, depts, titles, ccs, members, legal, audit] = await Promise.all([
        client.query(`SELECT * FROM companies WHERE id = $1`, [t.companyId]),
        client.query(`SELECT * FROM establishments`),
        client.query(`SELECT id, bank_name, account_type, currency, account_last4, is_default, is_active, created_at FROM company_bank_accounts`),
        client.query(`SELECT * FROM departments`),
        client.query(`SELECT * FROM job_titles`),
        client.query(`SELECT * FROM cost_centers`),
        client.query(`SELECT id, email, full_name, role, department_id, status, mfa_enabled, created_at FROM company_memberships`),
        client.query(`SELECT * FROM legal_rule_sets WHERE company_id = $1`, [t.companyId]),
        client.query(`SELECT id, actor_email, action, entity_type, entity_id, reason, created_at FROM audit_logs ORDER BY created_at DESC`),
      ]);
      const payload = {
        exported_at: new Date().toISOString(),
        schema_version: 'phase1-m1',
        company: company.rows[0] ?? null,
        establishments: est.rows,
        bank_accounts_masked: banks.rows,
        departments: depts.rows,
        job_titles: titles.rows,
        cost_centers: ccs.rows,
        memberships: members.rows,
        company_legal_rule_sets: legal.rows,
        audit_logs_summary: audit.rows,
      };
      buffer = Buffer.from(JSON.stringify(payload, null, 2), 'utf8');
    } else if (exportType === 'legal_tables') {
      const sets = await client.query(`SELECT * FROM legal_rule_sets WHERE company_id IS NULL OR company_id = $1`, [t.companyId]);
      buffer = Buffer.from(JSON.stringify({ exported_at: new Date().toISOString(), rule_sets: sets.rows }, null, 2), 'utf8');
    } else {
      mimeType = 'text/csv; charset=utf-8';
      ext = 'csv';
      const logs = await client.query(
        `SELECT created_at, actor_email, action, entity_type, entity_id, reason, ip_prefix FROM audit_logs ORDER BY created_at DESC`
      );
      const escape = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const header = ['Data/Hora', 'Utilizador', 'Acção', 'Entidade', 'ID', 'Motivo', 'IP (prefixo)'].join(';');
      const lines = logs.rows.map((r) =>
        [r.created_at, r.actor_email, r.action, r.entity_type, r.entity_id, r.reason, r.ip_prefix].map(escape).join(';')
      );
      buffer = Buffer.from([header, ...lines].join('\n'), 'utf8');
    }

    const checksum = sha256Hex(buffer);
    const filename = `ost-business360-${exportType}-${new Date().toISOString().slice(0, 10)}.${ext}`;

    const fileRes = await client.query(
      `INSERT INTO company_files (company_id, storage_driver, storage_key, original_name, mime_type, size_bytes, sha256, category, blob_data, uploaded_by_membership_id)
       VALUES ($1,'pg',$2,$3,$4,$5,$6,'backup_export',$7,$8)
       RETURNING id`,
      [t.companyId, `exports/${t.companyId}/${checksum.slice(0, 16)}`, filename, mimeType, buffer.length, checksum, buffer, t.membershipId]
    );

    const expRes = await client.query(
      `INSERT INTO data_exports (company_id, requested_by_membership_id, export_type, status, file_id, checksum_sha256, completed_at)
       VALUES ($1,$2,$3,'ready',$4,$5,now())
       RETURNING *`,
      [t.companyId, t.membershipId, exportType, fileRes.rows[0].id, checksum]
    );

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'data.export',
      entityType: 'data_exports',
      entityId: expRes.rows[0].id,
      after: { export_type: exportType, checksum_sha256: checksum, size_bytes: buffer.length },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });

    return expRes.rows[0];
  });

  return res.status(201).json(created);
});

router.get('/exports/:id/download', requireTenant, requirePermission('exportacoes', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const id = req.params.id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  const fileRow = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT f.original_name, f.mime_type, f.blob_data, e.checksum_sha256
       FROM data_exports e
       JOIN company_files f ON f.id = e.file_id
       WHERE e.id = $1`,
      [id]
    );
    return r.rows[0] ?? null;
  });
  if (!fileRow || !fileRow.blob_data) {
    return res.status(404).json({ error: 'Exportação não encontrada.' });
  }
  res.setHeader('Content-Type', fileRow.mime_type);
  res.setHeader('Content-Disposition', `attachment; filename="${fileRow.original_name}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Checksum-SHA256', fileRow.checksum_sha256 ?? '');
  return res.send(fileRow.blob_data);
});

// --- Pesquisa global (Fase 1) ---
router.get('/search', requireTenant, async (req: AuthenticatedRequest, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2) return res.json([]);
  const pattern = `%${q}%`;
  const t = req.tenant!;

  const results = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [depts, titles, users, rules] = await Promise.all([
      client.query(`SELECT id, code, name FROM departments WHERE name ILIKE $1 OR code ILIKE $1 LIMIT 5`, [pattern]),
      client.query(`SELECT id, code, name FROM job_titles WHERE name ILIKE $1 OR code ILIKE $1 LIMIT 5`, [pattern]),
      t.permissions.utilizadores.can_view
        ? client.query(`SELECT id, full_name AS name, email FROM company_memberships WHERE full_name ILIKE $1 OR email ILIKE $1 LIMIT 5`, [pattern])
        : Promise.resolve({ rows: [] }),
      client.query(
        `SELECT id, rule_code, name FROM legal_rule_sets WHERE (company_id IS NULL OR company_id = $1) AND name ILIKE $2 LIMIT 5`,
        [t.companyId, pattern]
      ),
    ]);

    return [
      ...depts.rows.map((r) => ({ type: 'Departamento', label: `${r.code} · ${r.name}`, section: 'estrutura' })),
      ...titles.rows.map((r) => ({ type: 'Cargo', label: `${r.code} · ${r.name}`, section: 'estrutura' })),
      ...users.rows.map((r) => ({ type: 'Utilizador', label: `${r.name} · ${r.email}`, section: 'utilizadores' })),
      ...rules.rows.map((r) => ({ type: 'Tabela legal', label: r.name, section: 'tabelas_legais' })),
    ];
  });

  return res.json(results);
});

export default router;
