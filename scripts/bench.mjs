#!/usr/bin/env node
/** Benchmark com medianas (iPhone emulado, CPU 4x). Requer `vite preview --port 4183`. */
import { chromium } from '@playwright/test';

const N = 7;
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

const opens = [];
for (let i = 0; i < 5; i++) {
  const t = Date.now();
  await page.goto(process.env.PERF_URL ?? 'http://localhost:4183/');
  await page.waitForSelector('[data-code="EEL170"]');
  opens.push(Date.now() - t);
  await page.waitForTimeout(400);
}
const lcp = await page.evaluate(() => new Promise((r) => new PerformanceObserver((l) => r(Math.round(l.getEntries().at(-1).startTime))).observe({ type: 'largest-contentful-paint', buffered: true })));

// latência clique → próximo quadro pintado
const lat = (sel) =>
  page.evaluate(async (s) => {
    const el = typeof s === 'string' ? document.querySelector(s) : null;
    const t = performance.now();
    (el ?? [...document.querySelectorAll('[role=radio]')].find((b) => b.textContent.includes(s.radio))).click();
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    return performance.now() - t;
  }, sel);
const r = { abrir_disciplina: [], alterar_estado: [], fechar_painel: [], abrir_gaveta: [], fechar_gaveta: [] };
for (let i = 0; i < N; i++) {
  await lat('[data-code="EEL470"]'); // no toque, o 1º destaca as dependências e o 2º abre
  r.abrir_disciplina.push(await lat('[data-code="EEL470"]'));
  r.alterar_estado.push(await lat({ radio: i % 2 ? 'Pendente' : 'Planejada' }));
  r.fechar_painel.push(await lat('[aria-label="Fechar"]'));
  r.abrir_gaveta.push(await lat('[data-drawer="condicionada-8"]'));
  r.fechar_gaveta.push(await lat('[aria-label="Fechar"]'));
  await page.waitForTimeout(150);
}
console.log(JSON.stringify({ abertura_recorrente_ms: med(opens), lcp_ms: lcp, ...Object.fromEntries(Object.entries(r).map(([k, v]) => [k + '_ms', Math.round(med(v))])) }));
await browser.close();
