import { ATTENDANCE_STATUSES, type AttendanceStatus } from './hrSchemas.ts';

const NON_WORKING_STATUSES = new Set<AttendanceStatus>([
  'falta_justificada',
  'falta_injustificada',
  'ferias',
  'licenca',
  'feriado',
  'folga',
]);

export function isNonWorkingAttendanceStatus(status: string): boolean {
  return NON_WORKING_STATUSES.has(status as AttendanceStatus);
}

function parseHhMmToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (!Number.isFinite(hh) || !Number.isFinite(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return hh * 60 + mm;
}

/**
 * Calcula horas trabalhadas e horas nocturnas (20h00–06h00, Lei n.º 13/2023 de Moçambique)
 * entre uma hora de entrada e uma hora de saída no formato HH:mm.
 * Suporta turnos nocturnos que atravessam a meia-noite.
 */
export function calculateWorkedAndNightHours(
  checkIn: string | null | undefined,
  checkOut: string | null | undefined,
  breakMinutes = 0
): { workedHours: number; nightHours: number } | null {
  const startMin = parseHhMmToMinutes(checkIn);
  const endRaw = parseHhMmToMinutes(checkOut);
  if (startMin === null || endRaw === null) return null;

  let endMin = endRaw;
  if (endMin <= startMin) {
    // Turno atravessa meia-noite (ex.: 22:00 -> 06:00)
    endMin += 24 * 60;
  }

  const rawDurationMin = endMin - startMin;
  if (rawDurationMin <= 0 || rawDurationMin > 24 * 60) return null;

  const effectiveBreak = Math.max(0, Math.min(breakMinutes, rawDurationMin));
  const workedMinutes = Math.max(0, rawDurationMin - effectiveBreak);

  // Intervalos nocturnos (em minutos desde 00:00 do dia de entrada):
  // [0, 360) => 00:00-06:00
  // [1200, 1800) => 20:00-06:00 do dia seguinte
  // [2640, 2880) => 20:00-24:00 do dia seguinte (segurança)
  const nightWindows: Array<[number, number]> = [
    [0, 6 * 60],
    [20 * 60, 30 * 60],
    [44 * 60, 48 * 60],
  ];

  let nightMinutes = 0;
  for (const [wStart, wEnd] of nightWindows) {
    const overlapStart = Math.max(startMin, wStart);
    const overlapEnd = Math.min(endMin, wEnd);
    if (overlapEnd > overlapStart) {
      nightMinutes += overlapEnd - overlapStart;
    }
  }

  // Se houve pausa e o turno é totalmente nocturno, descontar proporcionalmente
  if (effectiveBreak > 0 && rawDurationMin > 0 && nightMinutes > 0) {
    const ratio = nightMinutes / rawDurationMin;
    nightMinutes = Math.max(0, nightMinutes - effectiveBreak * ratio);
  }

  const round2 = (n: number) => Math.round(n * 100) / 100;
  return {
    workedHours: round2(workedMinutes / 60),
    nightHours: round2(nightMinutes / 60),
  };
}

/**
 * Converte valores de célula Excel/CSV para data ISO (AAAA-MM-DD).
 * Aceita Date, serial Excel (ex.: 46388), AAAA-MM-DD, AAAA-MM-DD HH:mm:ss e DD/MM/AAAA.
 */
export function normalizeAttendanceDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const y = raw.getUTCFullYear();
    const m = String(raw.getUTCMonth() + 1).padStart(2, '0');
    const d = String(raw.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 20000 && raw < 80000) {
    // Epoch Excel (1899-12-30 UTC)
    const ms = Math.round((raw - 25569) * 86400 * 1000);
    const dt = new Date(ms);
    if (!Number.isNaN(dt.getTime())) {
      const y = dt.getUTCFullYear();
      const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
      const d = String(dt.getUTCDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }

  // ExcelJS pode devolver objectos { text } ou { result }
  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { text?: unknown; result?: unknown };
    if (obj.result !== undefined) return normalizeAttendanceDate(obj.result);
    if (obj.text !== undefined) return normalizeAttendanceDate(obj.text);
  }

  const s = String(raw).trim();
  if (!s) return null;

  const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const candidate = `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
    const dt = new Date(`${candidate}T00:00:00Z`);
    if (!Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === candidate) {
      return candidate;
    }
    return null;
  }

  const mzMatch = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (mzMatch) {
    const d = mzMatch[1].padStart(2, '0');
    const m = mzMatch[2].padStart(2, '0');
    const y = mzMatch[3];
    const candidate = `${y}-${m}-${d}`;
    const dt = new Date(`${candidate}T00:00:00Z`);
    if (!Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === candidate) {
      return candidate;
    }
    return null;
  }

  return null;
}

/**
 * Converte valores de célula Excel/CSV para hora HH:mm.
 */
export function normalizeAttendanceTime(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;

  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const h = String(raw.getUTCHours()).padStart(2, '0');
    const m = String(raw.getUTCMinutes()).padStart(2, '0');
    return `${h}:${m}`;
  }

  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw < 1) {
    const totalMinutes = Math.round(raw * 24 * 60);
    const h = String(Math.floor(totalMinutes / 60) % 24).padStart(2, '0');
    const m = String(totalMinutes % 60).padStart(2, '0');
    return `${h}:${m}`;
  }

  if (typeof raw === 'object' && raw !== null) {
    const obj = raw as { text?: unknown; result?: unknown };
    if (obj.result !== undefined) return normalizeAttendanceTime(obj.result);
    if (obj.text !== undefined) return normalizeAttendanceTime(obj.text);
  }

  const s = String(raw).trim();
  if (!s) return null;

  const dateTimeMatch = s.match(/\d{4}-\d{2}-\d{2}[ T](\d{1,2}):(\d{2})/);
  if (dateTimeMatch) {
    const h = Number(dateTimeMatch[1]);
    const m = Number(dateTimeMatch[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
  }

  const hhmmMatch = s.match(/^(\d{1,2}):(\d{2})/);
  if (hhmmMatch) {
    const h = Number(hhmmMatch[1]);
    const m = Number(hhmmMatch[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) {
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    }
  }

  return null;
}

const STATUS_ALIASES: Record<string, AttendanceStatus> = {
  presente: 'presente',
  p: 'presente',
  ok: 'presente',
  trabalho: 'presente',
  falta_justificada: 'falta_justificada',
  'falta justificada': 'falta_justificada',
  fj: 'falta_justificada',
  justificada: 'falta_justificada',
  falta_injustificada: 'falta_injustificada',
  'falta injustificada': 'falta_injustificada',
  falta: 'falta_injustificada',
  fi: 'falta_injustificada',
  injustificada: 'falta_injustificada',
  ausente: 'falta_injustificada',
  atraso: 'atraso',
  atrasado: 'atraso',
  a: 'atraso',
  ferias: 'ferias',
  licenca: 'licenca',
  feriado: 'feriado',
  folga: 'folga',
  descanso: 'folga',
};

export function normalizeAttendanceStatus(raw: unknown): AttendanceStatus | null {
  const s = String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
  if (!s) return 'presente';
  if ((ATTENDANCE_STATUSES as readonly string[]).includes(s)) return s as AttendanceStatus;
  return STATUS_ALIASES[s] ?? null;
}

export interface ParsedZktecoPunch {
  devicePin: string;
  punchTimeLocal: string; // YYYY-MM-DD HH:mm:ss
  workDate: string; // YYYY-MM-DD
  timeHhMm: string; // HH:mm
  punchStatus: number;
  verifyMode: number;
  rawLine: string;
}

/**
 * Faz parse do corpo ATTLOG enviado por terminais biométricos ZKTeco via protocolo ADMS / iClock.
 * Formato típico por linha (tab-separated):
 *   PIN\tYYYY-MM-DD HH:mm:ss\tStatus\tVerify\tWorkCode\tReserved1\tReserved2
 */
export function parseZktecoAttlog(body: string): ParsedZktecoPunch[] {
  const results: ParsedZktecoPunch[] = [];
  if (!body) return results;

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.length > 500) continue;

    // Suporta separador tab (padrão ADMS) ou múltiplos espaços
    const parts = line.includes('\t') ? line.split('\t') : line.split(/\s{2,}/);
    if (parts.length < 2) continue;

    const devicePin = (parts[0] ?? '').trim();
    const timestampRaw = (parts[1] ?? '').trim();
    if (!devicePin || devicePin.length > 32 || !/^[A-Za-z0-9._-]+$/.test(devicePin)) continue;

    const tsMatch = timestampRaw.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/);
    if (!tsMatch) continue;

    const workDate = tsMatch[1];
    const timeHhMm = tsMatch[2];
    const seconds = tsMatch[3] ?? '00';
    const dtCheck = new Date(`${workDate}T${timeHhMm}:${seconds}Z`);
    if (Number.isNaN(dtCheck.getTime())) continue;

    const punchStatus = Number.parseInt((parts[2] ?? '0').trim(), 10);
    const verifyMode = Number.parseInt((parts[3] ?? '0').trim(), 10);

    results.push({
      devicePin,
      punchTimeLocal: `${workDate} ${timeHhMm}:${seconds}`,
      workDate,
      timeHhMm,
      punchStatus: Number.isFinite(punchStatus) ? punchStatus : 0,
      verifyMode: Number.isFinite(verifyMode) ? verifyMode : 0,
      rawLine: line.slice(0, 300),
    });
  }

  return results;
}

export function escapeXml(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export interface AtMonthlyInvoiceItem {
  docNumber: string;
  docType: string;
  issueDate: string;
  customerName: string;
  customerNuit: string | null;
  subtotal: number;
  taxTotal: number;
  grandTotal: number;
  currency: string;
  status: string;
}

export interface AtMonthlyExportPayload {
  companyName: string;
  companyNuit: string;
  taxRegime: string;
  month: string; // YYYY-MM
  generatedAtIso: string;
  invoices: AtMonthlyInvoiceItem[];
}

/**
 * Gera ficheiro XML para carregamento mensal no portal e-Declaração da AT
 * (Aviso n.º 40/AT/DGI/2025 — comunicação mensal de facturas electrónicas).
 */
export function buildAtMonthlyXml(payload: AtMonthlyExportPayload): string {
  const fmt = (n: number) => (Math.round(n * 100) / 100).toFixed(2);
  let totalNet = 0;
  let totalVat = 0;
  let totalGross = 0;

  const docLines = payload.invoices.map((inv) => {
    const sign = inv.docType === 'nota_credito' ? -1 : 1;
    totalNet += sign * inv.subtotal;
    totalVat += sign * inv.taxTotal;
    totalGross += sign * inv.grandTotal;
    return [
      '    <Documento>',
      `      <Numero>${escapeXml(inv.docNumber)}</Numero>`,
      `      <Tipo>${escapeXml(inv.docType)}</Tipo>`,
      `      <DataEmissao>${escapeXml(inv.issueDate)}</DataEmissao>`,
      `      <Estado>${escapeXml(inv.status)}</Estado>`,
      `      <ClienteNome>${escapeXml(inv.customerName)}</ClienteNome>`,
      `      <ClienteNUIT>${escapeXml(inv.customerNuit ?? '')}</ClienteNUIT>`,
      `      <Moeda>${escapeXml(inv.currency)}</Moeda>`,
      `      <BaseTributavel>${fmt(inv.subtotal)}</BaseTributavel>`,
      `      <IVA>${fmt(inv.taxTotal)}</IVA>`,
      `      <Total>${fmt(inv.grandTotal)}</Total>`,
      '    </Documento>',
    ].join('\n');
  });

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ComunicacaoMensalFacturas referencia="Aviso-40-AT-DGI-2025" sistema="OST-Business360">',
    '  <Cabecalho>',
    `    <Empresa>${escapeXml(payload.companyName)}</Empresa>`,
    `    <NUIT>${escapeXml(payload.companyNuit)}</NUIT>`,
    `    <RegimeFiscal>${escapeXml(payload.taxRegime)}</RegimeFiscal>`,
    `    <Periodo>${escapeXml(payload.month)}</Periodo>`,
    `    <DataGeracao>${escapeXml(payload.generatedAtIso)}</DataGeracao>`,
    `    <TotalDocumentos>${payload.invoices.length}</TotalDocumentos>`,
    `    <TotalBaseTributavel>${fmt(totalNet)}</TotalBaseTributavel>`,
    `    <TotalIVA>${fmt(totalVat)}</TotalIVA>`,
    `    <TotalBruto>${fmt(totalGross)}</TotalBruto>`,
    '  </Cabecalho>',
    '  <Documentos>',
    ...docLines,
    '  </Documentos>',
    '</ComunicacaoMensalFacturas>',
    '',
  ].join('\n');
}
