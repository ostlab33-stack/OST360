import crypto from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';

export function parseEncryptionKey(raw: string | undefined): Buffer | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (!cleaned) return null;

  // 64 caracteres hexadecimais = exactamente 32 bytes
  if (/^[0-9a-fA-F]{64}$/.test(cleaned)) {
    return Buffer.from(cleaned, 'hex');
  }

  // Base64 / Base64URL estrito = exactamente 32 bytes
  if (/^[A-Za-z0-9+/=_-]+$/.test(cleaned)) {
    const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (normalized.length % 4)) % 4;
    const padded = normalized + '='.repeat(padLen);
    const buf = Buffer.from(padded, 'base64');
    if (buf.length === 32) {
      return buf;
    }
  }

  return null;
}

function getEncryptionKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY;
  if (!raw?.trim()) {
    throw new Error('ENCRYPTION_KEY não configurada no servidor.');
  }
  const buf = parseEncryptionKey(raw);
  if (!buf) {
    throw new Error('ENCRYPTION_KEY deve conter exactamente 32 bytes em base64 (44 caracteres) ou hex (64 caracteres).');
  }
  return buf;
}

export function encryptSensitive(plainText: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptSensitive(payload: string): string {
  const key = getEncryptionKey();
  const parts = payload.split('.');
  if (parts.length !== 3) {
    throw new Error('Formato de dado cifrado inválido.');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function sha256Hex(value: string | Buffer): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function generateSecureToken(bytes = 32): { token: string; tokenHash: string } {
  const token = crypto.randomBytes(bytes).toString('base64url');
  return { token, tokenHash: sha256Hex(token) };
}

export function maskIpPrefix(ip: string | undefined): string {
  if (!ip) return 'unknown';
  if (ip.includes(':')) {
    return ip.split(':').slice(0, 4).join(':') + '::';
  }
  const parts = ip.split('.');
  if (parts.length === 4) {
    return `${parts[0]}.${parts[1]}.${parts[2]}.0`;
  }
  return 'unknown';
}

// --- RFC 6238 TOTP (Base32 + HMAC-SHA1) para MFA real ---
const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function generateTotpSecret(): string {
  const bytes = crypto.randomBytes(20);
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (const char of clean) {
    const idx = BASE32_ALPHABET.indexOf(char);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function computeTotpCode(secretBase32: string, stepOffset = 0): string {
  const key = base32Decode(secretBase32);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', key).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

export function verifyTotpCode(secretBase32: string, token: string): boolean {
  if (!/^\d{6}$/.test(token)) return false;
  const tokenBuf = Buffer.from(token);
  for (const offset of [-1, 0, 1]) {
    const candidateBuf = Buffer.from(computeTotpCode(secretBase32, offset));
    if (
      candidateBuf.length === tokenBuf.length &&
      crypto.timingSafeEqual(candidateBuf, tokenBuf)
    ) {
      return true;
    }
  }
  return false;
}

export function generateRecoveryCodes(count = 8): { plain: string[]; hashes: string[] } {
  const plain: string[] = [];
  const hashes: string[] = [];
  for (let i = 0; i < count; i++) {
    const code = `${crypto.randomBytes(2).toString('hex').toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    plain.push(code);
    hashes.push(sha256Hex(code));
  }
  return { plain, hashes };
}
