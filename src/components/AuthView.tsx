import { useEffect, useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api.ts';
import { AppLogo } from './AppLogo.tsx';
import { StateBanner } from './ui.tsx';

export function AuthView({
  inviteToken,
  initialError,
  onAuthenticated,
}: {
  inviteToken: string | null;
  initialError?: string | null;
  onAuthenticated: () => void;
}) {
  const initialResetToken = new URLSearchParams(window.location.search).get('token');
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot' | 'reset'>(
    initialResetToken ? 'reset' : inviteToken ? 'signup' : 'signin'
  );
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState(initialResetToken ?? '');
  const [privacyAccepted, setPrivacyAccepted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [info, setInfo] = useState<string | null>(null);

  useEffect(() => {
    if (initialError) {
      setError(initialError);
    }
  }, [initialError]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('token') || params.get('recuperar')) {
      params.delete('token');
      params.delete('recuperar');
      const clean = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${clean ? `?${clean}` : ''}`);
    }
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      if (mode === 'signin') {
        const res = await apiRequest<{ token: string }>('/api/auth/sign-in/email', {
          method: 'POST',
          body: JSON.stringify({ email, password }),
        });
        setAuthToken(res.token);
        onAuthenticated();
      } else if (mode === 'signup') {
        const res = await apiRequest<{ token: string | null; emailVerificationRequired?: boolean }>(
          '/api/auth/sign-up/email',
          {
            method: 'POST',
            body: JSON.stringify({
              name,
              email,
              password,
              privacyAccepted,
              privacyVersion: '1.0',
            }),
          }
        );
        if (res.token) {
          setAuthToken(res.token);
          onAuthenticated();
        } else {
          setInfo(
            'Conta criada. Verifique o seu e-mail para confirmar o endereço antes de iniciar sessão.'
          );
          setMode('signin');
        }
      } else if (mode === 'forgot') {
        const res = await apiRequest<{ ok: boolean; message: string }>(
          '/api/auth/request-password-reset',
          {
            method: 'POST',
            body: JSON.stringify({ email }),
          }
        );
        setInfo(res.message);
      } else {
        const res = await apiRequest<{ ok: boolean; message: string }>(
          '/api/auth/reset-password',
          {
            method: 'POST',
            body: JSON.stringify({ token: resetToken, newPassword: password }),
          }
        );
        setInfo(res.message);
        setPassword('');
        setResetToken('');
        setMode('signin');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro na autenticação.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogle() {
    setError(null);
    setLoading(true);
    try {
      const res = await apiRequest<{ url: string }>('/api/auth/google-url');
      // Navegacao OAuth necessaria apenas para o fluxo externo Google na Neon Auth
      window.location.assign(res.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível iniciar sessão com Google.');
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col justify-center px-4 py-10">
      <div className="w-full max-w-md mx-auto">
        <div className="mb-8 text-center">
          <AppLogo className="w-72 mx-auto" />
          <p className="mt-1.5 text-sm text-slate-600">
            Gestão multi-empresa para PMEs moçambicanas
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-5">
          {inviteToken && (mode === 'signin' || mode === 'signup') && (
            <StateBanner
              tone="info"
              title="Convite detectado"
              message="Crie uma conta ou inicie sessão com o e-mail convidado para aderir à empresa."
            />
          )}

          {(mode === 'signin' || mode === 'signup') ? (
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setMode('signin');
                  setError(null);
                  setPrivacyAccepted(false);
                }}
                className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors min-h-[38px] ${
                  mode === 'signin' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Iniciar sessão
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('signup');
                  setError(null);
                  setPrivacyAccepted(false);
                }}
                className={`flex-1 py-2 text-xs font-semibold rounded-md transition-colors min-h-[38px] ${
                  mode === 'signup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                }`}
              >
                Criar conta
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 pb-1 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">
                {mode === 'forgot' ? 'Recuperar palavra-passe' : 'Definir nova palavra-passe'}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setMode('signin');
                  setError(null);
                  setInfo(null);
                }}
                className="text-xs font-semibold text-brand-700 hover:underline"
              >
                Voltar ao início
              </button>
            </div>
          )}

          {error && <StateBanner tone="error" message={error} onDismiss={() => setError(null)} />}
          {info && <StateBanner tone="success" message={info} onDismiss={() => setInfo(null)} />}

          {(mode === 'signin' || mode === 'signup') && (
            <>
              <button
                type="button"
                onClick={handleGoogle}
                disabled={loading}
                className="w-full flex items-center justify-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors min-h-[44px]"
              >
                Continuar com Google
              </button>

              <div className="relative text-center">
                <div className="border-t border-slate-200" />
                <span className="absolute -top-2.5 left-1/2 -translate-x-1/2 bg-white px-2 text-xs text-slate-400">
                  ou com e-mail
                </span>
              </div>
            </>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <>
                <label className="block text-xs font-medium text-slate-700">
                  Nome completo
                  <input
                    type="text"
                    required
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[44px]"
                    placeholder="Ex.: Ana Chissano"
                  />
                </label>

                <label className="flex items-start gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    required
                    checked={privacyAccepted}
                    onChange={(e) => setPrivacyAccepted(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Li a{' '}
                    <a
                      href="/politica-de-privacidade"
                      target="_blank"
                      rel="noreferrer"
                      className="font-semibold text-brand-700 hover:underline"
                    >
                      Política de Privacidade
                    </a>
                    .
                  </span>
                </label>
              </>
            )}

            {mode !== 'reset' && (
              <label className="block text-xs font-medium text-slate-700">
                E-mail profissional
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[44px]"
                  placeholder="nome@empresa.co.mz"
                />
              </label>
            )}

            {mode === 'reset' && (
              <label className="block text-xs font-medium text-slate-700">
                Token ou código recebido por e-mail
                <input
                  type="text"
                  required
                  value={resetToken}
                  onChange={(e) => setResetToken(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[44px]"
                  placeholder="Cole o código de recuperação"
                />
              </label>
            )}

            {mode !== 'forgot' && (
              <label className="block text-xs font-medium text-slate-700">
                {mode === 'reset' ? 'Nova palavra-passe' : 'Palavra-passe'}
                <input
                  type="password"
                  required
                  minLength={mode === 'signin' ? 6 : 8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[44px]"
                  placeholder={mode === 'signin' ? '••••••••' : 'Mínimo 8 caracteres'}
                />
              </label>
            )}

            {mode === 'signin' && (
              <div className="text-right -mt-2">
                <button
                  type="button"
                  onClick={() => {
                    setMode('forgot');
                    setError(null);
                    setInfo(null);
                  }}
                  className="text-xs font-medium text-brand-700 hover:underline"
                >
                  Esqueci-me da palavra-passe
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full px-4 py-2.5 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 transition-colors disabled:opacity-60 min-h-[44px]"
            >
              {loading
                ? 'A processar...'
                : mode === 'signin'
                ? 'Entrar'
                : mode === 'signup'
                ? 'Criar conta e continuar'
                : mode === 'forgot'
                ? 'Enviar instruções de recuperação'
                : 'Actualizar palavra-passe'}
            </button>

            {mode === 'forgot' && (
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => {
                    setMode('reset');
                    setError(null);
                  }}
                  className="text-xs text-slate-600 hover:text-brand-700 hover:underline"
                >
                  Já tenho um código de recuperação
                </button>
              </div>
            )}
          </form>

          <p className="flex items-center justify-center gap-1.5 text-xs text-slate-500 pt-1">
            <ShieldCheck className="w-3.5 h-3.5 text-brand-700" aria-hidden="true" />
            Sessão protegida · Dados isolados por empresa
          </p>

          <footer className="text-center text-xs text-slate-500">
            <a href="/politica-de-privacidade" className="font-medium text-brand-700 hover:underline">
              Política de Privacidade
            </a>
            {' · '}Versão 1.0
          </footer>
        </div>
      </div>
    </div>
  );
}
