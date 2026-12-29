#!/usr/bin/env node
/**
 * Verificação antes de publicar: procura, nos arquivos que o Git incluiria, segredos, arquivos proibidos e caminhos locais.
 * Termos particulares podem ser informados sem ficarem gravados aqui:
 *   PRIVATE_TERMS="termo1|termo2" npm run check:public
 * Não substitui a revisão humana.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const IGNORED = /^(node_modules|\.git|dist.*|test-results|playwright-report|coverage)$/;
const FORBIDDEN = [/\.pdf$/i, /\.gradebackup$/, /backup.*\.json$/i, /^\.env(?!\.example$)/, /\.(pem|key|p12|pfx)$/i];
const RULES = [
  ['chave secreta do Supabase', /sb_secret_[A-Za-z0-9]|service_role["']?\s*[:=]\s*["']ey/],
  ['JWT', /eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}/],
  ['projeto Supabase identificável', /https:\/\/[a-z]{20}\.supabase\.co/],
  ['caminho local', /[A-Z]:[\\/]+(?:Users|Projetos|Backups)/],
  ['e-mail pessoal', /[\w.+-]+@(?:gmail|hotmail|outlook|icloud|yahoo)\.com/i],
];
if (process.env.PRIVATE_TERMS) RULES.push(['termo particular', new RegExp(process.env.PRIVATE_TERMS, 'i')]);

const problems = [];
let count = 0;
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!IGNORED.test(name)) walk(path);
      continue;
    }
    if (/\.(tsbuildinfo|log)$/.test(name)) continue;
    count++;
    if (FORBIDDEN.some((r) => r.test(name))) problems.push(`arquivo proibido: ${path}`);
    if (/\.(png|ico|webp|mp4)$/.test(name) || path === join('scripts', 'check-public.mjs')) continue;
    const text = readFileSync(path, 'utf8');
    for (const [label, re] of RULES) if (re.test(text)) problems.push(`${label}: ${path}`);
  }
})('.');
if (problems.length) {
  console.error(`✗ ${problems.length} problema(s):\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`✓ ${count} arquivos sem segredos, arquivos proibidos ou caminhos locais`);
