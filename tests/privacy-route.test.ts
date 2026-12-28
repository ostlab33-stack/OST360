import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

test('Rota pública da política tem fallback SPA no Vercel', () => {
  const vercel = JSON.parse(fs.readFileSync('vercel.json', 'utf8')) as {
    rewrites: Array<{ source: string; destination: string }>;
  };

  assert.ok(
    vercel.rewrites.some(
      (rewrite) => rewrite.source === '/(.*)' && rewrite.destination === '/index.html'
    )
  );
});

test('Reconhecimento da política aceita barra final', () => {
  const app = fs.readFileSync('src/App.tsx', 'utf8');
  assert.ok(app.includes("pathname.replace(/\\/+$/, '')"));
});
