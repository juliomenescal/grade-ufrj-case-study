import { describe, expect, it } from 'vitest';
import fixture from '../../e2e/fixtures/student-fixture.json';
import { ACE_CATALOG, OBLIGATORY } from '../data/curriculum';
import { reduce, type Action } from './actions';
import { availability, drawerSummaries, isBlocked, overall, paceAfterCurrent, paceNow, withCurrentApproved } from './engine';
import { criticalPath } from './graph';
import { STORAGE_KEY, loadState, parseBackup, saveState, serialize } from './persistence';
import { SEED_DATA, HAS_SEED, buildInitialState } from './seed';
import type { AppState, ComplementaryActivity } from './types';

/**
 * Motor acadêmico sobre uma situação FICTÍCIA (e2e/fixtures/student-fixture.json). Os totais esperados foram somados à mão a partir da base curricular pública:
 *   obrigatórias aprovadas: 14 (5 do 1º período, 7 do 2º, EEL350 e MAC238) = 20 + 25 + 9 = 54 cr; 330 + 420 + 135 = 885 h
 *   condicionadas: EEL833 + EEL832 = 8 cr, 120 h · restrita: EEI206 = 2 cr, 30 h · livre: SIN001 = 4 cr, 60 h
 *   cursando: EEL420 + FIM230 + EEL480 = 14 cr e EEL831 = 4 cr
 */
const init = () => buildInitialState();
const run = (s: AppState, ...acts: Action[]) => acts.reduce(reduce, s);

it('os testes usam a situação sintética', () => {
  expect(SEED_DATA).toEqual(fixture);
  expect(HAS_SEED).toBe(true);
});

describe('dados iniciais', () => {
  const o = overall(init());
  it('totais gerais', () => {
    expect([o.requiredCredits, o.effectiveCredits, o.remainingCredits]).toEqual([237, 68, 169]);
    expect([o.requiredHours, o.effectiveHours, o.remainingHours]).toEqual([4420, 1095, 3325]);
    expect(o.creditPct).toBeCloseTo(68 / 237, 4);
    expect(o.hoursPct).toBeCloseTo(1095 / 4420, 4);
  });
  it('tabela por categoria', () => {
    const c = o.categories;
    expect([c.obrigatoria.required.credits, c.obrigatoria.effective.credits, c.obrigatoria.remaining.credits]).toEqual([189, 54, 135]);
    expect([c.obrigatoria.required.hours, c.obrigatoria.effective.hours, c.obrigatoria.remaining.hours]).toEqual([3295, 885, 2410]);
    expect([c.condicionada.effective.credits, c.condicionada.effective.hours, c.condicionada.remaining.hours]).toEqual([8, 120, 360]);
    expect([c.restrita.effective.credits, c.restrita.effective.hours, c.restrita.remaining.credits]).toEqual([2, 30, 6]);
    expect([c.livre.effective.credits, c.livre.effective.hours, c.livre.remaining.credits]).toEqual([4, 60, 4]);
    expect([c.ace.required.hours, c.ace.effective.hours, c.ace.required.credits]).toEqual([405, 0, 0]);
  });
  it('18 créditos em andamento (14 obrigatórios + 4 condicionados), que não contam como concluídos', () => {
    expect([o.categories.obrigatoria.enrolled.credits, o.categories.condicionada.enrolled.credits, o.enrolledCredits]).toEqual([14, 4, 18]);
    expect(o.categories.condicionada.approved.credits).toBe(8);
  });
  it('estados iniciais', () => {
    const s = init();
    expect(s.records.EEL356.status).toBe('reprovada');
    expect(s.records.MAC238.status).toBe('aprovada'); // aprovada depois de uma reprovação
    expect(s.records.MAC238.attempts).toHaveLength(1);
    expect(s.otherAttempts.map((a) => a.code)).toEqual(['ZZZ999']);
    expect(Object.values(s.records).filter((r) => r.status === 'planejada')).toHaveLength(0);
    expect(s.activities[0]).toMatchObject({ code: 'EEWX11', status: 'andamento', recognizedHours: 0, expectedHours: 500 });
    expect(OBLIGATORY.filter((c) => s.records[c.code].status === 'aprovada')).toHaveLength(14);
    expect(ACE_CATALOG.find((a) => a.code === 'EEWX11')?.hours).toBe(500);
  });
  it('gavetas iniciais', () => {
    const d = Object.fromEntries(drawerSummaries(init()).map((x) => [x.id, x]));
    expect(d['condicionada-8'].approved).toBe(8);
    expect(d['condicionada-9']).toMatchObject({ approved: 0, enrolled: 4 });
    expect(d['restrita-1'].approved).toBe(2);
    expect(d['livre-9'].approved).toBe(4);
  });
});

describe('estados', () => {
  it('ciclos de mudança de estado não duplicam créditos', () => {
    let s = init();
    for (const st of ['aprovada', 'cursando', 'planejada', 'reprovada', 'pendente', 'aprovada', 'aprovada'] as const) s = run(s, { type: 'setStatus', code: 'EEL315', status: st });
    expect(overall(s).effectiveCredits).toBe(68 + 3);
    s = run(s, { type: 'setStatus', code: 'EEL315', status: 'pendente' });
    expect(overall(s).effectiveCredits).toBe(68);
  });
  it('preserva o histórico de reprovação e fica verde após a aprovação', () => {
    let s = run(init(), { type: 'setStatus', code: 'EEL356', status: 'cursando' });
    expect(s.records.EEL356.attempts.filter((a) => a.result === 'reprovada')).toHaveLength(1);
    s = run(s, { type: 'setStatus', code: 'EEL356', status: 'aprovada' });
    expect(s.records.EEL356.status).toBe('aprovada');
    expect(s.records.EEL356.attempts).toHaveLength(1);
  });
  it('marcar reprovada registra a tentativa uma única vez por semestre', () => {
    const s = run(init(), { type: 'setStatus', code: 'EEL315', status: 'reprovada' }, { type: 'setStatus', code: 'EEL315', status: 'pendente' }, { type: 'setStatus', code: 'EEL315', status: 'reprovada' });
    expect(s.records.EEL315.attempts).toHaveLength(1);
  });
  it('planejar disciplina reprovada mantém o indicador de reprovação', () => {
    const s = run(init(), { type: 'setStatus', code: 'EEL356', status: 'planejada' });
    expect(s.records.EEL356.status).toBe('planejada');
    expect(s.records.EEL356.attempts[0].result).toBe('reprovada');
  });
});

describe('pré-requisitos e correquisitos', () => {
  const com356 = () => run(init(), { type: 'setStatus', code: 'EEL356', status: 'aprovada' });
  it('bloqueada por requisito reprovado e liberada após a aprovação, sem exigir quem a tem como correquisito', () => {
    expect(isBlocked(init(), 'EEL630')).toBe(true);
    expect(availability(com356(), 'EEL630').kind).toBe('disponivel');
  });
  it('potencialmente liberada por disciplina em curso', () => {
    const a = availability(init(), 'EEL525');
    expect(a.kind).toBe('condicional');
    expect(a.conditional).toContain('EEL420');
  });
  it('correquisito: falta, simultâneo e já aprovado', () => {
    expect(availability(init(), 'EEL640')).toMatchObject({ kind: 'bloqueada', coreqMissing: ['EEL630'] });
    const s = run(com356(), { type: 'setStatus', code: 'EEL630', status: 'planejada' }, { type: 'setStatus', code: 'EEL640', status: 'planejada' });
    expect(availability(s, 'EEL640')).toMatchObject({ kind: 'disponivel', coreqSimultaneous: ['EEL630'] });
    expect(availability(run(com356(), { type: 'setStatus', code: 'EEL630', status: 'aprovada' }), 'EEL640').kind).toBe('disponivel');
  });
  it('eletivas sem regra conhecida → não verificada', () => {
    expect(availability(init(), 'EEL818').kind).toBe('nao-verificada');
  });
});

describe('eletivas', () => {
  const cond = (s: AppState) => overall(s).categories.condicionada;
  it('adicionar, mover e remover vínculo sem dupla contagem', () => {
    let s = run(init(), { type: 'linkElective', code: 'EEL811', status: 'aprovada', drawerId: 'condicionada-10' });
    expect(cond(s).approved).toMatchObject({ credits: 12, hours: 180 });
    s = run(s, { type: 'moveElective', code: 'EEL811', drawerId: 'condicionada-9' });
    expect(cond(s).approved.credits).toBe(12);
    s = run(s, { type: 'linkElective', code: 'EEL811', drawerId: 'condicionada-8' });
    expect(cond(s).approved.credits).toBe(12);
    s = run(s, { type: 'unlinkElective', code: 'EEL811' });
    expect(cond(s).approved.credits).toBe(8);
  });
  it('horas e créditos são independentes', () => {
    const s = run(init(), { type: 'linkElective', code: 'EEL418', status: 'aprovada' }); // 4 cr, 75 h
    expect(cond(s).approved).toMatchObject({ credits: 12, hours: 195 });
  });
  it('não move eletiva para gaveta de outra categoria', () => {
    expect(run(init(), { type: 'moveElective', code: 'EEL833', drawerId: 'restrita-1' }).electives.EEL833.drawerId).toBe('condicionada-8');
  });
  it('excedente: mostra, limita o efetivo e transfere só com confirmação, e só para livre escolha', () => {
    let s = init();
    for (const code of ['EEL811', 'EEL812', 'EEL813', 'EEL814', 'EEL815', 'EEL816', 'EEL818']) s = run(s, { type: 'linkElective', code, status: 'aprovada' }); // 8 + 28
    let o = overall(s);
    expect([o.categories.condicionada.approved.credits, o.categories.condicionada.effective.credits, o.categories.condicionada.excess.credits]).toEqual([36, 32, 4]);
    expect(o.categories.livre.effective.credits).toBe(4);
    expect(run(s, { type: 'setCountsToward', code: 'EEL811', target: 'restrita' }).electives.EEL811.countsToward).toBe('condicionada');
    s = run(s, { type: 'setCountsToward', code: 'EEL811', target: 'livre' });
    o = overall(s);
    expect([o.categories.condicionada.effective.credits, o.categories.livre.effective.credits]).toEqual([32, 8]);
    expect(s.electives.EEL811.drawerId.startsWith('livre')).toBe(true);
  });
  it('livre escolha manual só conta se reconhecida', () => {
    let s = run(init(), { type: 'addCustom', course: { code: 'xyz123', name: 'Curso externo', credits: 2, hours: 30, recognized: false }, status: 'aprovada' });
    expect(overall(s).categories.livre.effective.credits).toBe(4);
    expect(overall(s).categories.livre.pendingRecognition.credits).toBe(2);
    s = run(s, { type: 'updateCustom', code: 'XYZ123', patch: { recognized: true } });
    expect(overall(s).categories.livre.effective.credits).toBe(6);
  });
});

describe('atividades complementares', () => {
  const act = (p: Partial<ComplementaryActivity>) => ({ id: 'a1', name: 'IC', category: 'Pesquisa', expectedHours: 100, completedHours: 0, recognizedHours: 0, status: 'planejada' as const, ...p });
  it('somente horas reconhecidas entram no progresso, sem duplicar nem virar crédito', () => {
    const ace = (s: AppState) => overall(s).categories.ace;
    let s = run(init(), { type: 'upsertActivity', activity: act({}) });
    expect([ace(s).effective.hours, ace(s).planned.hours]).toEqual([0, 100]);
    s = run(s, { type: 'upsertActivity', activity: act({ status: 'concluida', completedHours: 100 }) });
    expect([ace(s).effective.hours, ace(s).pendingRecognition.hours]).toEqual([0, 100]);
    s = run(s, { type: 'upsertActivity', activity: act({ status: 'concluida', completedHours: 100, recognizedHours: 40 }) });
    expect(ace(s).effective.hours).toBe(40);
    s = run(s, { type: 'upsertActivity', activity: act({ status: 'reconhecida', completedHours: 100, recognizedHours: 100 }) });
    expect(ace(s).effective.hours).toBe(100);
    expect(s.activities.filter((a) => a.id === 'a1')).toHaveLength(1);
    expect(overall(s).effectiveCredits).toBe(68);
  });
  it('EEWX11 em andamento não conta automaticamente', () => {
    const { ace } = overall(init()).categories;
    expect([ace.effective.hours, ace.enrolled.hours]).toEqual([0, 500]);
  });
});

describe('planejamento', () => {
  it('médias atual e projetada, com meta alterada e reprovação simulada', () => {
    expect(paceNow(init()).avgCredits).toBeCloseTo(169 / 6, 6);
    expect(paceAfterCurrent(init())).toMatchObject({ remainingCredits: 151, avgCredits: 151 / 5 });
    expect(paceNow(init(), 12).avgCredits).toBeCloseTo(169 / 8, 6);
    expect(paceAfterCurrent(init(), 12, ['EEL420']).remainingCredits).toBe(156);
  });
  it('evita divisão por zero quando a meta foi atingida', () => {
    const s = run(init(), { type: 'updateSettings', patch: { targetPeriods: 4 } });
    expect(paceNow(s).avgCredits).toBeNull();
    expect(paceAfterCurrent(s).avgCredits).toBeNull();
  });
  it('simulação não altera o estado real', () => {
    const s = init();
    const antes = JSON.stringify(s);
    withCurrentApproved(s, ['EEL420']);
    paceAfterCurrent(s, 12, ['EEL420']);
    expect(JSON.stringify(s)).toBe(antes);
  });
  it('avanço de período', () => {
    let s = run(init(), { type: 'setStatus', code: 'EEL315', status: 'planejada' }, { type: 'planIn', code: 'EEL315', period: 6 }, { type: 'setStatus', code: 'EEL470', status: 'planejada' });
    const results: Record<string, { result: 'aprovada' | 'reprovada' }> = Object.fromEntries(Object.entries(s.records).filter(([, r]) => r.status === 'cursando').map(([c]) => [c, { result: 'aprovada' as const }]));
    expect(Object.keys(results).sort()).toEqual(['EEL420', 'EEL480', 'EEL831', 'FIM230']);
    results.EEL420 = { result: 'reprovada' };
    s = run(s, { type: 'advancePeriod', results, promote: ['EEL315'], incrementCompleted: true });
    expect(s.settings).toMatchObject({ completedPeriods: 5, currentPeriod: 6, currentTerm: '2027/1' });
    expect([s.records.EEL315.status, s.records.EEL420.status, s.records.EEL470.status]).toEqual(['cursando', 'reprovada', 'planejada']);
    expect(overall(s).effectiveCredits).toBe(68 + 18 - 5);
    const t = run(init(), { type: 'advancePeriod', results: {}, promote: [], incrementCompleted: false });
    expect(t.settings.completedPeriods).toBe(4);
  });
  it('caminho crítico: cadeia de Eletrônica', () => {
    const cp = criticalPath(init());
    expect(cp.minPeriods).toBeGreaterThanOrEqual(4);
    expect(cp.nodes.EEL315.allUnlocks).toEqual(expect.arrayContaining(['EEL410', 'EEL515', 'EEL615']));
    expect(cp.longestChain.length).toBe(cp.minPeriods);
  });
});

describe('persistência', () => {
  const mem = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  it('salva e restaura', () => {
    const st = mem();
    expect(saveState(st, run(init(), { type: 'setStatus', code: 'EEL315', status: 'planejada' }))).toBe(true);
    const r = loadState(st);
    expect(r.source).toBe('storage');
    expect(r.state.records.EEL315.status).toBe('planejada');
  });
  it('exporta e importa backup', () => {
    const { state, errors } = parseBackup(serialize(run(init(), { type: 'setNotes', code: 'EEL315', notes: 'teste' })));
    expect(errors).toEqual([]);
    expect(state!.records.EEL315.notes).toBe('teste');
  });
  it('rejeita arquivo inválido', () => {
    expect(parseBackup('{oops').errors).toHaveLength(1);
    expect(parseBackup(JSON.stringify({ schemaVersion: 1, records: { X: { status: 'zzz', attempts: [] } } })).errors.length).toBeGreaterThan(1);
    expect(parseBackup(JSON.stringify({ ...init(), schemaVersion: 99 })).errors[0]).toMatch(/mais nova/);
    const { boaSnapshot: _b, ...partial } = init();
    expect(parseBackup(JSON.stringify(partial)).errors).toContain('boaSnapshot inválido.');
    expect(parseBackup(JSON.stringify({ ...init(), settings: { ...init().settings, theme: 'neon' } })).errors).toHaveLength(1);
  });
  it('dados corrompidos não são perdidos silenciosamente', () => {
    const st = mem();
    st.setItem(STORAGE_KEY, '{"broken":');
    const r = loadState(st);
    expect(r.source).toBe('recovered');
    expect(r.warning).toBeTruthy();
    expect([...st.m.keys()].some((k) => k.includes('corrompido'))).toBe(true);
  });
});
