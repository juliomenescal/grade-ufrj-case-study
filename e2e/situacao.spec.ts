import { expect, test } from '@playwright/test';
import { fakeSupabase, grid, login, readState, type Fake } from './fake-supabase';

/** Situação automática pela nota final, no celular, com sincronização (Supabase FALSO, dados sintéticos). */
type Rec = { status: string; grade?: number; approvedTerm?: string; attempts: { id?: string; term: string; result: string; grade?: number }[] };
type St = { records: Record<string, Rec>; settings: { currentTerm: string; currentPeriod: number } };

test('nota confirmada muda situação, CRA e pré-requisito; desfazer reverte tudo também na nuvem; encerramento é só aviso', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  const base = (await readState(p)) as St;
  for (const c of ['EEL170', 'MAC118']) base.records[c] = { status: 'cursando', attempts: [] };
  base.records.FIS111 = { status: 'aprovada', grade: 5, approvedTerm: '2030/2', attempts: [{ id: 'h', term: '2030/1', result: 'reprovada', grade: 3 }] };
  f.remote = { state: base, revision: 12 };
  await p.goto('/#/conta');
  await p.getByRole('button', { name: 'Sincronizar agora' }).click();
  await p.goto('/#/grade');

  const cloud = p.locator('button[aria-label^="Nuvem:"]').first();
  const remote = () => (f.remote!.state as St).records;
  const open = async (code: string) => {
    await p.locator(`[data-code="${code}"]`).tap();
    await p.locator(`[data-code="${code}"]`).tap();
    await expect(p.getByRole('radiogroup', { name: 'Estado acadêmico' })).toBeVisible();
  };
  const close = () => p.getByRole('dialog').getByRole('button', { name: 'Fechar' }).click();
  const nota = p.getByLabel('Nota', { exact: true });
  const chosen = p.getByRole('radio', { checked: true });
  const cra = p.getByTestId('cr');
  const banner = p.getByText('O período pode ser encerrado.');
  await expect(cra).toContainText('4,0');

  await open('EEL170');
  await nota.fill('4,9');
  await expect(chosen).toHaveText('Cursando'); // digitando: nada muda
  await nota.press('Enter');
  await expect(chosen).toHaveText('Reprovada');
  await expect(p.getByText('EEL170 → Reprovada (nota 4,9)')).toBeVisible();
  await expect.poll(() => remote().EEL170).toEqual({ status: 'reprovada', attempts: [{ id: expect.any(String), term: base.settings.currentTerm, result: 'reprovada', grade: 4.9 }] });
  await nota.fill('5');
  await nota.blur();
  await expect(chosen).toHaveText('Aprovada');
  await expect.poll(() => remote().EEL170).toEqual({ status: 'aprovada', grade: 5, approvedTerm: base.settings.currentTerm, attempts: [] });
  await close();
  await expect(cra).toContainText('4,7'); // (5×5 + 5×1 + 3×1) / 7
  await expect(banner).toHaveCount(0); // MAC118 ainda em curso

  // desfazer: nota e situação juntas, aqui e na nuvem
  await expect(cloud).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  await p.getByRole('button', { name: 'Desfazer' }).first().click();
  await expect.poll(() => remote().EEL170.status).toBe('reprovada');
  await p.getByRole('button', { name: 'Desfazer' }).first().click();
  await expect.poll(() => remote()).toEqual(base.records);
  await expect(cloud).toHaveAttribute('aria-label', 'Nuvem: Sincronizado');
  expect(((await readState(p)) as St).records).toEqual(base.records);
  await p.reload();
  await expect(cra).toContainText('4,0');

  // tentativa histórica: a situação não muda
  await open('FIS111');
  const h = p.getByLabel('Nota da reprovação em 2030/1');
  await h.fill('9');
  await h.blur();
  await expect.poll(() => remote().FIS111).toEqual({ ...base.records.FIS111, attempts: [{ id: 'h', term: '2030/1', result: 'reprovada', grade: 9 }] });
  await close();

  // todos os resultados → aviso; o período só avança com confirmação
  for (const [c, g] of [['EEL170', '10'], ['MAC118', '0']]) {
    await expect(banner).toHaveCount(0);
    await open(c);
    await nota.fill(g);
    await nota.blur();
    await close();
  }
  await expect(banner).toBeVisible();
  await expect.poll(() => [remote().EEL170.status, remote().MAC118.status]).toEqual(['aprovada', 'reprovada']);
  expect((f.remote!.state as St).settings.currentPeriod).toBe(base.settings.currentPeriod);
  await ctx.close();
});

test('assistente de encerramento: a nota sugere o resultado ao sair do campo e o ajuste manual prevalece', async ({ browser }) => {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const f: Fake = { remote: null, saves: [], failReads: 0, readDelayMs: 0 };
  await fakeSupabase(ctx, f);
  const p = await ctx.newPage();
  await p.goto('/');
  await login(p);
  await expect(grid(p)).toBeVisible();
  for (const c of ['EEL170', 'MAC118']) {
    await p.locator(`[data-code="${c}"]`).click();
    await p.getByRole('radio', { name: 'Cursando' }).click();
    await p.getByRole('dialog').getByRole('button', { name: 'Fechar' }).click();
  }
  await p.goto('/#/planejamento');
  await p.getByRole('button', { name: /Encerrar|Avançar/ }).first().click();
  const res = (c: string) => p.getByRole('combobox', { name: `Resultado de ${c}` });
  await p.getByLabel('Nota de EEL170').fill('4,9');
  await expect(res('EEL170')).toHaveText('Aprovado');
  await p.getByLabel('Nota de MAC118').fill('7');
  await expect(res('EEL170')).toHaveText('Reprovado');
  await res('MAC118').click();
  await p.getByRole('option', { name: 'Reprovado' }).click(); // frequência
  p.on('dialog', (d) => void d.accept());
  await p.getByRole('button', { name: 'Confirmar avanço' }).click();
  await expect.poll(async () => ((await readState(p)) as St).records.MAC118).toMatchObject({ status: 'reprovada', attempts: [{ grade: 7 }] });
  expect(((await readState(p)) as St).records.EEL170).toMatchObject({ status: 'reprovada', attempts: [{ grade: 4.9 }] });
  await ctx.close();
});
