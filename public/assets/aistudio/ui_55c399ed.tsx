import type { ReactNode } from 'react';
import { X, AlertCircle, CheckCircle2, Info, Calculator, HelpCircle } from 'lucide-react';
import type { CalculationExplanation } from '../../shared/types.ts';

export function StateBanner({
  tone,
  title,
  message,
  onDismiss,
}: {
  tone: 'error' | 'success' | 'warning' | 'info';
  title?: string;
  message: string;
  onDismiss?: () => void;
}) {
  const styles = {
    error: 'bg-red-50 border-red-200 text-red-900',
    success: 'bg-emerald-50 border-emerald-200 text-emerald-900',
    warning: 'bg-amber-50 border-amber-200 text-amber-900',
    info: 'bg-slate-100 border-slate-200 text-slate-800',
  }[tone];

  const Icon =
    tone === 'error'
      ? AlertCircle
      : tone === 'success'
      ? CheckCircle2
      : Info;

  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={`flex items-start justify-between gap-3 rounded-lg border px-4 py-3 text-sm ${styles}`}
    >
      <div className="flex items-start gap-2.5 min-w-0">
        <Icon className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
        <div className="min-w-0">
          {title && <p className="font-semibold">{title}</p>}
          <p className={title ? 'mt-0.5 text-xs leading-relaxed opacity-90' : ''}>{message}</p>
        </div>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          className="p-1 rounded hover:bg-black/5 shrink-0"
          aria-label="Fechar mensagem"
        >
          <X className="w-4 h-4" />
        </button>
      )}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
      <p className="text-sm font-semibold text-slate-900">{title}</p>
      <p className="mt-1.5 text-sm text-slate-600 max-w-md mx-auto">{description}</p>
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export function LoadingRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2.5" aria-label="A carregar...">
      {Array.from({ length: rows }).map((_, i) => (
        <div
          key={i}
          className="h-11 w-full animate-pulse rounded-md bg-slate-200/70"
        />
      ))}
    </div>
  );
}

export function SectionHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3 pb-4 border-b border-slate-200">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-slate-900">{title}</h2>
        {subtitle && <p className="mt-1 text-sm text-slate-600">{subtitle}</p>}
      </div>
      {action && <div className="flex items-center gap-2 shrink-0">{action}</div>}
    </div>
  );
}

export function CalculationModal({
  explanation,
  onClose,
}: {
  explanation: CalculationExplanation | null;
  onClose: () => void;
}) {
  if (!explanation) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="calc-modal-title"
    >
      <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <Calculator className="w-4 h-4 text-brand-700" aria-hidden="true" />
            <h3 id="calc-modal-title" className="text-base font-semibold text-slate-900">
              Como foi calculado?
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100"
            aria-label="Fechar explicação"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 max-h-[75vh] overflow-y-auto text-sm">
          <div>
            <p className="font-semibold text-slate-900">{explanation.title}</p>
            <p className="mt-1 text-xs text-slate-600">
              Base legal: {explanation.legalBasis} · Estado:{' '}
              <span
                className={
                  explanation.verificationStatus === 'confirmado'
                    ? 'font-semibold text-emerald-700'
                    : 'font-semibold text-amber-700'
                }
              >
                {explanation.verificationStatus === 'confirmado' ? 'Confirmado' : 'Por confirmar'}
              </span>
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
            <p className="text-xs font-medium text-slate-500">Fórmula aplicada</p>
            <p className="mt-1 font-mono text-xs text-slate-900 break-words">{explanation.formula}</p>
          </div>

          <div>
            <p className="text-xs font-semibold text-slate-700 mb-2">Valores de entrada</p>
            <dl className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {explanation.inputs.map((item, idx) => (
                <div key={idx} className="flex items-center justify-between gap-4 px-3.5 py-2.5">
                  <dt className="text-slate-600">{item.label}</dt>
                  <dd className="font-mono tabular-nums text-slate-900 text-right">{item.value}</dd>
                </div>
              ))}
            </dl>
          </div>

          <div>
            <p className="text-xs font-semibold text-slate-700 mb-2">Passo a passo</p>
            <ol className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {explanation.steps.map((step, idx) => (
                <li key={idx} className="flex items-start justify-between gap-4 px-3.5 py-2.5">
                  <div>
                    <p className="font-medium text-slate-900">{step.label}</p>
                    <p className="text-xs text-slate-600">{step.detail}</p>
                  </div>
                  <span className="font-mono tabular-nums text-slate-900 whitespace-nowrap shrink-0">
                    {step.value}
                  </span>
                </li>
              ))}
            </ol>
          </div>

          <div className="flex items-center justify-between gap-4 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3">
            <span className="font-semibold text-slate-900">{explanation.result.label}</span>
            <span className="font-mono tabular-nums text-base font-semibold text-brand-800">
              {explanation.result.value}
            </span>
          </div>

          {explanation.notes && explanation.notes.length > 0 && (
            <ul className="space-y-1 text-xs text-slate-600 list-disc pl-4">
              {explanation.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          )}
        </div>

        <div className="flex justify-end px-6 py-3 border-t border-slate-200 bg-slate-50">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-white bg-brand-700 rounded-lg hover:bg-brand-800 transition-colors min-h-[40px]"
          >
            Fechar
          </button>
        </div>
      </div>
    </div>
  );
}

export function HelpDrawer({
  open,
  title,
  items,
  onClose,
}: {
  open: boolean;
  title: string;
  items: Array<{ q: string; a: string }>;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/30" role="dialog" aria-modal="true">
      <div className="w-full max-w-md bg-white h-full border-l border-slate-200 flex flex-col shadow-xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-brand-700" aria-hidden="true" />
            <h3 className="font-semibold text-slate-900">Ajuda — {title}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
            aria-label="Fechar ajuda"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 space-y-5 overflow-y-auto flex-1 text-sm">
          {items.map((item, idx) => (
            <div key={idx} className="pb-4 border-b border-slate-100 last:border-b-0">
              <p className="font-semibold text-slate-900">{item.q}</p>
              <p className="mt-1 text-slate-600 leading-relaxed">{item.a}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
