import { useState, type FormEvent } from 'react';
import {
  ISPC_ACTIVITY_LABELS,
  MOZAMBIQUE_PROVINCES,
  type AccountingStandard,
  type IspcActivityType,
  type TaxRegime,
} from '../../shared/constants.ts';
import { apiRequest } from '../lib/api.ts';
import { StateBanner } from './ui.tsx';

export function OnboardingWizard({
  userEmail,
  userName,
  initialInviteToken,
  onComplete,
  onSignOut,
}: {
  userEmail: string;
  userName?: string | null;
  initialInviteToken: string | null;
  onComplete: () => void;
  onSignOut: () => void;
}) {
  const [mode, setMode] = useState<'create' | 'invite'>(initialInviteToken ? 'invite' : 'create');
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Criar empresa
  const [adminFullName, setAdminFullName] = useState(userName ?? '');
  const [name, setName] = useState('');
  const [legalName, setLegalName] = useState('');
  const [nuit, setNuit] = useState('');
  const [nuel, setNuel] = useState('');
  const [sectorCode, setSectorCode] = useState('servicos');
  const [address, setAddress] = useState('');
  const [province, setProvince] = useState<string>('Maputo Cidade');
  const [city, setCity] = useState('Maputo');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState(userEmail);
  const [taxRegime, setTaxRegime] = useState<TaxRegime>('geral');
  const [ispcActivity, setIspcActivity] = useState<IspcActivityType>('comercio_industria_agraria');
  const [ispcStartDate, setIspcStartDate] = useState('');
  const [accountingStandard, setAccountingStandard] = useState<AccountingStandard>('pgc_pe');

  // Aceitar convite
  const [inviteToken, setInviteToken] = useState(initialInviteToken ?? '');
  const [inviteFullName, setInviteFullName] = useState(userName ?? '');

  async function handleCreateCompany(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await apiRequest('/api/onboarding/company', {
        method: 'POST',
        body: JSON.stringify({
          admin_full_name: adminFullName || userEmail.split('@')[0],
          name,
          legal_name: legalName || null,
          nuit,
          nuel: nuel || null,
          sector_code: sectorCode,
          address: address || null,
          province,
          city: city || null,
          phone: phone || null,
          email: email || null,
          tax_regime: taxRegime,
          ispc_activity_type: taxRegime === 'ispc' ? ispcActivity : null,
          ispc_start_date: taxRegime === 'ispc' && ispcStartDate ? ispcStartDate : null,
          accounting_standard: accountingStandard,
        }),
      });
      onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível registar a empresa.');
    } finally {
      setLoading(false);
    }
  }

  async function handleAcceptInvite(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      await apiRequest('/api/onboarding/accept-invite', {
        method: 'POST',
        body: JSON.stringify({ token: inviteToken, full_name: inviteFullName }),
      });
      onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Convite inválido ou expirado.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 px-4 py-10">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
              Assistente inicial
            </h1>
            <p className="text-sm text-slate-600">
              Sessão iniciada como <span className="font-medium text-slate-900">{userEmail}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onSignOut}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
          >
            Terminar sessão
          </button>
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setMode('create')}
            className={`px-4 py-2 text-xs font-semibold rounded-md min-h-[38px] ${
              mode === 'create' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Registar a minha empresa
          </button>
          <button
            type="button"
            onClick={() => setMode('invite')}
            className={`px-4 py-2 text-xs font-semibold rounded-md min-h-[38px] ${
              mode === 'invite' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            Tenho um código de convite
          </button>
        </div>

        {error && <StateBanner tone="error" message={error} onDismiss={() => setError(null)} />}

        {mode === 'create' ? (
          <form onSubmit={handleCreateCompany} className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
            <div className="flex items-center gap-3 text-xs text-slate-500 border-b border-slate-100 pb-3">
              <span className={step === 1 ? 'font-semibold text-brand-700' : ''}>1. Identificação</span>
              <span aria-hidden="true">·</span>
              <span className={step === 2 ? 'font-semibold text-brand-700' : ''}>2. Regime e Referencial</span>
              <span aria-hidden="true">·</span>
              <span className={step === 3 ? 'font-semibold text-brand-700' : ''}>3. Confirmação</span>
            </div>

            {step === 1 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
                  Seu nome completo (Admin da empresa)
                  <input
                    type="text"
                    required
                    value={adminFullName}
                    onChange={(e) => setAdminFullName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Nome comercial
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Denominação social (opcional)
                  <input
                    type="text"
                    value={legalName}
                    onChange={(e) => setLegalName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  NUIT (9 dígitos)
                  <input
                    type="text"
                    required
                    pattern="\d{9}"
                    maxLength={9}
                    value={nuit}
                    onChange={(e) => setNuit(e.target.value.replace(/\D/g, ''))}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[42px]"
                    placeholder="400000000"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  NUEL (opcional)
                  <input
                    type="text"
                    value={nuel}
                    onChange={(e) => setNuel(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Província
                  <select
                    value={province}
                    onChange={(e) => setProvince(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  >
                    {MOZAMBIQUE_PROVINCES.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Cidade / Distrito
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700 sm:col-span-2">
                  Endereço fiscal
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Telefone
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  E-mail da empresa
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
              </div>
            )}

            {step === 2 && (
              <div className="space-y-4">
                <label className="block text-xs font-medium text-slate-700">
                  Sector de actividade principal
                  <select
                    value={sectorCode}
                    onChange={(e) => setSectorCode(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  >
                    <option value="servicos">Serviços</option>
                    <option value="comercio">Comércio</option>
                    <option value="industria">Indústria Transformadora</option>
                    <option value="construcao">Construção</option>
                    <option value="agricultura">Agricultura</option>
                    <option value="pesca">Pesca</option>
                    <option value="minas">Indústria Extractiva / Minas</option>
                    <option value="energia_agua">Energia e Água</option>
                    <option value="bancos">Banca e Finanças</option>
                  </select>
                </label>

                <label className="block text-xs font-medium text-slate-700">
                  Regime fiscal
                  <select
                    value={taxRegime}
                    onChange={(e) => setTaxRegime(e.target.value as TaxRegime)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  >
                    <option value="geral">Regime Geral (IVA + IRPC)</option>
                    <option value="ispc">ISPC (Imposto Simplificado para Pequenos Contribuintes)</option>
                  </select>
                </label>

                {taxRegime === 'ispc' && (
                  <>
                    <label className="block text-xs font-medium text-slate-700">
                      Tipo de actividade ISPC (Lei 9/2025)
                      <select
                        value={ispcActivity}
                        onChange={(e) => setIspcActivity(e.target.value as IspcActivityType)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                      >
                        {Object.entries(ISPC_ACTIVITY_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-xs font-medium text-slate-700">
                      Data de início no ISPC (relevante para o limite de 5 anos em profissões liberais)
                      <input
                        type="date"
                        value={ispcStartDate}
                        onChange={(e) => setIspcStartDate(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                      />
                    </label>
                  </>
                )}

                <label className="block text-xs font-medium text-slate-700">
                  Referencial contabilístico
                  <select
                    value={accountingStandard}
                    onChange={(e) => setAccountingStandard(e.target.value as AccountingStandard)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  >
                    <option value="pgc_pe">PGC-PE (Pequenas Entidades)</option>
                    <option value="pgc_nirf">PGC-NIRF (Normas Internacionais)</option>
                  </select>
                </label>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-4 text-sm">
                <p className="text-slate-600">
                  Confirme os dados principais antes de criar a empresa. Será automaticamente criado o estabelecimento <strong>SEDE</strong> e o seu perfil de <strong>Admin</strong> com isolamento estrito por empresa (<span className="font-mono">FORCE RLS</span>).
                </p>
                <dl className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  <div className="flex justify-between px-4 py-2.5"><dt className="text-slate-500">Empresa</dt><dd className="font-medium text-slate-900">{name || '—'}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt className="text-slate-500">NUIT</dt><dd className="font-mono text-slate-900">{nuit || '—'}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt className="text-slate-500">Regime</dt><dd className="font-medium text-slate-900">{taxRegime === 'ispc' ? 'ISPC' : 'Geral (IVA + IRPC)'}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt className="text-slate-500">Referencial</dt><dd className="font-medium text-slate-900">{accountingStandard.toUpperCase()}</dd></div>
                  <div className="flex justify-between px-4 py-2.5"><dt className="text-slate-500">Moeda / Fuso</dt><dd className="font-mono text-slate-900">MZN · Africa/Maputo</dd></div>
                </dl>
              </div>
            )}

            <div className="flex items-center justify-between pt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setStep((s) => Math.max(1, s - 1))}
                disabled={step === 1}
                className="px-4 py-2 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-40 min-h-[42px]"
              >
                Anterior
              </button>
              {step < 3 ? (
                <button
                  type="button"
                  onClick={() => {
                    if (step === 1 && (!name.trim() || !/^\d{9}$/.test(nuit))) {
                      setError('Informe o nome comercial e um NUIT válido de 9 dígitos.');
                      return;
                    }
                    setError(null);
                    setStep((s) => s + 1);
                  }}
                  className="px-5 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[42px]"
                >
                  Seguinte
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={loading}
                  className="px-5 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-60 min-h-[42px]"
                >
                  {loading ? 'A criar empresa...' : 'Criar empresa e entrar'}
                </button>
              )}
            </div>
          </form>
        ) : (
          <form onSubmit={handleAcceptInvite} className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <label className="block text-xs font-medium text-slate-700">
              Seu nome completo
              <input
                type="text"
                required
                value={inviteFullName}
                onChange={(e) => setInviteFullName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
              />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Token de convite
              <input
                type="text"
                required
                value={inviteToken}
                onChange={(e) => setInviteToken(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[42px]"
                placeholder="Cole o token recebido do administrador"
              />
            </label>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-60 min-h-[42px]"
            >
              {loading ? 'A validar...' : 'Aceitar convite'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
