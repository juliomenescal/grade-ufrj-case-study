import { expect, test, type Browser, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { outDir } from './run';

/**
 * Abertura pelo cache e troca de versão do PWA, com um servidor local que simula deploys e redes ruins.
 * "Versão A" = build do projeto app; "versão B" = o mesmo build com os arquivos versionados renomeados.
 */
test.describe.configure({ mode: 'default' });
test.use({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

// fora de test-results, que o Playwright esvazia ao iniciar outra execução
const TMP = join(tmpdir(), `grade-ufrj-cs-e2e-${process.pid}`);
const A = join(TMP, 'a');
const B = join(TMP, 'b');
/** versão A com o service worker publicado antes desta mudança (rede primeiro) */
const ANTIGA = join(TMP, 'antiga');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };

test.beforeAll(() => {
  mkdirSync(TMP, { recursive: true });
  for (const d of [A, B]) cpSync(outDir('auth'), d, { recursive: true });
  // versão B: novos nomes em todos os .js, referências atualizadas, sw.js carimbado de novo
  const names = readdirSync(join(B, 'assets')).filter((f) => f.endsWith('.js'));
  const novo = (f: string) => f.replace(/-[\w-]{8}\.js$/, `-B${createHash('md5').update(f).digest('hex').slice(0, 7)}.js`);
  for (const f of names) renameSync(join(B, 'assets', f), join(B, 'assets', novo(f)));
  for (const f of ['index.html', ...names.map((n) => join('assets', novo(n)))]) {
    let t = readFileSync(join(B, f), 'utf8');
    for (const n of names) t = t.replaceAll(n, novo(n));
    writeFileSync(join(B, f), t);
  }
  cpSync('public/sw.js', join(B, 'sw.js'));
  execFileSync(process.execPath, ['scripts/stamp-sw.mjs', B]);
  cpSync(A, ANTIGA, { recursive: true });
  cpSync('e2e/fixtures/sw-previous.js', join(ANTIGA, 'sw.js'));
});
test.afterAll(() => rmSync(TMP, { recursive: true, force: true }));
/** servidores e contextos do teste: encerrados também quando ele falha */
const abertos: (() => unknown)[] = [];
test.afterEach(async () => {
  for (const fecha of abertos.splice(0).reverse()) await fecha();
});

interface Net {
  dir: string;
  down?: boolean;
  /** o HTML nunca responde (rede conectada, mas morta) */
  hangHtml?: boolean;
  /** a conexão cai nos arquivos que casarem */
  drop?: RegExp;
  /** 404 passageiro nos arquivos que casarem, com o mesmo cache longo que a Vercel aplica a /assets */
  missing?: RegExp;
}
async function serve(net: Net) {
  const log: string[] = [];
  const server: Server = createServer((q, r) => {
    const u = q.url!.split('?')[0];
    log.push(u);
    const f = join(net.dir, u === '/' ? 'index.html' : u);
    if (net.down || net.drop?.test(u)) return void q.socket.destroy();
    if (net.hangHtml && f.endsWith('.html')) return;
    const cache = { 'cache-control': u.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache' };
    if (!existsSync(f) || net.missing?.test(u)) return void r.writeHead(404, cache).end();
    r.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream', ...cache, 'content-security-policy': "frame-ancestors 'none'" }).end(readFileSync(f));
  });
  await new Promise<void>((ok) => server.listen(0, ok));
  abertos.push(() => (server.closeAllConnections(), server.close()));
  return { log, url: `http://localhost:${(server.address() as AddressInfo).port}/` };
}
const entry = (dir: string) => /assets\/(index-[^"]+\.js)/.exec(readFileSync(join(dir, 'index.html'), 'utf8'))![1];
const running = (p: Page) => p.evaluate(() => document.querySelector<HTMLScriptElement>('script[src*=assets]')!.src.split('/').pop());
const ready = (p: Page) => expect(p.getByRole('button', { name: 'Entrar' })).toBeVisible({ timeout: 5000 });
const caches_ = (p: Page) => p.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('grade-ufrj-cs')));

/**
 * O worker terminou de assumir (nada instalando, esperando ou ativando). Fechar a página no meio da ativação faz o Chromium
 * segurar a abertura seguinte até resolver o worker interrompido: era a origem provável de uma falha rara por tempo esgotado.
 */
const ativado = (p: Page) =>
  expect
    .poll(() => p.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!r && !r.installing && !r.waiting && r.active?.state === 'activated'; }))
    .toBe(true);

async function installed(browser: Browser, net: Net) {
  const s = await serve(net);
  const ctx = await browser.newContext();
  abertos.push(() => ctx.close());
  const open = async (timeout = 5000) => {
    const p = await ctx.newPage();
    await p.goto(s.url, { waitUntil: 'commit', timeout });
    await ready(p);
    return p;
  };
  const p = await open();
  await p.waitForFunction(() => !!navigator.serviceWorker.controller);
  await ativado(p);
  await p.evaluate(() => localStorage.setItem('grade-ufrj-cs:teste', 'pendente'));
  await p.close();
  return { s, open };
}

test('rede morta: abre pelo cache, sem esperar o HTML', async ({ browser }) => {
  const net: Net = { dir: A };
  const x = await installed(browser, net);
  net.hangHtml = true;
  const p = await x.open();
  expect(await running(p)).toBe(entry(A));
});

test('atualização interrompida mantém a versão anterior; completa, vale na abertura seguinte sem perder dados', async ({ browser }) => {
  const net: Net = { dir: A };
  const x = await installed(browser, net);

  net.dir = B;
  net.drop = /assets\/.*\.js$/; // deploy novo, mas a conexão cai nos arquivos
  let p = await x.open();
  await expect.poll(() => x.s.log.some((u) => u.endsWith('/' + entry(B)))).toBe(true); // tentou baixar a B
  expect(await running(p)).toBe(entry(A));
  await p.close();

  net.down = true; // e fica offline em seguida
  p = await x.open();
  expect(await running(p)).toBe(entry(A));
  await p.close();

  Object.assign(net, { down: false, drop: undefined }); // a rede volta: baixa a B por completo em segundo plano
  const [v] = await (async () => {
    p = await x.open();
    return caches_(p);
  })();
  await expect.poll(() => completa(p, entry(B))).toBe(true);
  await ativado(p);
  expect(await caches_(p)).toHaveLength(2);
  expect(await running(p)).toBe(entry(A)); // a página aberta nunca troca de versão no meio do uso
  await p.close();

  net.down = true; // versão nova completa: abre até offline
  p = await x.open();
  expect(await running(p)).toBe(entry(B));
  expect(await p.evaluate(() => localStorage.getItem('grade-ufrj-cs:teste'))).toBe('pendente');
  expect(await caches_(p)).toContain(v); // a anterior fica guardada para abas ainda abertas
});

test('cache completo (inclui o módulo da nuvem), só do próprio site, e cabeçalhos de segurança preservados', async ({ browser }) => {
  const x = await installed(browser, { dir: A });
  const p = await x.open();
  const [key] = await caches_(p);
  const urls = await p.evaluate(async (k) => (await (await caches.open(k)).keys()).map((r) => r.url), key);
  for (const f of readdirSync(join(A, 'assets'))) expect(urls).toContain(`${x.s.url}assets/${f}`);
  expect(urls.every((u) => u.startsWith(x.s.url))).toBe(true);
  const csp = await p.evaluate(async () => (await fetch('./index.html')).headers.get('content-security-policy'));
  expect(csp).toContain('frame-ancestors');
});

test('arquivos de versões diferentes no servidor: não instala uma mistura', async ({ browser }) => {
  const misto = join(TMP, 'misto'); // sw.js da B com index.html da A (troca de deploy no meio da instalação)
  cpSync(B, misto, { recursive: true });
  cpSync(join(A, 'index.html'), join(misto, 'index.html'));
  const net: Net = { dir: A };
  const x = await installed(browser, net);
  net.dir = misto;
  let p = await x.open();
  await p.waitForTimeout(1200);
  expect(await caches_(p)).toHaveLength(1);
  await p.close();
  net.down = true;
  p = await x.open();
  expect(await running(p)).toBe(entry(A));
});

test('404 passageiro de um arquivo novo (com cache longo) não prende o app na versão antiga', async ({ browser }) => {
  const net: Net = { dir: A };
  const x = await installed(browser, net);
  Object.assign(net, { dir: B, missing: /assets\/.*\.js$/ });
  let p = await x.open();
  await expect.poll(() => x.s.log.some((u) => u.endsWith('/' + entry(B)))).toBe(true);
  await p.waitForTimeout(300);
  expect(await caches_(p)).toHaveLength(1);
  await p.close();
  net.missing = undefined;
  p = await x.open();
  await expect.poll(() => completa(p, entry(B))).toBe(true);
  await ativado(p);
  expect(await caches_(p)).toHaveLength(2);
  await p.close();
  p = await x.open();
  expect(await running(p)).toBe(entry(B));
});

test('cache apagado pelo sistema: abre pela rede e o offline volta a funcionar', async ({ browser }) => {
  const net: Net = { dir: A };
  const x = await installed(browser, net);
  let p = await x.open();
  const n = await p.evaluate(async () => {
    const [k] = await caches.keys();
    const c = (await (await caches.open(k)).keys()).length;
    await caches.delete(k);
    return c;
  });
  await p.close();
  p = await x.open();
  await expect.poll(() => p.evaluate(async () => { const [k] = await caches.keys(); return k ? (await (await caches.open(k)).keys()).length : 0; })).toBe(n);
  await p.close();
  net.down = true;
  p = await x.open();
  expect(await running(p)).toBe(entry(A));
});

/*
 * Transição a partir do service worker antigo. Ele troca o HTML guardado e apaga os arquivos anteriores assim que recebe
 * um HTML diferente, antes de ter os novos. A versão-ponte (mesmo HTML, só o sw.js novo) não lhe dá o que trocar.
 */
/** a versão cujo arquivo de entrada é `file` está completa no cache do worker novo? (o HTML é gravado por último) */
const completa = (p: Page, file: string) =>
  p.evaluate(async (f) => {
    for (const k of await caches.keys()) {
      const html = /^grade-ufrj-cs-[0-9a-f]{12}$/.test(k) && (await (await (await caches.open(k)).match('./index.html'))?.text());
      if (html && html.includes(f)) return true;
    }
    return false;
  }, file);
const abre = (x: { open: () => Promise<Page> }) => x.open().then(running, () => 'não abriu');

test('worker antigo SEM ponte: queda dos arquivos novos deixa o app inacessível (motivo da ponte)', async ({ browser }) => {
  const net: Net = { dir: ANTIGA };
  const x = await installed(browser, net);
  Object.assign(net, { dir: B, drop: /assets\/.*\.js$/ });
  expect(await abre(x)).toBe('não abriu');
  net.down = true;
  expect(await abre(x)).toBe('não abriu');
  Object.assign(net, { down: false, drop: undefined });
  expect(await abre(x)).toBe(entry(B)); // só se recupera com a rede de volta
});

for (const [nome, falha] of [
  ['a conexão cai nos arquivos', { drop: /assets\/.*\.js$/ }],
  ['cai tudo menos o HTML', { drop: /^\/(?!$|index\.html)./ }],
  ['404 passageiro', { missing: /assets\/.*\.js$/ }],
] as [string, Partial<Net>][])
  test(`worker antigo COM ponte: ${nome} → sempre abre; depois migra e atualiza sem perder dados`, async ({ browser }) => {
    const net: Net = { dir: ANTIGA };
    const x = await installed(browser, net);
    Object.assign(net, { dir: A }, falha); // ponte publicada, com falha
    let p = await x.open();
    await p.waitForTimeout(1200);
    expect(await completa(p, entry(A))).toBe(false);
    await p.close();
    net.down = true;
    expect(await abre(x)).toBe(entry(A));

    Object.assign(net, { down: false, drop: undefined, missing: undefined }); // rede volta: o worker novo assume
    p = await x.open();
    await expect.poll(() => completa(p, entry(A))).toBe(true);
    await ativado(p);
    await p.close();

    Object.assign(net, { dir: B }, falha); // versão final, com a mesma falha: agora protegida
    p = await x.open();
    await p.waitForTimeout(1200);
    expect(await running(p)).toBe(entry(A));
    await p.close();
    net.down = true;
    expect(await abre(x)).toBe(entry(A));

    Object.assign(net, { down: false, drop: undefined, missing: undefined });
    p = await x.open();
    await expect.poll(() => completa(p, entry(B))).toBe(true);
    await ativado(p);
    await p.close();
    net.down = true;
    p = await x.open();
    expect(await running(p)).toBe(entry(B));
    expect(await p.evaluate(() => localStorage.getItem('grade-ufrj-cs:teste'))).toBe('pendente');
  });

test('página fechada durante a ativação do worker novo: a abertura seguinte pode demorar, mas abre', async ({ browser }) => {
  const net: Net = { dir: ANTIGA };
  const x = await installed(browser, net);
  net.dir = A;
  let p = await x.open();
  await expect.poll(() => completa(p, entry(A)), { intervals: [20] }).toBe(true);
  await p.close(); // de propósito, sem esperar `ativado`
  Object.assign(net, { dir: B, drop: /^\/(?!$|index\.html)./ });
  p = await x.open(15_000);
  expect(await running(p)).toBe(entry(A));
});
