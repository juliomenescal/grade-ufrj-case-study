#!/usr/bin/env node
/**
 * Verificação determinística do build de produção (roda após `vite build`, inclusive na hospedagem).
 * Falha o deploy se: faltar recurso do PWA, a CSP não corresponder aos scripts inline,
 * ou dados de demonstração forem embutidos num build com nuvem.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const D = 'dist';
const fail = [];
const ok = (c, msg) => !c && fail.push(msg);
const html = readFileSync(join(D, 'index.html'), 'utf8');

// PWA
ok(/rel="manifest"/.test(html), 'index.html sem manifest');
ok(/rel="apple-touch-icon"/.test(html), 'index.html sem apple-touch-icon');
ok(existsSync(join(D, 'sw.js')), 'sw.js ausente');
// o service worker só instala versões completas: a lista gravada precisa ser exatamente a dos arquivos do build
const build = JSON.parse(/const BUILD = (\{"version"[^\n]*\});/.exec(readFileSync(join(D, 'sw.js'), 'utf8'))?.[1] ?? 'null');
const files = readdirSync(join(D, 'assets')).filter((f) => !f.endsWith('.map')).sort().map((f) => `assets/${f}`);
ok(build && /^[0-9a-f]{12}$/.test(build.version) && build.assets.join() === files.join(), 'sw.js sem a versão/lista de arquivos deste build');
const manifest = JSON.parse(readFileSync(join(D, 'manifest.webmanifest'), 'utf8'));
ok(manifest.name === 'Grade UFRJ' && manifest.short_name === 'Grade UFRJ' && manifest.display === 'standalone', 'manifest: nome/display');
ok(manifest.icons.some((i) => i.purpose === 'maskable'), 'manifest sem ícone maskable');
for (const i of manifest.icons) {
  const p = join(D, i.src);
  if (!existsSync(p)) { fail.push(`ícone ausente: ${i.src}`); continue; }
  const b = readFileSync(p); // dimensões do PNG (IHDR)
  ok(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` === i.sizes, `tamanho incorreto: ${i.src}`);
}
for (const ref of html.matchAll(/(?:href|src)="\.\/([^"]+)"/g)) ok(existsSync(join(D, ref[1])), `referência quebrada: ${ref[1]}`);

// CSP: hashes dos scripts inline precisam estar no vercel.json
const vercel = JSON.parse(readFileSync('vercel.json', 'utf8'));
const csp = vercel.headers.flatMap((h) => h.headers).find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
for (const m of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
  const h = `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`;
  ok(csp.includes(h), `CSP não contém o hash do script inline: ${h}`);
}
ok(!/script-src[^;]*'unsafe-inline'/.test(csp), "CSP de script não deve usar 'unsafe-inline'");

// Com nuvem configurada, o estudante fictício não pode ir junto
if (process.env.VITE_SUPABASE_URL) {
  const js = readdirSync(join(D, 'assets')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(D, 'assets', f), 'utf8')).join('\n');
  ok(!js.includes('DEM001'), 'dados de demonstração num build com nuvem');
}
if (fail.filter(Boolean).length) {
  console.error('✗ verificação do deploy falhou:\n  ' + fail.filter(Boolean).join('\n  '));
  process.exit(1);
}
console.log('✓ build pronto para deploy (PWA, CSP, dados)');
