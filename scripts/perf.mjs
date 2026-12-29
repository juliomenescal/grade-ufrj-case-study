#!/usr/bin/env node
/**
 * Medição de desempenho do build de produção (determinística, local).
 * Pré-requisito: `npx vite preview --port 4183` servindo dist/.
 * Uso: node scripts/perf.mjs [--idle=300] > resultado.json
 * Emula iPhone (390x844, DPR 3), CPU 4x mais lenta; rede "4G lenta" no cenário D.
 */
import { chromium } from '@playwright/test';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';

const URL = process.env.PERF_URL ?? 'http://localhost:4183/';
const idleSec = Number((process.argv.find((a) => a.startsWith('--idle=')) ?? '--idle=300').split('=')[1]);
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
const out = {};

// tamanho do bundle
const assets = readdirSync('dist/assets').map((f) => {
  const b = readFileSync(join('dist/assets', f));
  return { f, kb: +(b.length / 1024).toFixed(1), gzKb: +(gzipSync(b).length / 1024).toFixed(1) };
});
out.bundle = { files: assets, jsGzKb: +assets.filter((a) => a.f.endsWith('.js')).reduce((s, a) => s + a.gzKb, 0).toFixed(1), cssGzKb: +assets.filter((a) => a.f.endsWith('.css')).reduce((s, a) => s + a.gzKb, 0).toFixed(1) };
out.icons = readdirSync('dist/icons').reduce((s, f) => s + statSync(join('dist/icons', f)).size, 0) / 1024;

const INIT = () => {
  // contadores de timers/listeners e métricas web vitals
  const w = window;
  w.__perf = { timeouts: 0, intervals: 0, raf: 0, lcp: 0, cls: 0, fcp: 0, longTasks: 0 };
  const st = w.setTimeout, si = w.setInterval, ra = w.requestAnimationFrame;
  w.setTimeout = (...a) => (w.__perf.timeouts++, st(...a));
  w.setInterval = (...a) => (w.__perf.intervals++, si(...a));
  w.requestAnimationFrame = (cb) => (w.__perf.raf++, ra(cb));
  new PerformanceObserver((l) => l.getEntries().forEach((e) => (w.__perf.lcp = e.startTime))).observe({ type: 'largest-contentful-paint', buffered: true });
  new PerformanceObserver((l) => l.getEntries().forEach((e) => { if (!e.hadRecentInput) w.__perf.cls += e.value; })).observe({ type: 'layout-shift', buffered: true });
  new PerformanceObserver((l) => l.getEntries().forEach((e) => { if (e.name === 'first-contentful-paint') w.__perf.fcp = e.startTime; })).observe({ type: 'paint', buffered: true });
  new PerformanceObserver((l) => (w.__perf.longTasks += l.getEntries().length)).observe({ type: 'longtask', buffered: true });
};

async function session(ctx, { network } = {}) {
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  if (network) await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 });
  const reqs = [];
  page.on('request', (r) => reqs.push({ url: r.url().replace(URL, '/'), t: Date.now() }));
  await page.addInitScript(INIT);
  return { page, cdp, reqs };
}

async function open(ctx, label, opts) {
  const s = await session(ctx, opts);
  const t0 = Date.now();
  await s.page.goto(URL);
  await s.page.waitForSelector('[data-code="EEL170"]', { timeout: 30000 });
  const gridVisibleMs = Date.now() - t0;
  await s.page.waitForTimeout(800);
  const v = await s.page.evaluate(() => ({ ...window.__perf, nav: performance.getEntriesByType('navigation')[0]?.toJSON?.() }));
  const fromSW = await s.page.evaluate(() => !!navigator.serviceWorker?.controller);
  out[label] = { gridVisibleMs, fcp: Math.round(v.fcp), lcp: Math.round(v.lcp), cls: +v.cls.toFixed(4), longTasks: v.longTasks, domContentLoaded: Math.round(v.nav?.domContentLoadedEventEnd ?? 0), requests: s.reqs.length, swControlled: fromSW };
  return s;
}

const iphone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

// A — primeira abertura (sem cache, contexto novo)
let ctx = await browser.newContext(iphone);
let s = await open(ctx, 'A_primeira_abertura');
await s.page.waitForTimeout(1500); // SW instala
// B — abertura recorrente (mesmo contexto: cache HTTP + SW)
await s.page.close();
s = await open(ctx, 'B_abertura_recorrente');

// F — uso cotidiano (latência entre clique e próximo quadro)
const lat = async (fn) => s.page.evaluate(async (src) => {
  const f = new Function(`return (${src})`)();
  const t = performance.now();
  f();
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  return +(performance.now() - t).toFixed(1);
}, fn.toString());
await lat(() => document.querySelector('[data-code="EEL470"]').click()); // no toque, o 1º destaca e o 2º abre
out.F_interacoes_ms = {
  abrir_disciplina: await lat(() => document.querySelector('[data-code="EEL470"]').click()),
  alterar_estado: await lat(() => [...document.querySelectorAll('[role=radio]')].find((b) => b.textContent.includes('Planejada')).click()),
  fechar_painel: await lat(() => document.querySelector('[aria-label="Fechar"]').click()),
};
await s.page.evaluate(() => { location.hash = '/grade'; });
out.F_interacoes_ms.abrir_gaveta = await lat(() => document.querySelector('[data-drawer="condicionada-8"]')?.click());
out.F_interacoes_ms.adicionar_eletiva = await lat(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Planejar')?.click());
out.F_interacoes_ms.fechar_gaveta = await lat(() => document.querySelector('[aria-label="Fechar"]')?.click());
out.F_interacoes_ms.ir_planejamento = await lat(() => { location.hash = '/planejamento'; });
out.F_interacoes_ms.ir_progresso = await lat(() => { location.hash = '/progresso'; });
out.F_interacoes_ms.voltar_grade = await lat(() => { location.hash = '/grade'; });
out.F_interacoes_ms.trocar_tema = await lat(() => [...document.querySelectorAll('button')].find((b) => b.title?.startsWith('Tema'))?.click());

// memória: 30 ciclos abrir/fechar painel e gaveta + navegação + zoom
const heap = async () => { await s.cdp.send('HeapProfiler.collectGarbage'); return Math.round((await s.cdp.send('Runtime.getHeapUsage')).usedSize / 1024); };
const h0 = await heap();
for (let i = 0; i < 30; i++) {
  await s.page.evaluate(async () => {
    const w = (ms) => new Promise((r) => setTimeout(r, ms));
    document.querySelector('[data-code="EEL420"]').click(); await w(20);
    document.querySelector('[data-code="EEL420"]').click(); await w(20);
    document.querySelector('[aria-label="Fechar"]')?.click(); await w(20);
    document.querySelector('[data-drawer="condicionada-9"]')?.click(); await w(20);
    document.querySelector('[aria-label="Fechar"]')?.click(); await w(20);
    location.hash = '/eletivas'; await w(30); location.hash = '/grade'; await w(30);
    document.querySelector('[aria-label="Aumentar zoom"]')?.click(); document.querySelector('[aria-label="Diminuir zoom"]')?.click(); await w(10);
  });
}
out.memoria_kb = { inicio: h0, apos_30_ciclos: await heap() };

// G — inatividade
const before = { reqs: s.reqs.length, perf: await s.page.evaluate(() => ({ ...window.__perf })) };
const cpu0 = (await s.cdp.send('Performance.enable'), await s.cdp.send('Performance.getMetrics')).metrics;
await s.page.waitForTimeout(idleSec * 1000);
const cpu1 = (await s.cdp.send('Performance.getMetrics')).metrics;
const m = (arr, k) => arr.find((x) => x.name === k)?.value ?? 0;
const after = await s.page.evaluate(() => ({ ...window.__perf }));
out.G_inatividade = {
  segundos: idleSec,
  requisicoes: s.reqs.length - before.reqs,
  timeouts_criados: after.timeouts - before.perf.timeouts,
  intervals_criados: after.intervals - before.perf.intervals,
  raf: after.raf - before.perf.raf,
  cpu_script_ms: Math.round((m(cpu1, 'ScriptDuration') - m(cpu0, 'ScriptDuration')) * 1000),
  layouts: m(cpu1, 'LayoutCount') - m(cpu0, 'LayoutCount'),
  heap_kb: Math.round(m(cpu1, 'JSHeapUsedSize') / 1024),
};

// C — retorno (recarregar após inatividade) e E — offline
await s.page.close();
s = await open(ctx, 'C_retorno');
await ctx.setOffline(true);
await s.page.close();
try {
  s = await open(ctx, 'E_offline');
  out.E_offline.dados_preservados = await s.page.evaluate(() => !!localStorage.getItem('grade-ufrj-cs:state'));
} catch (e) {
  out.E_offline = { erro: String(e).slice(0, 160) };
}
await ctx.close();

// D — rede lenta, sem cache
ctx = await browser.newContext(iphone);
await open(ctx, 'D_rede_lenta', { network: true });
await ctx.close();
await browser.close();
console.log(JSON.stringify(out, null, 1));
