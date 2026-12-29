import { describe, expect, it, vi } from 'vitest';
import { reduce, type Action } from './actions';
import { apply, canon, compose, diff, invert, losses, rebase, same, sameChanges } from './changes';
import { breach } from './contract';
import { EMPTY_SEED, buildInitialState } from './seed';
import { DEFEITOS, acao, estado, semente } from './sorteio';
import type { AppState, CourseRecord } from './types';

/** o efeito de cada ação é exatamente o pedido. Sementes fixas: toda falha se repete. Tudo sintético. */
vi.setConfig({ testTimeout: 120_000 }); // propriedades: o tempo depende da máquina, não do resultado
const N = Number(process.env.SORTEIOS_CONTRATO ?? 1200);
const com = (r: CourseRecord, extra: (s: AppState) => void = () => undefined): AppState => {
  const s = buildInitialState(EMPTY_SEED);
  s.settings = { ...s.settings, currentPeriod: 6, completedPeriods: 5, currentTerm: '2026/2' };
  s.records.EEL170 = r;
  extra(s);
  return s;
};
const alvoDe = (a: Action) => ('code' in a ? a.code : 'course' in a ? a.course.code.toUpperCase() : 'EEL170');

describe('contrato × regra acadêmica', () => {
  it('nenhuma ação real é recusada, em estados sorteados (inclusive combinações antigas)', () => {
    const vistos = new Map<string, number>();
    for (let i = 0; i < N; i++) {
      const r = semente(i);
      let s = estado(r);
      for (let k = 0; k < 4; k++) {
        const a = acao(r, s);
        const n = reduce(s, a);
        expect(breach(s, a, n), `semente ${i}, passo ${k}: ${JSON.stringify(a)}\n${canon(s.records[alvoDe(a)])}\n${canon(n.records[alvoDe(a)])}`).toBeNull();
        if (n !== s && !same(n, s)) vistos.set(a.type, (vistos.get(a.type) ?? 0) + 1);
        s = n;
      }
    }
    // o sorteio exercita de verdade todas as ações da interface
    expect(vistos.size).toBe(19);
    for (const [t, c] of vistos) expect(c, t).toBeGreaterThan(N / 100);
  });

  it('defeito que acompanha uma ação real: sempre acusado, dentro ou fora do alvo', () => {
    const contagem = new Map<string, number>();
    for (let i = 0; i < N; i++) {
      const r = semente(100_000 + i);
      const s = estado(r);
      const a = acao(r, s);
      for (const [nome, defeito] of Object.entries(DEFEITOS)) {
        const n = structuredClone(reduce(s, a));
        const certo = canon(n);
        if (!defeito(r, n, alvoDe(a)) || canon(n) === certo) continue;
        expect(breach(s, a, n), `semente ${i}: ${nome} em ${JSON.stringify(a)}`).not.toBeNull();
        contagem.set(nome, (contagem.get(nome) ?? 0) + 1);
      }
    }
    expect([...Object.keys(DEFEITOS)].filter((d) => !contagem.has(d))).toEqual([]);
  });

  /** casos em que um defeito sutil já passou despercebido por uma verificação mais fraca */
  const falha = (o: object = {}) => ({ id: 'h', term: '2024/1', result: 'reprovada' as const, grade: 3, ...o });
  const casos: Array<[string, AppState, Action, (n: AppState) => void]> = [
    ['G1 nota em cursando apaga a reprovação', com({ status: 'cursando', attempts: [falha()] }), { type: 'setGrade', code: 'EEL170', grade: 8 }, (n) => void (n.records.EEL170.attempts = [])],
    ['G2 nota em reprovada de semestre anterior apaga o histórico', com({ status: 'reprovada', attempts: [falha()] }), { type: 'setGrade', code: 'EEL170', grade: 8 }, (n) => void (n.records.EEL170.attempts = [])],
    ['G3 nota em aprovada apaga a reprovação', com({ status: 'aprovada', grade: 6, approvedTerm: '2025/1', attempts: [falha()] }), { type: 'setGrade', code: 'EEL170', grade: 9 }, (n) => void (n.records.EEL170.attempts = [])],
    ['G4 nota em planejada apaga a tentativa', com({ status: 'planejada', attempts: [falha()] }), { type: 'setGrade', code: 'EEL170', grade: 8 }, (n) => void (n.records.EEL170.attempts = [])],
    ['G5 nota com plano futuro apaga a tentativa', com({ status: 'pendente', plannedPeriod: 8, attempts: [falha()] }), { type: 'setGrade', code: 'EEL170', grade: 8 }, (n) => void (n.records.EEL170.attempts = [])],
    ['G6 semestre de aprovação arbitrário', com({ status: 'cursando', attempts: [] }), { type: 'setGrade', code: 'EEL170', grade: 8 }, (n) => void (n.records.EEL170.approvedTerm = '2019/1')],
    ['G7 nota 8 sem aprovar', com({ status: 'cursando', attempts: [] }), { type: 'setGrade', code: 'EEL170', grade: 8 }, (n) => void (n.records.EEL170.status = 'cursando')],
    ['G8 limpar vira zero', com({ status: 'aprovada', grade: 8, attempts: [] }), { type: 'setGrade', code: 'EEL170' }, (n) => void (n.records.EEL170.grade = 0)],
    ['A1 remover zera a nota em vez de remover', com({ status: 'reprovada', attempts: [falha()] }), { type: 'removeAttempt', code: 'EEL170', index: 0 }, (n) => void (n.records.EEL170.attempts = [falha({ grade: 0 })])],
    ['A2 tentativa criada com outros campos', com({ status: 'cursando', attempts: [] }), { type: 'addAttempt', code: 'EEL170', term: '2025/1', result: 'reprovada' }, (n) => Object.assign(n.records.EEL170.attempts[0], { term: '2020/1', grade: 1 })],
    ['A3 situação cria tentativa com nota', com({ status: 'cursando', attempts: [] }), { type: 'setStatus', code: 'EEL170', status: 'reprovada' }, (n) => Object.assign(n.records.EEL170.attempts[0], { grade: 1 })],
    ['A4 plano arbitrário', com({ status: 'pendente', attempts: [] }), { type: 'planIn', code: 'EEL170', period: 9 }, (n) => void (n.records.EEL170.plannedPeriod = 12)],
    ['A5 atividade perde horas e observação', com({ status: 'pendente', attempts: [] }), { type: 'upsertActivity', activity: { id: 'a', name: 'X', category: 'Y', expectedHours: 10, completedHours: 10, recognizedHours: 10, status: 'concluida', notes: 'n' } }, (n) => Object.assign(n.activities[0], { recognizedHours: 0, notes: undefined })],
    ['A6 eletiva para outro grupo', com({ status: 'pendente', attempts: [] }), { type: 'linkElective', code: 'EEL418' }, (n) => void (n.electives.EEL418.countsToward = 'livre')],
    ['A7 encerramento com semestre errado', com({ status: 'cursando', attempts: [] }), { type: 'advancePeriod', results: { EEL170: { result: 'aprovada' } }, promote: [], incrementCompleted: true }, (n) => void (n.settings.currentTerm = '2030/1')],
    ['A8 encerramento promove planejada', com({ status: 'planejada', attempts: [] }), { type: 'advancePeriod', results: {}, promote: [], incrementCompleted: true }, (n) => Object.assign(n.records.EEL170, { status: 'cursando', plannedPeriod: undefined })],
    ['A9 anotação reordena tentativas', com({ status: 'reprovada', attempts: [falha(), falha({ id: 'i', term: '2025/1' })] }), { type: 'setNotes', code: 'EEL170', notes: 'n' }, (n) => void n.records.EEL170.attempts.reverse()],
    ['A10 substituição diferente do arquivo', com({ status: 'pendente', attempts: [] }), { type: 'replace', state: com({ status: 'reprovada', attempts: [falha(), falha({ id: 'i' })] }) }, (n) => void n.records.EEL170.attempts.reverse()],
    ['A11 identidade igual à combinação antiga esconde a remoção', com({ status: 'reprovada', attempts: [falha({ id: '2024/1|reprovada|#1' }), { term: '2024/1', result: 'reprovada' }] }), { type: 'setNotes', code: 'EEL170', notes: 'n' }, (n) => void n.records.EEL170.attempts.pop()],
  ];
  it.each(casos)('%s', (_, s, a, defeito) => {
    const n = reduce(s, a);
    expect(breach(s, a, n)).toBeNull();
    const m = structuredClone(n);
    defeito(m);
    expect(same(m, n)).toBe(false);
    expect(breach(s, a, m)).not.toBeNull();
  });
  it('estado vazio, trocado inteiro ou inalterado depois de uma ação que devia mudar', () => {
    const s = com({ status: 'cursando', attempts: [falha()] });
    const a: Action = { type: 'setGrade', code: 'EEL170', grade: 8 };
    expect(breach(s, a, buildInitialState(EMPTY_SEED))).not.toBeNull();
    expect(breach(s, a, s)).not.toBeNull();
    expect(breach(s, { type: 'replace', state: s }, buildInitialState(EMPTY_SEED))).not.toBeNull();
  });
});

describe('diferença entre estados', () => {
  it('compor, inverter, reaplicar: a mesma história, por qualquer caminho', () => {
    for (let i = 0; i < 400; i++) {
      const r = semente(200_000 + i);
      const a = estado(r);
      let s = a;
      let d = diff(a, a);
      for (let k = 0; k < 6; k++) {
        const n = reduce(s, acao(r, s));
        d = compose(d, diff(s, n))!;
        s = n;
        expect(sameChanges(d, diff(a, s)), `semente ${i}`).toBe(true);
      }
      expect(same(apply(a, d), s) || sameChanges(diff(a, apply(a, d)), d)).toBe(true);
      expect(diff(apply(s, invert(d)), a)).toEqual([]);
      expect(compose(d, invert(d))).toEqual([]);
    }
  });
  it('feito e desfeito não deixa autorização; histórias que não se encaixam não se compõem', () => {
    const s = com({ status: 'aprovada', grade: 8, attempts: [] });
    const limpa = reduce(s, { type: 'setGrade', code: 'EEL170' });
    expect(compose(diff(s, limpa), diff(limpa, s))).toEqual([]);
    const outra = reduce(s, { type: 'setGrade', code: 'EEL170', grade: 5 });
    expect(compose(diff(s, limpa), diff(outra, s))).toBeNull();
  });
  it('reaplicar sobre outra aba: disciplinas diferentes somam; a mesma disciplina fica com a da outra e é relatada', () => {
    const s = com({ status: 'cursando', attempts: [] });
    const minha = diff(s, reduce(s, { type: 'setGrade', code: 'EEL170', grade: 8 }));
    const longe = reduce(s, { type: 'setGrade', code: 'MAC118', grade: 7 });
    const soma = rebase(longe, minha);
    expect([soma.state.records.EEL170.grade, soma.state.records.MAC118.grade, soma.clash]).toEqual([8, 7, []]);
    const perto = reduce(s, { type: 'setNotes', code: 'EEL170', notes: 'da outra' });
    const choque = rebase(perto, minha);
    expect(choque.state).toBe(perto);
    expect(choque.clash.map((c) => c.p)).toEqual(['r/EEL170']);
    expect(rebase(soma.state, minha)).toMatchObject({ applied: [], clash: [] }); // repetir não muda nada
  });
  it('perdas em palavras: só o que some ou é trocado', () => {
    const s = com({ status: 'aprovada', grade: 8, attempts: [{ term: '2024/1', result: 'reprovada', grade: 3 }], notes: 'n' }, (x) => void x.activities.push({ id: 'a', name: 'IC', category: 'P', expectedHours: 1, completedHours: 0, recognizedHours: 0, status: 'planejada' }));
    expect(losses(diff(s, buildInitialState(EMPTY_SEED)))).toEqual(expect.arrayContaining(['EEL170 (situação, nota, tentativa, anotação)', 'atividade IC']));
    expect(losses(diff(buildInitialState(EMPTY_SEED), s)).filter((x) => /EEL170|IC/.test(x))).toEqual([]);
  });
});
