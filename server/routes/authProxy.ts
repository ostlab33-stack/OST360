import { createPublicKey, verify, type JsonWebKey } from 'node:crypto';
import { Router } from 'express';
import {
  authForgotPasswordSchema,
  authResetPasswordSchema,
  authSignInSchema,
  authSignUpSchema,
} from '../../shared/schemas.ts';
import { getPool } from '../db.ts';

const router = Router();

interface RawBodyRequest {
  rawBody?: Buffer;
}

interface NeonWebhookPayload {
  event_type?: string;
  event_data?: {
    otp_code?: string;
    otp_type?: string;
    link_type?: string;
    link_url?: string;
  };
  user?: {
    email?: string;
  };
}

async function verifyNeonWebhook(req: RawBodyRequest & {
  headers: Record<string, string | string[] | undefined>;
}): Promise<NeonWebhookPayload> {
  const rawBody = req.rawBody;
  const signature = typeof req.headers['neon-better-auth-signature'] === 'string'
    ? req.headers['neon-better-auth-signature']
    : '';
  const kid = typeof req.headers['neon-better-auth-signature-kid'] === 'string'
    ? req.headers['neon-better-auth-signature-kid']
    : '';
  const timestamp = typeof req.headers['neon-better-auth-timestamp'] === 'string'
    ? req.headers['neon-better-auth-timestamp']
    : '';

  if (!rawBody || !signature || !kid || !timestamp) {
    throw new Error('Webhook Neon Auth inválido.');
  }

  const timestampMs = Number(timestamp);
  if (!Number.isFinite(timestampMs) || Math.abs(Date.now() - timestampMs) > 5 * 60 * 1000) {
    throw new Error('Webhook Neon Auth expirado.');
  }

  const authBaseUrl = getAuthBaseUrl();
  if (!authBaseUrl) {
    throw new Error('Neon Auth não configurado.');
  }
  const jwksUrl = `${authBaseUrl}/.well-known/jwks.json`;
  const jwksResponse = await fetch(jwksUrl);
  if (!jwksResponse.ok) {
    throw new Error('Não foi possível validar a assinatura do webhook.');
  }
  const jwks = await jwksResponse.json() as { keys?: Array<Record<string, unknown>> };
  const jwk = jwks.keys?.find((key) => key.kid === kid);
  if (!jwk) {
    throw new Error('Chave de assinatura do webhook não encontrada.');
  }

  const signatureParts = signature.split('.');
  if (signatureParts.length !== 3 || signatureParts[1] !== '') {
    throw new Error('Formato da assinatura do webhook inválido.');
  }
  const payloadB64 = rawBody.toString('base64url');
  const signaturePayload = `${timestamp}.${payloadB64}`;
  const signingInput = `${signatureParts[0]}.${Buffer.from(signaturePayload).toString('base64url')}`;
  const valid = verify(
    null,
    Buffer.from(signingInput),
    createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' }),
    Buffer.from(signatureParts[2], 'base64url')
  );
  if (!valid) {
    throw new Error('Assinatura do webhook Neon Auth inválida.');
  }

  return JSON.parse(rawBody.toString('utf8')) as NeonWebhookPayload;
}

async function sendResendEmail(
  to: string,
  subject: string,
  html: string
): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.RESEND_FROM_EMAIL?.trim();
  if (!apiKey || !from) {
    throw new Error('Resend não configurado.');
  }

  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from, to, subject, html }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`Resend recusou o envio (${response.status}): ${detail}`);
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function validateSafeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export const emailWebhookRouter = Router();

emailWebhookRouter.post('/', async (req, res) => {
  try {
    const payload = await verifyNeonWebhook(req as RawBodyRequest & {
      headers: Record<string, string | string[] | undefined>;
    });
    const email = payload.user?.email?.trim();
    if (!email) {
      return res.status(400).json({ error: 'E-mail ausente no webhook.' });
    }

    if (payload.event_type === 'send.otp') {
      const code = payload.event_data?.otp_code?.trim();
      if (!code) {
        return res.status(400).json({ error: 'Código OTP ausente.' });
      }
      const otpType = payload.event_data?.otp_type ?? 'email-verification';
      const subject =
        otpType === 'forget-password'
          ? 'Recuperação de palavra-passe - OST Business360'
          : otpType === 'sign-in'
            ? 'Código de início de sessão - OST Business360'
            : 'Código de verificação - OST Business360';
      await sendResendEmail(
        email,
        subject,
        `<div style="font-family:Arial,sans-serif;color:#0f172a"><h1>OST Business360</h1><p>Use o código abaixo:</p><p style="font-size:32px;font-weight:bold;letter-spacing:6px">${escapeHtml(code)}</p><p>Este código expira em breve.</p></div>`
      );
    } else if (payload.event_type === 'send.magic_link') {
      const rawLink = payload.event_data?.link_url?.trim();
      const safeLink = rawLink ? validateSafeHttpUrl(rawLink) : null;
      if (!safeLink) {
        return res.status(400).json({ error: 'Link de autenticação ausente ou inválido.' });
      }
      const linkType = payload.event_data?.link_type ?? 'email-verification';
      const subject =
        linkType === 'forget-password'
          ? 'Recuperação de palavra-passe - OST Business360'
          : linkType === 'sign-in'
            ? 'Início de sessão - OST Business360'
            : 'Verifique o seu e-mail - OST Business360';
      await sendResendEmail(
        email,
        subject,
        `<div style="font-family:Arial,sans-serif;color:#0f172a"><h1>OST Business360</h1><p>Abra o link abaixo para continuar:</p><p><a href="${escapeHtml(safeLink)}" style="color:#0f5c4d;font-weight:bold">Continuar</a></p><p>Se não pediu esta mensagem, ignore-a.</p></div>`
      );
    } else {
      return res.status(400).json({ error: 'Evento de autenticação não suportado.' });
    }

    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error('Erro no webhook de email Neon Auth:', err);
    return res.status(401).json({ error: 'Mensagem de autenticação inválida.' });
  }
});

function getAuthBaseUrl(): string | null {
  const raw = process.env.NEON_AUTH_BASE_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, '');
}

function getValidatedAuthTarget(endpoint: string): URL | null {
  const base = getAuthBaseUrl();
  if (!base) return null;
  const parsed = new URL(`${base}${endpoint}`);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }
  return parsed;
}

function resolveRequestOrigin(req: {
  protocol: string;
  get: (name: string) => string | undefined;
  headers: Record<string, string | string[] | undefined>;
}): string {
  // Prioriza APP_URL (dominio oficial configurado no Trusted Domains da Neon, ex.: Vercel)
  const configured = process.env.APP_URL?.trim().replace(/\/+$/, '');
  if (configured) {
    try {
      const parsedConfigured = new URL(configured);
      if (parsedConfigured.protocol === 'https:' || parsedConfigured.protocol === 'http:') {
        return `${parsedConfigured.protocol}//${parsedConfigured.host}`;
      }
    } catch {
      // ignora APP_URL invalido ou placeholder
    }
  }

  const rawHost = String(req.headers['x-forwarded-host'] ?? req.get('host') ?? '')
    .split(',')[0]
    .trim();
  const rawProto = String(req.headers['x-forwarded-proto'] ?? req.protocol ?? 'https')
    .split(',')[0]
    .trim();

  const headerOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().replace(/\/+$/, '') : '';
  if (headerOrigin && rawHost) {
    try {
      const parsedOrigin = new URL(headerOrigin);
      if (
        (parsedOrigin.protocol === 'https:' || parsedOrigin.protocol === 'http:') &&
        parsedOrigin.host.toLowerCase() === rawHost.toLowerCase()
      ) {
        return `${parsedOrigin.protocol}//${parsedOrigin.host}`;
      }
    } catch {
      // ignora Origin malformado
    }
  }

  if (rawHost && !rawHost.startsWith('localhost') && !rawHost.startsWith('127.0.0.1')) {
    const proto = rawProto === 'http' ? 'http' : 'https';
    return `${proto}://${rawHost}`;
  }

  return `${rawProto}://${rawHost}`;
}

/**
 * Proxy seguro para Neon Auth mantendo NEON_AUTH_BASE_URL apenas no servidor.
 * O browser recebe apenas o JWT de acesso (guardado em memoria React, nunca em localStorage).
 */
router.post('/sign-in/email', async (req, res) => {
  const parsed = authSignInSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const target = getValidatedAuthTarget('/sign-in/email');
  if (!target) {
    return res.status(503).json({ error: 'O início de sessão ainda não está configurado.' });
  }
  const origin = resolveRequestOrigin(req);

  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
      },
      body: JSON.stringify(parsed.data),
    });
    const setCookie = upstream.headers.get('set-cookie');
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: (data.message as string) || (data.error as string) || 'Credenciais inválidas.',
      });
    }

    // Trocar sessao por JWT de curta duracao via /token se o upstream nao devolver jwt directamente
    let jwt: string | null =
      typeof data.token === 'string' && data.token.split('.').length === 3
        ? data.token
        : null;

    if (!jwt) {
      const tokenUrl = getValidatedAuthTarget('/token');
      if (tokenUrl) {
        const tokenResp = await fetch(tokenUrl, {
          method: 'GET',
          headers: {
            Origin: origin,
            ...(setCookie ? { Cookie: setCookie } : {}),
            ...(typeof data.token === 'string' ? { Authorization: `Bearer ${data.token}` } : {}),
          },
        });
        const tokenData = (await tokenResp.json().catch(() => ({}))) as Record<string, unknown>;
        if (typeof tokenData.token === 'string') {
          jwt = tokenData.token;
        }
      }
    }

    if (!jwt) {
      return res.status(502).json({
        error: 'Não foi possível concluir o início de sessão. Tente novamente.',
      });
    }

    return res.json({
      token: jwt,
      user: data.user ?? null,
    });
  } catch (err) {
    console.error('Erro no proxy Neon Auth sign-in:', err);
    return res.status(502).json({ error: 'Não foi possível concluir o início de sessão. Tente novamente.' });
  }
});

router.post('/sign-up/email', async (req, res) => {
  const parsed = authSignUpSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const target = getValidatedAuthTarget('/sign-up/email');
  if (!target) {
    return res.status(503).json({ error: 'O início de sessão ainda não está configurado.' });
  }
  const origin = resolveRequestOrigin(req);

  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
      },
      body: JSON.stringify({
        name: parsed.data.name,
        email: parsed.data.email,
        password: parsed.data.password,
      }),
    });
    const setCookie = upstream.headers.get('set-cookie');
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: (data.message as string) || (data.error as string) || 'Não foi possível criar a conta.',
      });
    }

    const userObject =
      data.user && typeof data.user === 'object'
        ? data.user as Record<string, unknown>
        : null;
    const authUserId =
      typeof userObject?.id === 'string'
        ? userObject.id
        : null;

    await getPool().query(
      `INSERT INTO privacy_consents (auth_user_id, email, policy_version, accepted_at)
       VALUES ($1, $2, $3, now())`,
      [authUserId, parsed.data.email, parsed.data.privacyVersion]
    );

    let jwt: string | null =
      typeof data.token === 'string' && data.token.split('.').length === 3
        ? data.token
        : null;

    if (!jwt) {
      const tokenUrl = getValidatedAuthTarget('/token');
      if (tokenUrl) {
        const tokenResp = await fetch(tokenUrl, {
          method: 'GET',
          headers: {
            Origin: origin,
            ...(setCookie ? { Cookie: setCookie } : {}),
            ...(typeof data.token === 'string' ? { Authorization: `Bearer ${data.token}` } : {}),
          },
        });
        const tokenData = (await tokenResp.json().catch(() => ({}))) as Record<string, unknown>;
        if (typeof tokenData.token === 'string') {
          jwt = tokenData.token;
        }
      }
    }

    return res.status(201).json({
      token: jwt,
      user: data.user ?? null,
      emailVerificationRequired: !jwt,
    });
  } catch (err) {
    console.error('Erro no proxy Neon Auth sign-up:', err);
    return res.status(502).json({ error: 'Não foi possível concluir o início de sessão. Tente novamente.' });
  }
});

function forwardSafeCookies(upstream: Response, res: { setHeader: (name: string, val: string[]) => void }) {
  const getSetCookie = (upstream.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawCookies = typeof getSetCookie === 'function' ? getSetCookie.call(upstream.headers) : [];
  const fallback = upstream.headers.get('set-cookie');
  const list = rawCookies.length > 0 ? rawCookies : fallback ? [fallback] : [];
  if (list.length === 0) return;

  // Mantem HttpOnly, Secure, SameSite=None e Partitioned intactos para evitar
  // que o browser descarte __Secure-neon-auth.session_challenge (State integrity check failed).
  const rewritten = list.map((cookie) => cookie.replace(/;\s*Domain=[^;]*/gi, ''));
  res.setHeader('Set-Cookie', rewritten);
}

router.get('/google-url', async (req, res) => {
  const base = getAuthBaseUrl();
  if (!base) {
    return res.status(503).json({ error: 'O início de sessão ainda não está configurado.' });
  }
  const allowedOrigin = resolveRequestOrigin(req);
  const target = getValidatedAuthTarget('/sign-in/social');
  if (!target) {
    return res.status(503).json({ error: 'A ligação de início de sessão é inválida.' });
  }
  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: allowedOrigin,
      },
      body: JSON.stringify({
        provider: 'google',
        callbackURL: allowedOrigin,
      }),
    });
    forwardSafeCookies(upstream, res);
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok || typeof data.url !== 'string') {
      const upstreamDetail =
        (typeof data.message === 'string' && data.message) ||
        (typeof data.error === 'string' && data.error) ||
        (typeof data.code === 'string' && data.code) ||
        `HTTP ${upstream.status}`;
      console.error('Neon Auth Google Sign-In falhou:', upstream.status, upstreamDetail);
      return res.status(502).json({
        error: `O início de sessão com Google não está disponível (${upstreamDetail}). Origem enviada: ${allowedOrigin}. Verifique Trusted Domains e OAuth Google na Neon, ou entre com e-mail e palavra-passe.`,
      });
    }
    return res.json({ url: data.url });
  } catch {
    return res.status(502).json({ error: 'Não foi possível iniciar sessão com Google.' });
  }
});

router.post('/exchange-verifier', async (req, res) => {
  const verifier = typeof req.body?.verifier === 'string' ? req.body.verifier.trim() : '';
  if (!verifier || verifier.length > 1024) {
    return res.status(400).json({ error: 'Verificador de sessão inválido.' });
  }
  const origin = resolveRequestOrigin(req);
  const sessionUrl = getValidatedAuthTarget(`/get-session?neon_auth_session_verifier=${encodeURIComponent(verifier)}`);
  if (!sessionUrl) {
    return res.status(503).json({ error: 'O início de sessão ainda não está configurado.' });
  }
  try {
    const cookieHeader = typeof req.headers.cookie === 'string' ? req.headers.cookie : '';
    const sessionResp = await fetch(sessionUrl, {
      method: 'GET',
      headers: {
        Origin: origin,
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
    });
    const getSetCookie = (sessionResp.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    const rawCookies = typeof getSetCookie === 'function' ? getSetCookie.call(sessionResp.headers) : [];
    const fallbackCookie = sessionResp.headers.get('set-cookie');
    const cookiePairs = (rawCookies.length > 0 ? rawCookies : fallbackCookie ? [fallbackCookie] : [])
      .map((c) => c.split(';')[0].trim())
      .filter(Boolean);
    const mergedCookie = [cookieHeader, ...cookiePairs].filter(Boolean).join('; ');

    const sessionData = (await sessionResp.json().catch(() => ({}))) as Record<string, unknown>;
    if (!sessionResp.ok) {
      const detail =
        (typeof sessionData.message === 'string' && sessionData.message) ||
        (typeof sessionData.error === 'string' && sessionData.error) ||
        `HTTP ${sessionResp.status}`;
      console.error('Neon Auth exchange-verifier falhou:', sessionResp.status, detail);
      return res.status(401).json({
        error: `Não foi possível concluir o início de sessão Google (${detail}). Tente novamente ou use e-mail e palavra-passe.`,
      });
    }

    const sessionObj = (sessionData.session as Record<string, unknown> | undefined) ?? undefined;
    const rawToken =
      (typeof sessionObj?.token === 'string' && sessionObj.token) ||
      (typeof sessionData.token === 'string' && sessionData.token) ||
      null;

    let jwt: string | null = rawToken && rawToken.split('.').length === 3 ? rawToken : null;

    if (!jwt) {
      const tokenUrl = getValidatedAuthTarget('/token');
      if (tokenUrl) {
        const tokenResp = await fetch(tokenUrl, {
          method: 'GET',
          headers: {
            Origin: origin,
            ...(mergedCookie ? { Cookie: mergedCookie } : {}),
            ...(rawToken ? { Authorization: `Bearer ${rawToken}` } : {}),
          },
        });
        const tokenData = (await tokenResp.json().catch(() => ({}))) as Record<string, unknown>;
        if (typeof tokenData.token === 'string') {
          jwt = tokenData.token;
        }
      }
    }

    if (!jwt) {
      return res.status(502).json({
        error: 'Não foi possível concluir o início de sessão com Google. Tente novamente.',
      });
    }

    return res.json({
      token: jwt,
      user: sessionData.user ?? null,
    });
  } catch (err) {
    console.error('Erro ao trocar verificador Neon Auth:', err);
    return res.status(502).json({ error: 'Não foi possível validar o início de sessão com Google.' });
  }
});

router.post('/request-password-reset', async (req, res) => {
  const parsed = authForgotPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Informe um e-mail válido.' });
  }
  const hasResend = Boolean(process.env.RESEND_API_KEY?.trim() && process.env.RESEND_FROM_EMAIL?.trim());
  if (!hasResend) {
    return res.status(503).json({
      error: 'O envio automático de e-mails de recuperação ainda não está configurado neste ambiente. Contacte o administrador da empresa.',
    });
  }
  const origin = resolveRequestOrigin(req);
  const endpoints = ['/request-password-reset', '/forget-password'];
  let configured = false;
  try {
    for (const ep of endpoints) {
      const target = getValidatedAuthTarget(ep);
      if (!target) continue;
      configured = true;
      const upstream = await fetch(target, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: origin,
        },
        body: JSON.stringify({
          email: parsed.data.email,
          redirectTo: `${origin}/?recuperar=1`,
        }),
      });
      if (upstream.status === 404) {
        continue;
      }
      if (!upstream.ok && upstream.status >= 500) {
        console.error('Neon Auth password reset upstream error:', upstream.status);
        return res.status(502).json({
          error: 'Não foi possível solicitar a recuperação neste momento. Tente novamente mais tarde.',
        });
      }
      // Resposta neutra para evitar enumeração de contas
      return res.json({
        ok: true,
        message: 'Se existir uma conta associada a este e-mail, enviámos instruções para repor a palavra-passe.',
      });
    }
    if (!configured) {
      return res.status(503).json({ error: 'A recuperação de palavra-passe ainda não está configurada.' });
    }
    return res.status(502).json({
      error: 'Não foi possível contactar o serviço de recuperação de palavra-passe.',
    });
  } catch (err) {
    console.error('Erro ao solicitar recuperação de palavra-passe:', err);
    return res.status(502).json({ error: 'Não foi possível solicitar a recuperação de palavra-passe.' });
  }
});

router.post('/reset-password', async (req, res) => {
  const parsed = authResetPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const target = getValidatedAuthTarget('/reset-password');
  if (!target) {
    return res.status(503).json({ error: 'A reposição de palavra-passe ainda não está configurada.' });
  }
  const origin = resolveRequestOrigin(req);
  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: origin,
      },
      body: JSON.stringify({
        token: parsed.data.token,
        newPassword: parsed.data.newPassword,
      }),
    });
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok) {
      const detail =
        (typeof data.message === 'string' && data.message) ||
        (typeof data.error === 'string' && data.error) ||
        'Token inválido ou expirado.';
      return res.status(upstream.status >= 400 && upstream.status < 500 ? upstream.status : 502).json({
        error: `Não foi possível repor a palavra-passe (${detail}).`,
      });
    }
    return res.json({
      ok: true,
      message: 'Palavra-passe actualizada com sucesso. Pode iniciar sessão com a nova palavra-passe.',
    });
  } catch (err) {
    console.error('Erro ao repor palavra-passe:', err);
    return res.status(502).json({ error: 'Não foi possível concluir a reposição de palavra-passe.' });
  }
});

export default router;
