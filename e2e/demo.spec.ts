import { expect, test, type Page } from '@playwright/test';
import catalog from '../src/data/catalog.json' with { type: 'json' };
import seed from '../src/data/seed/demo-student.json' with { type: 'json' };

/** A demonstração como um visitante a encontra: consistência entre as páginas, simulação, edição, offline e larguras. */
const DESKTOP = { width: 1440, height: 900 };
const text = async (page: Page, route: string) => {
  await page.goto(`/#/${route}`);
  await page.locator('main h1').first().waitFor();
  return (await page.locator('main').innerText()).replace(/\s+/g, ' ');
};
const num = (s: string) => Number(s.replace(/\./g, '').replace(',', '.'));
/** primeiro grupo de cada padrão, como número */
const read = (t: string, res: Record<string, RegExp>) => Object.fromEntries(Object.entries(res).map(([k, re]) => [k, num(re.exec(t)?.[1] ?? 'ausente')]));

// contas feitas só com o arquivo do estudante e o catálogo
const all = [...catalog.obligatory, ...catalog.conditioned, ...catalog.restrictedG1, ...seed.nonExplicit];
const credits = (codes: string[]) => codes.reduce((n, c) => n + all.find((x) => x.code === c)!.credits, 0);
const passed = [...Object.keys(seed.approved), ...seed.nonExplicit.map((x) => x.code)];
const ace = seed.activities.reduce((n, a) => n + a.recognizedHours, 0);
const hours = passed.reduce((n, c) => n + all.find((x) => x.code === c)!.hours, 0) + ace;
const done = credits(passed);
const enrolled = credits(seed.enrolled);
const planned = credits(Object.keys(seed.planned));
const pct = (x: number) => Math.round(x * 1000) / 10;

test.describe('computador', () => {
  test.use({ viewport: DESKTOP });

  test('os mesmos números em todas as páginas', async ({ page }) => {
    const grid = read(await text(page, 'grade'), {
      pct: /([\d,]+)% Graduação/, done: /Graduação (\d+) \/ 237/, hoursPct: /([\d,]+)% das horas/, cra: /CRA ([\d,]+) \/ 10/, left: /Créditos restantes (\d+)/, after: /→ (\d+) após as atuais/,
      enrolled: /(\d+) cursando ·/, planned: /· (\d+) planejados/, target: /Meta de formatura (\d+)º/, pace: /Média necessária ([\d,]+)/, paceAfter: /se aprovado: ([\d,]+)/, ace: /Atividades complementares (\d+) \/ 405/, period: /(\d+)º período em andamento/,
    });
    expect(grid).toEqual({
      pct: pct(done / 237), done, hoursPct: pct(hours / 4420), cra: 7.9, left: 237 - done, after: 237 - done - enrolled, enrolled, planned, target: 10,
      pace: Math.round(((237 - done) / 5) * 10 + 1e-9) / 10, paceAfter: Math.round(((237 - done - enrolled) / 4) * 10) / 10, ace, period: 6,
    });
    const progress = await text(page, 'progresso');
    expect(
      read(progress, {
        pct: /([\d,]+)% créditos/, hoursPct: /([\d,]+)% horas/, done: /Créditos integralizados (\d+)/, hours: /Horas integralizadas ([\d.]+)/, cra: /CRA ([\d,]+) \/ 10/, periods: /Períodos integralizados (\d+)/,
        approved: /Aprovados (\d+)/, enrolled: /Cursando (\d+)/, planned: /Planejados (\d+)/, pending: /Pendentes (\d+)/, paceAfter: /Média necessária: ([\d,]+)/,
      }),
    ).toEqual({ pct: grid.pct, hoursPct: grid.hoursPct, done, hours, cra: grid.cra, periods: 5, approved: done, enrolled, planned, pending: 237 - done - enrolled - planned, paceAfter: grid.paceAfter });
    expect(progress).toContain(`Total 237 ${done} ${237 - done} 4420 ${hours} ${4420 - hours}`);
    expect(progress).toContain(`Histórico de reprovações (${seed.failures.length})`);

    const planning = await text(page, 'planejamento');
    expect(planning).toContain('Período atual: 6º (2025/1) · meta: 10º período');
    expect(read(planning, { paceAfter: /horas ([\d,]+) média necessária/, min: /períodos mínimos: (\d+)/, left: /restam (\d+) até a meta/ })).toEqual({ paceAfter: grid.paceAfter, min: 4, left: 4 });
    const perPeriod = [...planning.matchAll(/(?:7º período ?próximo|8º período|9º período|10º período) (\d+) cr · \d+ h/g)].map((m) => +m[1]);
    expect(perPeriod).toEqual([7, 8, 9, 10].map((p) => credits(Object.entries(seed.planned).filter(([, x]) => x === p).map(([c]) => c))));
    expect(perPeriod.reduce((a, b) => a + b)).toBe(planned);

    const electives = await text(page, 'eletivas');
    const cat = [...electives.matchAll(/h exigidas (\d+) \/ (\d+) cr ?integralizados/g)].map((m) => +m[1]);
    expect(cat).toEqual([12, 4, 4]);
    // gavetas da grade: a soma é a mesma dos cartões
    const drawers = [...electives.split('Gavetas da grade')[1].split('Catálogo')[0].matchAll(/(\d+) \/ \d+ cr/g)].reduce((n, m) => n + +m[1], 0);
    expect(drawers).toBe(cat.reduce((a, b) => a + b));

    const activities = read(await text(page, 'atividades'), { recognized: /Reconhecidas (\d+) h/, left: /Restantes (\d+) h/ });
    expect(activities).toEqual({ recognized: ace, left: 405 - ace });
  });

  test('situação de cada disciplina na grade corresponde ao arquivo', async ({ page }) => {
    await text(page, 'grade');
    const tiles = await page.locator('[data-code]').evaluateAll((xs) => xs.map((x) => [x.getAttribute('data-code'), /(Aprovada|Cursando|Planejada|Reprovada|Pendente)/.exec(x.textContent!)?.[1]]));
    const count = tiles.reduce<Record<string, number>>((n, [, s]) => ({ ...n, [s!]: (n[s!] ?? 0) + 1 }), {});
    expect(tiles).toHaveLength(46);
    expect(count).toEqual({ Aprovada: 24, Cursando: 5, Planejada: 5, Reprovada: 1, Pendente: 11 });
    const failed = tiles.filter(([, s]) => s === 'Reprovada').map(([c]) => c);
    expect(failed).toEqual(['EEI312']);
  });

  test('reprovar Sistemas Lineares I torna a meta incompatível; adiar a meta resolve; nada é gravado', async ({ page }) => {
    await text(page, 'planejamento');
    const before = await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('grade-ufrj-cs:state') ?? 'null')?.state ?? null));
    await expect(page.getByText(/Compatível com as dependências/)).toBeVisible();
    await page.getByRole('button', { name: 'EEL350', exact: true }).click();
    await expect(page.getByText('5 per.')).toBeVisible();
    await expect(page.getByText(/Incompatível: a cadeia de pré-requisitos exige ao menos 5 períodos e restam 4/)).toBeVisible();
    await page.getByRole('radio', { name: '11 períodos' }).click();
    await expect(page.getByText(/^Compatível com as dependências/)).toBeVisible();
    expect(await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('grade-ufrj-cs:state') ?? 'null')?.state ?? null))).toBe(before);
  });

  test('editar, recarregar e recomeçar; sem requisições externas; abre offline', async ({ page, context, baseURL }) => {
    const external: string[] = [];
    context.on('request', (r) => !r.url().startsWith(baseURL!) && !/^(data|blob):/.test(r.url()) && external.push(r.url()));
    await text(page, 'grade');
    await page.locator('[data-code="EEE387"]').click();
    await page.getByRole('radio', { name: /Planejada/ }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-code="EEE387"]')).toContainText('Planejada');
    await page.reload();
    await expect(page.locator('[data-code="EEE387"]')).toContainText('Planejada');
    await page.goto('/#/config');
    await page.getByRole('button', { name: /Recomeçar/ }).click();
    await page.getByLabel('Confirmação').fill('RESTAURAR');
    await page.getByRole('dialog').getByRole('button', { name: 'Restaurar' }).click();
    await page.goto('/#/grade');
    await expect(page.locator('[data-code="EEE387"]')).toContainText('Pendente');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator('[data-code="EEL420"]')).toBeVisible();
    expect(external).toEqual([]);
  });
});

test('quem visitou antes mantém a própria situação e chega ao estudante atual por Recomeçar', async ({ page }) => {
  await page.goto('/#/grade');
  await page.locator('[data-code="EEL350"]').waitFor();
  // situação gravada por uma versão anterior da demonstração: outro período, disciplina já aprovada
  await page.locator('[data-code="EEL350"]').click();
  await page.getByRole('radio', { name: /Aprovada/ }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-code="EEL350"]')).toContainText('Aprovada');
  await page.evaluate(() => {
    const k = 'grade-ufrj-cs:state';
    const saved = JSON.parse(localStorage.getItem(k)!);
    saved.state.settings.currentPeriod = 7;
    saved.state.settings.completedPeriods = 6;
    localStorage.setItem(k, JSON.stringify(saved));
  });
  await page.reload();
  await expect(page.getByText('7º período em andamento')).toBeVisible();
  await expect(page.locator('[data-code="EEL350"]')).toContainText('Aprovada');
  await page.goto('/#/config');
  await page.getByRole('button', { name: /Recomeçar/ }).click();
  await page.getByLabel('Confirmação').fill('RESTAURAR');
  await page.getByRole('dialog').getByRole('button', { name: 'Restaurar' }).click();
  await page.goto('/#/grade');
  await expect(page.getByText('6º período em andamento')).toBeVisible();
  await expect(page.locator('[data-code="EEL350"]')).toContainText('Cursando');
});

test('nenhuma página transborda, de 320 a 1920 px', async ({ page }) => {
  for (const width of [320, 375, 393, 430, 768, 1024, 1280, 1920]) {
    await page.setViewportSize({ width, height: 852 });
    for (const route of ['grade', 'planejamento', 'eletivas', 'atividades', 'progresso', 'conta', 'config']) {
      await page.goto(`/#/${route}`);
      await page.waitForTimeout(60);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${route} em ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});
