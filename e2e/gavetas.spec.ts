import { expect, test, type Page } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/** Gavetas de eletivas (Minha Grade e Eletivas): verde das aprovadas só com 100% de créditos APROVADOS. Supabase FALSO, dados sintéticos. */
const TARGETS: Record<string, number> = { 'restrita-1': 2, 'condicionada-8': 12, 'restrita-8': 2, 'restrita-9': 4, 'condicionada-9': 12, 'livre-9': 4, 'condicionada-10': 8, 'livre-10': 4 };
const IDS = Object.keys(TARGETS);
type St = { records: Record<string, unknown>; electives: Record<string, unknown>; customCourses: unknown[] };

/** cada gaveta com uma disciplina aprovada (`approved` créditos) e outra no estado `rest`, completando a meta */
function fill(base: St, approved: (id: string) => number, rest = 'cursando'): St {
  const s = JSON.parse(JSON.stringify(base)) as St;
  IDS.forEach((id, i) => {
    const add = (code: string, credits: number, status: string) => {
      if (!credits) return;
      s.customCourses.push({ code, name: `Eletiva ${code}`, credits, hours: credits * 15, recognized: id !== 'livre-10' }); // livre-10: manual não reconhecida também deixa a gaveta verde
      s.electives[code] = { code, drawerId: id, countsToward: id.split('-')[0] };
      s.records[code] = { status, attempts: [], ...(status === 'aprovada' ? { grade: 8, approvedTerm: '2030/1' } : status === 'planejada' ? { plannedPeriod: 9 } : {}) };
    };
    add(`TSA10${i}`, approved(id), 'aprovada');
    add(`TSB10${i}`, TARGETS[id] - approved(id), rest);
  });
  return s;
}
const look = (p: Page, sel: string) =>
  p.locator(sel).first().evaluate((e) => {
    const s = getComputedStyle(e);
    return [s.backgroundColor, s.borderColor, s.borderStyle, s.color, s.boxShadow].join('|');
  });
const box = (p: Page, id: string) => p.locator(`[data-drawer="${id}"]`).evaluate((e) => [...[e, ...e.children]].map((x) => [(x as HTMLElement).offsetTop, (x as HTMLElement).offsetHeight, (x as HTMLElement).offsetWidth, getComputedStyle(x).fontSize].join()).join('|'));

for (const [name, opts] of Object.entries({
  desktop: { viewport: { width: 1366, height: 768 } },
  celular: { viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
}))
  test(`gaveta concluída fica verde como as aprovadas, só com créditos aprovados, e volta ao normal (${name})`, async ({ browser }) => {
    const ctx = await browser.newContext(opts);
    const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
    await fakeSupabase(ctx, f);
    const p = await ctx.newPage();
    await p.goto('/');
    await login(p);
    await expect(grid(p)).toBeVisible();
    const base = (await readState(p)) as St;
    base.records.EEL170 = { status: 'aprovada', grade: 8, approvedTerm: '2030/1', attempts: [] };
    let revision = 10;
    const load = async (s: St) => {
      f.remote = { state: s, revision: ++revision };
      await p.goto('/#/conta');
      await p.getByRole('button', { name: 'Sincronizar agora' }).click();
      await expect.poll(async () => ((await readState(p)) as St).records).toEqual(s.records);
      await p.goto('/#/grade');
      await expect(grid(p)).toBeVisible();
      await p.mouse.move(2, 2);
      await p.waitForTimeout(300);
    };
    const shot = (n: string) => (process.env.SHOTS ? p.screenshot({ path: `${process.env.SHOTS}/${name}-${n}.png` }) : null);
    const themes = async (check: (dark: boolean) => Promise<void>) => {
      for (const dark of [false, true]) {
        await p.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
        await p.waitForTimeout(300);
        await check(dark);
      }
      await p.evaluate(() => document.documentElement.classList.remove('dark'));
      await p.waitForTimeout(300);
    };
    const green = (id: string) => look(p, `[data-drawer="${id}"]`);

    /** os segmentos preenchem a barra inteira */
    const fullBar = (id: string) => p.locator(`[data-drawer="${id}"] [role="img"]`).evaluate((b) => [...b.children].reduce((w, c) => w + (c as HTMLElement).offsetWidth, 0) >= (b as HTMLElement).offsetWidth - 2);

    // barra cheia, mas faltando créditos aprovados: aparência original, com cursando ou planejadas
    let before: string[] = [];
    for (const rest of ['planejada', 'cursando']) {
      await load(fill(base, (id) => TARGETS[id] - 1, rest));
      await themes(async (dark) => {
        const ok = await look(p, '[data-code="EEL170"]');
        for (const id of IDS) {
          expect(await green(id), `${id} ${rest} ${dark}`).not.toBe(ok);
          expect(await green(id)).toContain('|dashed|');
          expect(await fullBar(id), `barra ${id}`).toBe(true);
        }
        if (rest === 'cursando') await shot(`incompleta-${dark ? 'escuro' : 'claro'}`);
      });
      before = await Promise.all(IDS.map((id) => box(p, id)));
    }
    const original = await Promise.all(IDS.map(green));

    // 100% aprovado: todas as categorias idênticas a uma disciplina aprovada, com as mesmas medidas
    await load(fill(base, (id) => TARGETS[id]));
    await themes(async (dark) => {
      const ok = await look(p, '[data-code="EEL170"]');
      for (const id of IDS) expect(await green(id), `${id} ${dark}`).toBe(ok);
      await shot(`concluida-${dark ? 'escuro' : 'claro'}`);
    });
    expect(await Promise.all(IDS.map((id) => box(p, id)))).toEqual(before);
    await expect(p.locator('[data-drawer="condicionada-8"] [title="Aprovados"]')).toBeVisible();

    // página Eletivas: mesmo verde
    await p.goto('/#/eletivas');
    await expect(p.locator('[data-drawer]')).toHaveCount(IDS.length);
    await p.mouse.move(2, 2);
    await themes(async (dark) => {
      const [bg, border] = await p.evaluate(() => {
        const e = document.createElement('i');
        e.style.cssText = 'background:var(--st-approved-bg);border:1px solid var(--st-approved-border)';
        document.body.append(e);
        const c = getComputedStyle(e);
        const r = [c.backgroundColor, c.borderColor];
        e.remove();
        return r;
      });
      for (const id of IDS) expect(await green(id), `eletivas ${id} ${dark}`).toContain(`${bg}|${border}|solid|`);
      await shot(`eletivas-${dark ? 'escuro' : 'claro'}`);
    });
    await p.goto('/#/grade');

    // visão por período e abertura da gaveta
    await p.getByRole('tab', { name: 'Por período' }).click();
    await p.getByRole('tab', { name: /^9º/ }).click();
    await p.mouse.move(2, 2);
    await p.waitForTimeout(300);
    for (const id of ['restrita-9', 'condicionada-9', 'livre-9']) expect(await green(id)).toContain('|solid|');
    await shot('periodo-claro');

    // deixou de cumprir (aprovada → cursando, pela interface): só ela volta à aparência original; desfazer devolve o verde
    const done = await green('livre-9');
    await p.locator('[data-drawer="livre-9"]').click();
    await p.getByRole('dialog').getByRole('button', { name: 'Cursando', exact: true }).click();
    await p.keyboard.press('Escape');
    await expect(p.getByRole('dialog')).toHaveCount(0);
    await p.mouse.move(2, 2);
    await expect.poll(() => green('livre-9')).toContain('|dashed|');
    expect(await green('condicionada-9')).toBe(done);
    await p.getByRole('tab', { name: 'Grade original' }).click();
    await p.mouse.move(2, 2);
    await expect.poll(() => green('livre-9')).toBe(original[IDS.indexOf('livre-9')]);
    await p.getByRole('button', { name: /Desfazer/ }).first().click(); // visão
    await p.getByRole('button', { name: /Desfazer/ }).first().click(); // situação
    await p.getByRole('tab', { name: /^9º/ }).click(); // a visão por período reabre no período atual
    await p.mouse.move(2, 2);
    await expect.poll(() => green('livre-9')).toBe(done);
    await ctx.close();
  });
