import { z } from 'zod';

export const DISCIPLINARY_SANCTIONS = [
  'nenhuma',
  'admoestacao_verbal',
  'repreensao_registada',
  'suspensao',
  'multa',
  'despedimento',
] as const;
export type DisciplinarySanction = (typeof DISCIPLINARY_SANCTIONS)[number];

export const DISCIPLINARY_SANCTION_LABELS: Record<DisciplinarySanction, string> = {
  nenhuma: 'Sem sanção / arquivado',
  admoestacao_verbal: 'Admoestação verbal',
  repreensao_registada: 'Repreensão registada',
  suspensao: 'Suspensão (máx. 10d/infracção, 30d/ano)',
  multa: 'Multa (máx. 20 dias de salário)',
  despedimento: 'Despedimento com justa causa',
};

export const DISCIPLINARY_STATUSES = [
  'aberto',
  'nota_culpa',
  'aguarda_resposta',
  'parecer_sindical',
  'decidido',
  'arquivado',
] as const;
export type DisciplinaryStatus = (typeof DISCIPLINARY_STATUSES)[number];

export const DISCIPLINARY_STATUS_LABELS: Record<DisciplinaryStatus, string> = {
  aberto: 'Aberto',
  nota_culpa: 'Nota de culpa emitida',
  aguarda_resposta: 'A aguardar resposta',
  parecer_sindical: 'Parecer sindical',
  decidido: 'Decidido (por pessoa)',
  arquivado: 'Arquivado',
};

export const TERMINATION_REASONS = [
  'mutuo_acordo',
  'caducidade_prazo',
  'denuncia_trabalhador',
  'motivos_economicos',
  'justa_causa_empregador',
  'justa_causa_trabalhador',
] as const;
export type TerminationReason = (typeof TERMINATION_REASONS)[number];

export const TERMINATION_REASON_LABELS: Record<TerminationReason, string> = {
  mutuo_acordo: 'Mútuo acordo',
  caducidade_prazo: 'Caducidade de contrato a prazo',
  denuncia_trabalhador: 'Denúncia / pedido de demissão',
  motivos_economicos: 'Motivos económicos / estruturais',
  justa_causa_empregador: 'Justa causa (iniciativa da empresa)',
  justa_causa_trabalhador: 'Justa causa (iniciativa do trabalhador)',
};

export const APPLICATION_STAGES = [
  'nova',
  'triagem',
  'entrevista',
  'oferta',
  'contratada',
  'recusada',
] as const;
export type ApplicationStage = (typeof APPLICATION_STAGES)[number];

export const APPLICATION_STAGE_LABELS: Record<ApplicationStage, string> = {
  nova: 'Nova',
  triagem: 'Triagem',
  entrevista: 'Entrevista',
  oferta: 'Oferta',
  contratada: 'Contratada',
  recusada: 'Recusada',
};

export const createDisciplinaryCaseSchema = z.object({
  employeeId: z.string().uuid(),
  infractionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  summary: z.string().trim().min(5).max(3000),
  chargeSheetText: z.string().trim().max(5000).optional().nullable(),
  responseDeadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

export const updateDisciplinaryCaseSchema = z.object({
  status: z.enum(DISCIPLINARY_STATUSES).optional(),
  chargeSheetText: z.string().trim().max(5000).optional().nullable(),
  employeeResponse: z.string().trim().max(5000).optional().nullable(),
  unionOpinion: z.string().trim().max(3000).optional().nullable(),
  decisionText: z.string().trim().max(4000).optional().nullable(),
  sanctionType: z.enum(DISCIPLINARY_SANCTIONS).optional(),
  suspensionDays: z.number().int().min(0).max(60).optional(),
  fineDays: z.number().int().min(0).max(60).optional(),
});

export const createTerminationSchema = z.object({
  employeeId: z.string().uuid(),
  reason: z.enum(TERMINATION_REASONS),
  terminationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  noticeGivenDays: z.number().int().min(0).max(180).default(0),
  unusedLeaveDays: z.number().min(0).max(120).default(0),
  sectorMinWage: z.number().positive().default(10845),
  assetReturnNotes: z.string().trim().max(1000).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

export const createJobOpeningSchema = z.object({
  title: z.string().trim().min(3).max(160),
  departmentId: z.string().uuid().optional().nullable(),
  location: z.string().trim().max(120).default('Maputo'),
  description: z.string().trim().min(10).max(5000),
  isPublic: z.boolean().default(true),
  closesAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

export const createJobApplicationSchema = z.object({
  candidateName: z.string().trim().min(3).max(160),
  candidateEmail: z.string().trim().email().max(180),
  candidatePhone: z.string().trim().max(40).optional().nullable(),
  coverNote: z.string().trim().max(3000).optional().nullable(),
  consentAccepted: z.literal(true, {
    message: 'É obrigatório aceitar o consentimento de tratamento de dados para candidatura.',
  }),
});

export const updateApplicationStageSchema = z.object({
  stage: z.enum(APPLICATION_STAGES),
  interviewDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  interviewNotes: z.string().trim().max(3000).optional().nullable(),
});

export const convertCandidateSchema = z.object({
  employeeCode: z.string().trim().min(2).max(40),
  hireDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  baseSalary: z.number().min(0),
  idDocNumber: z.string().trim().min(4).max(40),
  idDocType: z.enum(['bi', 'passaporte', 'dire']).default('bi'),
});

export const createGoalSchema = z.object({
  employeeId: z.string().uuid(),
  title: z.string().trim().min(3).max(180),
  description: z.string().trim().max(2000).optional().nullable(),
  targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  weightPercent: z.number().min(1).max(100).default(100),
});

export const createReviewSchema = z.object({
  employeeId: z.string().uuid(),
  periodLabel: z.string().trim().min(2).max(60),
  score: z.number().min(1).max(5),
  strengths: z.string().trim().max(2000).optional().nullable(),
  improvements: z.string().trim().max(2000).optional().nullable(),
});

export const createTrainingSchema = z.object({
  employeeId: z.string().uuid(),
  title: z.string().trim().min(3).max(180),
  provider: z.string().trim().max(160).optional().nullable(),
  trainingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hours: z.number().positive().max(2000),
  costMzn: z.number().min(0).default(0),
});

export const createHrTaskSchema = z.object({
  employeeId: z.string().uuid().optional().nullable(),
  title: z.string().trim().min(3).max(180),
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

export const createDataUpdateRequestSchema = z.object({
  fieldName: z.enum(['phone', 'address', 'email', 'bank_name', 'dependents_count']),
  requestedValue: z.string().trim().min(1).max(300),
  reason: z.string().trim().max(600).optional().nullable(),
});
