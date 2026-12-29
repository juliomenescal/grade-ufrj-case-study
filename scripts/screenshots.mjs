#!/usr/bin/env node
/**
 * Capturas reais da demonstração (estudante fictício) para a documentação.
 * Uso: npm run build && node scripts/screenshots.mjs [pasta]   (PW_CHROMIUM = caminho de um Chromium instalado, opcional)
 */
import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { preview } from 'vite';

const out = process.argv[2] ?? 'docs/media/screenshots';
mkdirSync(out, { recursive: true });
const server = await preview({ preview: { port: 4193, strictPort: true } });
const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined });
const DESKTOP = { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 };
const PHONE = { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true };

async function shot(name, device, scheme, route, prepare) {
  const ctx = await browser.newContext({ ...device, colorScheme: scheme, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:4193/#/${route}`);
  await page.locator('main').waitFor();
  await page.waitForTimeout(400);
  await prepare?.(page);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(out, `${name}.png`) });
  await ctx.close();
  console.log(name);
}
/** reprovação simulada em Circuitos Elétricos I, com o simulador e o caminho crítico à vista */
const failEEL420 = async (page) => {
  await page.getByRole('button', { name: 'EEL420', exact: true }).click();
  await page.getByRole('heading', { name: /Simulador de cenários/ }).evaluate((h) => h.scrollIntoView({ block: 'start' }));
};
const simulator = (page) => page.getByRole('heading', { name: /Simulador de cenários/ }).evaluate((h) => h.scrollIntoView({ block: 'start' }));
const hover = (page) => page.locator('[data-code="EEL350"]').hover();
const wave = async (page) => {
  await page.getByRole('radio', { name: /Gradiente/ }).click();
  await page.mouse.move(700, 5);
};

for (const theme of ['dark', 'light']) {
  await shot(`desktop-grid-${theme}`, DESKTOP, theme, 'grade');
  await shot(`desktop-prerequisites-${theme}`, DESKTOP, theme, 'grade', hover);
  await shot(`desktop-planning-${theme}`, DESKTOP, theme, 'planejamento');
  await shot(`desktop-critical-path-before-${theme}`, DESKTOP, theme, 'planejamento', simulator);
  await shot(`desktop-critical-path-after-${theme}`, DESKTOP, theme, 'planejamento', failEEL420);
  await shot(`desktop-electives-${theme}`, DESKTOP, theme, 'eletivas');
  await shot(`desktop-activities-${theme}`, DESKTOP, theme, 'atividades');
  await shot(`desktop-progress-${theme}`, DESKTOP, theme, 'progresso');
  await shot(`desktop-settings-${theme}`, DESKTOP, theme, 'config', wave);
  await shot(`mobile-grid-${theme}`, PHONE, theme, 'grade');
  await shot(`mobile-planning-${theme}`, PHONE, theme, 'planejamento');
  await shot(`mobile-electives-${theme}`, PHONE, theme, 'eletivas');
  await shot(`mobile-progress-${theme}`, PHONE, theme, 'progresso');
}

await browser.close();
await new Promise((r) => server.httpServer.close(r));
