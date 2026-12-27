import { Router } from 'express';
import { authSignInSchema, authSignUpSchema } from '../../shared/schemas.ts';

const router = Router();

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
    return res.status(503).json({ error: 'Neon Auth não configurado (NEON_AUTH_BASE_URL em falta).' });
  }

  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
        error: 'Neon Auth não devolveu um token JWT. Verifique a configuração JWT/JWKS no painel da Neon.',
      });
    }

    return res.json({
      token: jwt,
      user: data.user ?? null,
    });
  } catch (err) {
    console.error('Erro no proxy Neon Auth sign-in:', err);
    return res.status(502).json({ error: 'Não foi possível contactar o serviço Neon Auth.' });
  }
});

router.post('/sign-up/email', async (req, res) => {
  const parsed = authSignUpSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const target = getValidatedAuthTarget('/sign-up/email');
  if (!target) {
    return res.status(503).json({ error: 'Neon Auth não configurado (NEON_AUTH_BASE_URL em falta).' });
  }

  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(parsed.data),
    });
    const setCookie = upstream.headers.get('set-cookie');
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: (data.message as string) || (data.error as string) || 'Não foi possível criar a conta.',
      });
    }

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
    return res.status(502).json({ error: 'Não foi possível contactar o serviço Neon Auth.' });
  }
});

router.get('/google-url', async (req, res) => {
  const base = getAuthBaseUrl();
  if (!base) {
    return res.status(503).json({ error: 'Neon Auth não configurado.' });
  }
  const allowedOrigin = process.env.APP_URL || `${req.protocol}://${req.get('host')}`;
  const target = getValidatedAuthTarget('/sign-in/social');
  if (!target) {
    return res.status(503).json({ error: 'Endpoint Neon Auth inválido.' });
  }
  try {
    const upstream = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        provider: 'google',
        callbackURL: allowedOrigin,
      }),
    });
    const data = (await upstream.json().catch(() => ({}))) as Record<string, unknown>;
    if (!upstream.ok || typeof data.url !== 'string') {
      return res.status(502).json({
        error: 'Google Sign-In não disponível nesta instância Neon Auth. Verifique Trusted Domains e OAuth Google na Neon.',
      });
    }
    return res.json({ url: data.url });
  } catch {
    return res.status(502).json({ error: 'Falha ao iniciar autenticação Google na Neon.' });
  }
});

export default router;
