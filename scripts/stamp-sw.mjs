/**
 * Grava em <build>/sw.js a versão e a lista completa de arquivos versionados daquele build.
 * Executado pelo Vite ao fim de cada build (vite.config.ts) e conferido por scripts/verify-deploy.mjs.
 * Uso avulso (testes): node scripts/stamp-sw.mjs <pasta-do-build>
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARK = /const BUILD = \{[^\n]*\};/;

export function stampServiceWorker(dir) {
  const file = join(dir, 'sw.js');
  const sw = readFileSync(file, 'utf8');
  if (!MARK.test(sw)) throw new Error('sw.js sem a marca BUILD');
  const assets = readdirSync(join(dir, 'assets')).filter((f) => !f.endsWith('.map')).sort().map((f) => `assets/${f}`);
  const statics = [...(/const STATIC = \[([^\]]*)\]/.exec(sw)?.[1] ?? '').matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
  const h = createHash('sha256').update(sw.replace(MARK, '')).update(assets.join());
  for (const f of ['index.html', ...statics]) h.update(readFileSync(join(dir, f)));
  // o HTML fica guardado com os cabeçalhos (CSP): mudar só o vercel.json também precisa gerar uma versão nova
  h.update(readFileSync(new URL('../vercel.json', import.meta.url)));
  const build = { version: h.digest('hex').slice(0, 12), assets };
  writeFileSync(file, sw.replace(MARK, () => `const BUILD = ${JSON.stringify(build)};`));
  return build;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) stampServiceWorker(process.argv[2]);
