import { describe, expect, it } from 'vitest';
import { reduce, type Action } from './actions';
import { accumulatedCr, crHistory } from './cr';
import * as engine from './engine';
import { criticalPath } from './graph';
import { STORAGE_KEY, loadState, parseBackup, serialize } from './persistence';
import { EMPTY_SEED, buildInitialState } from './seed';
import type { AppState } from './types';
import { MAX_TEXT, blockingErrors, inspectState, newIssue, validateState } from './validate';

const vazio = () => buildInitialState(EMPTY_SEED);
/** estado rico e válido, com tudo o que o formato permite */
function rico(): AppState {
  let s = vazio();
  const go = (a: Action) => (s = reduce(s, a));
  go({ type: 'updateSettings', patch: { completedPeriods: 5, currentPeriod: 6 } });
  go({ type: 'setStatus', code: 'EEL170', status: 'aprovada' });
  go({ type: 'setGrade', code: 'EEL170', grade: 9 });
  go({ type: 'setStatus', code: 'EEL280', status: 'cursando' });
  go({ type: 'setGrade', code: 'EEL280', grade: 3 });
  go({ type: 'addAttempt', code: 'EEL280', term: '2031/2', result: 'reprovada' });
  go({ type: 'planIn', code: 'FIT112', period: 9 });
  go({ type: 'addCustom', course: { code: 'ZZX100', name: 'Manual', credits: 4, hours: 60, recognized: true, term: '2033/1' }, status: 'aprovada', grade: 7 });
  go({ type: 'linkElective', code: 'COE471', status: 'planejada' });
  go({ type: 'upsertActivity', activity: { id: 'a1', name: 'Extensão', category: 'Extensão', expectedHours: 40, completedHours: 20, recognizedHours: 10, status: 'andamento' } });
  s.otherAttempts.push({ code: 'XXX999', name: 'Fora da grade', term: '2032/1', result: 'reprovada', grade: 2, credits: 4 });
  s.occurrences.COE471 = 'Inscrição Facultada';
  return s;
}
const copy = (s: AppState) => JSON.parse(JSON.stringify(s)) as AppState;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mut = (f: (s: any) => void) => {
  const s = copy(rico());
  f(s);
  return s;
};
const importa = (x: unknown) => parseBackup(JSON.stringify(x));

describe('exemplos de cópias inválidas', () => {
  it.each<[string, (s: any) => void]>([ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['attempts: [null]', (s) => (s.records.EEL170.attempts = [null])],
    ['versão negativa', (s) => (s.schemaVersion = -1)],
    ['período negativo', (s) => (s.settings.currentPeriod = -7)],
    ['carga preferida negativa', (s) => (s.settings.preferredLoad = -20)],
    ['créditos manuais negativos', (s) => (s.customCourses[0].credits = -4)],
    ['horas manuais negativas', (s) => (s.customCourses[0].hours = -60)],
  ])('%s: importação recusada por inteiro', (_, f) => {
    const r = importa(mut(f));
    expect(r.state).toBeUndefined();
    expect(r.errors.length).toBeGreaterThan(0);
  });
});

describe('estado impeditivo: não importa, não abre e não é enviado', () => {
  it.each<[string, (s: any) => void, RegExp]>([ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['versão zero', (s) => (s.schemaVersion = 0), /não suportad/],
    ['versão fracionária', (s) => (s.schemaVersion = 1.5), /não suportad/],
    ['versão ausente', (s) => delete s.schemaVersion, /versão/],
    ['disciplinas em lista', (s) => (s.records = []), /disciplinas/],
    ['registro nulo', (s) => (s.records.EEL170 = null), /EEL170/],
    ['situação desconhecida', (s) => (s.records.EEL170.status = 'trancada'), /EEL170/],
    ['tentativa sem semestre', (s) => (s.records.EEL170.attempts = [{ result: 'reprovada' }]), /Tentativa.*EEL170, tentativa 1/],
    ['tentativa com resultado desconhecido', (s) => (s.records.EEL170.attempts = [{ term: '2031/1', result: 'x' }]), /Tentativa/],
    ['identificador de tentativa repetido', (s) => (s.records.EEL170.attempts = [{ id: 'a', term: '2031/1', result: 'reprovada' }, { id: 'a', term: '2031/2', result: 'reprovada' }]), /repetido/],
    ['nota acima de 10', (s) => (s.records.EEL170.grade = 11), /Nota inválida: EEL170/],
    ['nota em texto', (s) => (s.records.EEL170.grade = '9'), /Nota inválida/],
    ['nota nula em tentativa', (s) => (s.records.EEL170.attempts = [{ term: '2031/1', result: 'reprovada', grade: null }]), /Nota inválida/],
    ['período planejado negativo', (s) => (s.records.FIT112.plannedPeriod = -3), /planejado/],
    ['período planejado em texto', (s) => (s.records.FIT112.plannedPeriod = '9'), /planejado/],
    ['anotação que não é texto', (s) => (s.records.EEL170.notes = { a: 1 }), /EEL170/],
    ['tentativas demais', (s) => (s.records.EEL170.attempts = Array(201).fill({ term: '2031/1', result: 'reprovada' })), /demais/],
    ['eletiva com gaveta inexistente', (s) => (s.electives.COE471.drawerId = 'x-1'), /Gaveta/],
    ['eletiva desconhecida', (s) => (s.electives.NADA = { code: 'NADA', drawerId: 'livre-9', countsToward: 'livre' }), /desconhecida/],
    ['obrigatória vinculada como eletiva', (s) => (s.electives.EEL170 = { code: 'EEL170', drawerId: 'livre-9', countsToward: 'livre' }), /desconhecida/],
    ['eletiva contando em categoria impossível', (s) => (s.electives.COE471.countsToward = 'restrita'), /incompatível/],
    ['disciplina manual nula', (s) => (s.customCourses = [null]), /manual/],
    ['disciplina manual repetida', (s) => s.customCourses.push({ ...s.customCourses[0] }), /repetido/],
    ['disciplina manual com código do catálogo', (s) => (s.customCourses[0].code = 'EEL170'), /repetido/],
    ['reconhecimento que não é sim/não', (s) => (s.customCourses[0].recognized = 'sim'), /manual/],
    ['atividade nula', (s) => (s.activities = [null]), /Atividade/],
    ['atividade repetida', (s) => s.activities.push({ ...s.activities[0] }), /repetida/],
    ['horas de atividade negativas', (s) => (s.activities[0].recognizedHours = -1), /Horas/],
    ['preferência ausente', (s) => delete s.settings.loadWarning, /Aviso/],
    ['tema desconhecido', (s) => (s.settings.theme = 'azul'), /Tema/],
    ['CR do BOA impossível', (s) => (s.boaSnapshot.cr = 99), /boaSnapshot/],
    ['ocorrência que não é texto', (s) => (s.occurrences.X = {}), /ocorrências/],
    ['tentativa fora da grade nula', (s) => (s.otherAttempts = [null]), /fora da grade/],
    ['créditos negativos fora da grade', (s) => (s.otherAttempts[0].credits = -1), /fora da grade/],
  ])('%s', (_, f, msg) => {
    const s = mut(f);
    expect(blockingErrors(s).join(' ')).toMatch(msg);
    expect(importa(s).state).toBeUndefined();
    const st = new Map([[STORAGE_KEY, JSON.stringify({ app: 'grade-ufrj-cs', state: s })]]);
    const r = loadState({ getItem: (k) => st.get(k) ?? null, setItem: (k, v) => void st.set(k, v) });
    // nota inválida em registro íntegro tem a proteção própria (reparo com marca); todo o resto vai para a recuperação
    if (!r.repaired?.length) expect(r.source).toBe('recovered');
  });
});

describe('valor ajustável: a importação recusa, mas quem já o tinha abre e corrige', () => {
  it.each<[string, (s: any) => void]>([ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['carga desejada negativa', (s) => (s.settings.preferredLoad = -20)],
    ['meta de 150 períodos', (s) => (s.settings.targetPeriods = 150)],
    ['prazo de um bilhão de períodos (a tela publicada aceitava)', (s) => (s.settings.maxPeriods = 1e9)],
    ['prazo fracionário', (s) => (s.settings.maxPeriods = 7.5)],
    ['disciplina manual de 500 créditos', (s) => (s.customCourses[0].credits = 500)],
    ['atividade de um milhão de horas', (s) => (s.activities[0].expectedHours = 1e6)],
  ])('%s', (_, f) => {
    const s = mut(f);
    expect(importa(s).state).toBeUndefined();
    expect(blockingErrors(s)).toEqual([]);
    expect(newIssue(s, reduce(s, { type: 'setStatus', code: 'EEL170', status: 'cursando' }))).toBeNull(); // continua utilizável
    expect(newIssue(rico(), s)).not.toBeNull(); // mas ninguém passa a tê-lo
  });
});

describe('robustez do arquivo', () => {
  it('malformado, não acadêmico, grande demais, aninhado demais ou com chaves perigosas', () => {
    for (const t of ['', '{', 'null', '[]', '"x"', '42', '{"app":"grade-ufrj-cs"}', '{"app":"grade-ufrj-cs","state":[]}', '\u0000']) expect(parseBackup(t).state, t).toBeUndefined();
    expect(parseBackup(' '.repeat(MAX_TEXT + 1)).errors[0]).toMatch(/grande demais/);
    expect(parseBackup('['.repeat(200_000)).state).toBeUndefined();
    const fundo = (n: number) => JSON.parse('{"a":'.repeat(n) + '1' + '}'.repeat(n));
    expect(importa({ ...rico(), extra: fundo(40) }).errors[0]).toMatch(/aninhada demais/);
    for (const k of ['__proto__', 'constructor', 'prototype']) {
      const t = JSON.stringify(rico()).replace('"records":{', `"records":{"${k}":{"status":"aprovada","attempts":[]},`);
      expect(parseBackup(t).errors[0], k).toMatch(/não permitido/);
    }
    expect(({} as Record<string, unknown>).status).toBeUndefined();
    expect(importa({ ...rico(), lixo: Array(200_001).fill(0) }).errors[0]).toMatch(/demais/);
  });
  it('esquema mais novo é recusado com explicação', () => expect(importa({ ...rico(), schemaVersion: 2 }).errors[0]).toMatch(/mais nova/));
  it('nada é corrigido em silêncio: o que passa é idêntico ao arquivo', () => {
    const s = rico();
    expect(importa(s).state).toEqual(JSON.parse(JSON.stringify(s)));
  });
});

describe('compatibilidade: o que é legítimo continua entrando', () => {
  it.each<[string, (s: any) => void]>([ // eslint-disable-line @typescript-eslint/no-explicit-any
    ['estado rico', () => undefined],
    ['tentativas antigas sem identificador, inclusive iguais', (s) => (s.records.EEL170.attempts = Array(3).fill({ term: '2031/1', result: 'reprovada' }))],
    ['oito reprovações na mesma disciplina', (s) => (s.records.EEL170.attempts = Array.from({ length: 8 }, (_, i) => ({ term: `20${30 + i}/1`, result: 'reprovada', grade: 1 })))],
    ['semestre especial, vazio ou digitado de outro jeito', (s) => (s.records.EEL170.attempts = ['2024', '', '2º de 2024'].map((term) => ({ term, result: 'reprovada' })))],
    ['disciplina do histórico fora do catálogo', (s) => (s.records.ABC123 = { status: 'aprovada', grade: 8, attempts: [] })],
    ['aprovada sem nota nem semestre', (s) => (s.records.EEL170 = { status: 'aprovada', attempts: [] })],
    ['reprovada sem tentativa', (s) => (s.records.EEL170 = { status: 'reprovada', attempts: [] })],
    ['nota zero e nota dez', (s) => ((s.records.EEL170.grade = 0), (s.records.EEL280.grade = 10))],
    ['período atual além da meta e do prazo', (s) => Object.assign(s.settings, { currentPeriod: 18, targetPeriods: 10, maxPeriods: 15 })],
    ['integralizados maiores que o atual', (s) => Object.assign(s.settings, { completedPeriods: 9, currentPeriod: 3 })],
    ['carga e prazo zerados', (s) => Object.assign(s.settings, { preferredLoad: 0, loadWarning: 0, maxPeriods: 0 })],
    ['disciplina manual não reconhecida e sem créditos', (s) => Object.assign(s.customCourses[0], { recognized: false, credits: 0, hours: 0 })],
    ['horas reconhecidas acima das previstas', (s) => Object.assign(s.activities[0], { expectedHours: 0, completedHours: 90, recognizedHours: 90 })],
    ['disciplina manual em gaveta restrita', (s) => Object.assign(s.electives.ZZX100, { drawerId: 'restrita-1', countsToward: 'restrita' })],
    ['excedente contando em livre escolha', (s) => (s.electives.COE471.countsToward = 'livre')],
    ['campos opcionais ausentes', (s) => (delete s.customCourses[0].term, delete s.otherAttempts[0].grade, delete s.otherAttempts[0].credits)],
    ['campo desconhecido e inofensivo', (s) => (s.records.EEL170.futuro = 'x')],
  ])('%s', (_, f) => expect(importa(mut(f)).errors).toEqual([]));
  it('grade vazia, envelope do nome antigo do app, estado sem envelope e envelope com campos locais', () => {
    expect(importa(vazio()).errors).toEqual([]);
    expect(importa({ app: 'grade-ufrj-cs-legado', schemaVersion: 1, savedAt: '', state: rico() }).errors).toEqual([]);
    expect(importa(rico()).errors).toEqual([]);
    expect(parseBackup(serialize(rico(), [{ code: 'EEL170' }], 'u', 7)).errors).toEqual([]);
  });
});

// ───────── propriedades (gerador próprio, com semente: falhas são reproduzíveis) ─────────
const rng = (seed: number) => () => ((seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 2 ** 32;
const compute = (s: AppState) => {
  const nums: number[] = [];
  const see = (x: unknown): void => {
    if (typeof x === 'number') nums.push(x);
    else if (x && typeof x === 'object') Object.values(x).forEach(see);
  };
  [engine.overall, engine.categoryTotals, engine.drawerSummaries, engine.paceNow, engine.paceAfterCurrent, engine.canClosePeriod, accumulatedCr, crHistory, (x: AppState) => criticalPath(x, true)].forEach((f) => see(f(s)));
  return nums;
};
describe('propriedades', () => {
  it('qualquer estrago num estado válido é acusado OU inofensivo: os cálculos não quebram nem dão número impossível', () => {
    const r = rng(20261226);
    const junk = [null, undefined, -1, 1e308, NaN, '', 'x', true, [], {}, [null], [[]], { a: 1 }, -0.5, '__proto__', Infinity];
    const base = JSON.stringify(rico());
    let caught = 0;
    for (let n = 0; n < 6000; n++) {
      const s = JSON.parse(base);
      const paths: Array<[Record<string, unknown>, string]> = [];
      const walk = (x: unknown) => {
        if (x && typeof x === 'object')
          for (const k of Object.keys(x)) {
            paths.push([x as Record<string, unknown>, k]);
            walk((x as Record<string, unknown>)[k]);
          }
      };
      walk(s);
      for (let i = 0; i <= r() * 2; i++) {
        const [o, k] = paths[Math.floor(r() * paths.length)];
        if (r() < 0.2) delete o[k];
        else o[k] = junk[Math.floor(r() * junk.length)];
      }
      const text = JSON.stringify(s);
      const { state, errors } = parseBackup(text);
      if (!state) {
        caught++;
        expect(errors.length).toBeGreaterThan(0);
        continue;
      }
      for (const v of compute(state)) expect(Number.isFinite(v), text.slice(0, 200)).toBe(true);
    }
    expect(caught).toBeGreaterThan(3000);
    expect(caught).toBeLessThan(6000);
  });

  it('as ações do app, em qualquer ordem, nunca produzem um estado que o validador recuse', () => {
    const r = rng(7);
    const pick = <T,>(a: readonly T[]) => a[Math.floor(r() * a.length)];
    const codes = ['EEL170', 'EEL280', 'FIT112', 'COE471', 'COE714', 'ZZX100', 'ZZX200'];
    const st = ['aprovada', 'cursando', 'planejada', 'reprovada', 'pendente'] as const;
    for (let seq = 0; seq < 60; seq++) {
      let s = rico();
      for (let i = 0; i < 40; i++) {
        const code = pick(codes);
        const a: Action = pick<() => Action>([
          () => ({ type: 'setStatus', code, status: pick(st) }),
          () => ({ type: 'setGrade', code, grade: pick([undefined, 0, 4.9, 5, 10]) }),
          () => ({ type: 'addAttempt', code, term: pick(['2031/1', '2024', '']), result: pick(['reprovada', 'aprovada'] as const) }),
          () => ({ type: 'removeAttempt', code, index: 0 }),
          () => ({ type: 'planIn', code, period: pick([null, 6, 7, 8, 12]) }),
          () => ({ type: 'linkElective', code, status: pick(st) }),
          () => ({ type: 'unlinkElective', code }),
          () => ({ type: 'moveElective', code, drawerId: pick(['livre-9', 'livre-10', 'condicionada-8', 'x']) }),
          () => ({ type: 'setCountsToward', code, target: pick(['livre', 'condicionada', 'restrita'] as const) }),
          () => ({ type: 'addCustom', course: { code: 'zzx200', name: 'N', credits: 2, hours: 30, recognized: false }, status: pick(st), grade: pick([undefined, 7]) }),
          () => ({ type: 'removeCustom', code: pick(['ZZX100', 'ZZX200']) }),
          () => ({ type: 'updateSettings', patch: { currentPeriod: pick([-3, 0, 4.6, 12]), completedPeriods: pick([-1, 3]) } }),
          () => ({ type: 'advancePeriod', results: { EEL280: { result: pick(['aprovada', 'reprovada'] as const), grade: 6 } }, promote: [], incrementCompleted: r() < 0.5 }),
        ])();
        if (code.startsWith('ZZX') && !s.customCourses.some((c) => c.code === code) && a.type !== 'addCustom' && a.type !== 'removeCustom') continue; // a interface só age sobre disciplinas existentes
        const next = reduce(s, a);
        expect(inspectState(next), JSON.stringify(a)).toEqual([]);
        s = next;
      }
    }
  });

  it('é linear: um histórico cem vezes maior que o típico continua rápido', () => {
    const s = rico();
    for (let i = 0; i < 4000; i++) s.records[`H${i}`] = { status: 'aprovada', grade: 7, attempts: [{ term: '2030/1', result: 'reprovada', grade: 2 }] };
    const t = performance.now();
    expect(validateState(s)).toEqual([]);
    expect(performance.now() - t).toBeLessThan(250);
  });
});

/* ── campos e correção gradual ── */
let semente = 20261226;
const sorte = () => {
  semente = (semente + 0x6d2b79f5) | 0;
  let t = Math.imul(semente ^ (semente >>> 15), 1 | semente);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const um = <T,>(a: T[]) => a[Math.floor(sorte() * a.length)];
/** mesma informação, com as chaves de todos os objetos em outra ordem */
const embaralha = (x: unknown): unknown =>
  Array.isArray(x) ? x.map(embaralha) : x && typeof x === 'object' ? Object.fromEntries(Object.entries(x).map((e) => [sorte(), e] as const).sort((a, b) => a[0] - b[0]).map(([, [k, v]]) => [k, embaralha(v)])) : x;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Dano = [string, (s: any) => void];
const AJUSTAVEIS: Dano[] = [
  ['horas esperadas', (s) => (s.activities[0].expectedHours = 100_001)],
  ['horas cumpridas', (s) => (s.activities[0].completedHours = 5e6)],
  ['meta', (s) => (s.settings.targetPeriods = 101)],
  ['carga', (s) => (s.settings.preferredLoad = -5)],
  ['prazo', (s) => (s.settings.maxPeriods = 1e9)],
  ['prazo fracionário', (s) => (s.settings.maxPeriods = 7.5)],
  ['créditos', (s) => (s.customCourses[0].credits = 101)],
  ['planejado', (s) => (s.records.FIT112.plannedPeriod = 1001)],
];
const IMPEDITIVOS: Dano[] = [
  ['horas em texto', (s) => (s.activities[0].completedHours = 'x')],
  ['horas negativas', (s) => (s.activities[0].recognizedHours = -999)],
  ['nome de atividade', (s) => (s.activities[0].name = 7)],
  ['nota', (s) => (s.records.EEL170.grade = 11)],
  ['horas da manual', (s) => (s.customCourses[0].hours = -1)],
  ['configuração em texto', (s) => (s.settings.loadWarning = '30')],
  ['semestre', (s) => (s.settings.currentTerm = 5)],
  ['gaveta', (s) => (s.electives.COE471.drawerId = 'nenhuma')],
  ['outra', (s) => (s.otherAttempts[0].result = 'x')],
];

describe('um valor ajustável nunca esconde outro impeditivo', () => {
  it('horas altas demais seguidas de texto e de valor negativo', () => {
    const antes = mut((s) => (s.activities[0].expectedHours = 100_001));
    const s = mut((x) => Object.assign(x.activities[0], { expectedHours: 100_001, completedHours: 'invalid', recognizedHours: -999 }));
    expect(blockingErrors(s)).toHaveLength(2);
    expect(inspectState(s)).toHaveLength(3);
    expect(newIssue(antes, s)).not.toBeNull();
    const st = new Map([[STORAGE_KEY, serialize(s)]]);
    expect(loadState({ getItem: (k) => st.get(k) ?? null, setItem: (k, v) => void st.set(k, v) }).source).toBe('recovered');
  });
  it('propriedade: qualquer mistura, em qualquer ordem de campos, tem a classificação do pior problema', () => {
    for (let i = 0; i < 3000; i++) {
      const leves = AJUSTAVEIS.filter(() => sorte() < 0.35);
      const graves = IMPEDITIVOS.filter(() => sorte() < 0.2);
      const s = embaralha(mut((x) => [...leves, ...graves].forEach(([, f]) => f(x))));
      const caso = [...leves, ...graves].map((d) => d[0]).join(', ');
      expect(blockingErrors(s).length > 0, caso).toBe(graves.length > 0);
      expect(validateState(s).length > 0, caso).toBe(leves.length + graves.length > 0);
      if (validateState(s).length) expect(importa(s).state, caso).toBeUndefined();
    }
  });
  it('todo problema encontrado tem identidade única', () => {
    const s = mut((x) => [...AJUSTAVEIS, ...IMPEDITIVOS].forEach(([, f]) => f(x)));
    const ids = inspectState(s).map((i) => i.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('corrigir aos poucos, nunca piorar', () => {
  const com = (patch: object) => mut((s) => Object.assign(s.settings, patch));
  const muda = (a: object, b: object) => newIssue(com(a), com({ ...a, ...b }));
  it('101 → 999 tem a mesma mensagem, mas é recusado', () => {
    const s = com({ targetPeriods: 101 });
    expect(newIssue(s, reduce(s, { type: 'updateSettings', patch: { targetPeriods: 999 } }))).toMatch(/Meta/);
  });
  it.each<[string, object, object, boolean]>([
    ['aproximar do limite', { targetPeriods: 999 }, { targetPeriods: 150 }, true],
    ['corrigir de vez', { targetPeriods: 1e9 }, { targetPeriods: 10 }, true],
    ['negativo menos negativo', { preferredLoad: -9 }, { preferredLoad: -5 }, true],
    ['negativo pior', { preferredLoad: -5 }, { preferredLoad: -9 }, false],
    ['trocar de lado (alto demais → negativo)', { preferredLoad: 5000 }, { preferredLoad: -1 }, false],
    ['fracionário por outro fracionário', { maxPeriods: 7.5 }, { maxPeriods: 7.2 }, false],
    ['fracionário por inteiro', { maxPeriods: 7.5 }, { maxPeriods: 8 }, true],
    ['transferir o problema para outro campo', { targetPeriods: 101 }, { targetPeriods: 10, maxPeriods: 101 }, false],
    ['corrigir um e deixar o outro como estava', { targetPeriods: 101, maxPeriods: 500 }, { targetPeriods: 10 }, true],
    ['corrigir um e piorar o outro', { targetPeriods: 101, maxPeriods: 500 }, { targetPeriods: 10, maxPeriods: 501 }, false],
    ['mexer em outra coisa', { targetPeriods: 101 }, { loadWarning: 20 }, true],
  ])('%s', (_, a, b, ok) => expect(muda(a, b) === null).toBe(ok));
  it('mensagens iguais em entidades diferentes (códigos longos, posições) não se confundem', () => {
    const cod = (c: string) => `DISCIPLINA-MANUAL-DE-NOME-LONGO-${c}`;
    const duas = (x: number, y: number) => mut((s) => s.customCourses.push({ code: cod('A'), name: '', credits: x, hours: 1, recognized: true }, { code: cod('B'), name: '', credits: y, hours: 1, recognized: true }));
    expect(new Set(validateState(duas(500, 500))).size).toBe(1); // a mesma mensagem
    expect(newIssue(duas(500, 4), duas(4, 500))).not.toBeNull();
    expect(newIssue(duas(500, 500), duas(4, 500))).toBeNull();
    expect(newIssue(duas(500, 500), duas(400, 501))).not.toBeNull();
  });
  it('remover a atividade anterior não transforma o problema da seguinte em outro', () => {
    const s = mut((x) => x.activities.push({ ...x.activities[0], id: 'a2', expectedHours: 1e6 }));
    expect(newIssue(s, reduce(s, { type: 'removeActivity', id: 'a1' }))).toBeNull();
  });
  it('propriedade: nenhuma sequência de alterações aceitas aumenta um problema, e sempre dá para chegar a um estado válido', () => {
    const campos = ['completedPeriods', 'currentPeriod', 'targetPeriods', 'maxPeriods', 'preferredLoad', 'loadWarning'] as const;
    for (let i = 0; i < 300; i++) {
      let s = com(Object.fromEntries(campos.map((k) => [k, um([10, 101, 5000, 1e9, 7.5, k === 'maxPeriods' ? -3 : 12])])));
      for (let j = 0; j < 25; j++) {
        const nx = reduce(s, { type: 'updateSettings', patch: { [um([...campos])]: um([-1e9, -5, 0, 3, 7.7, 100, 102, 999, 1e9, 1e300]) } });
        if (newIssue(s, nx)) continue;
        const antes = new Map(inspectState(s).map((x) => [x.id, x.off ?? 1]));
        for (const x of inspectState(nx)) expect(x.off ?? 1).toBeLessThanOrEqual(antes.get(x.id) ?? -1);
        s = nx;
      }
      for (const k of campos) {
        const nx = reduce(s, { type: 'updateSettings', patch: { [k]: 10 } });
        expect(newIssue(s, nx)).toBeNull();
        s = nx;
      }
      expect(validateState(s)).toEqual([]);
    }
  });
});

describe('períodos enormes digitados em versões publicadas: abrem, aparecem limitados e são corrigíveis', () => {
  it.each([1000, 1001, 1e9, 1e21, 1e300])('%s em todas as configurações e num planejamento', (v) => {
    const s = mut((x) => {
      Object.assign(x.settings, { completedPeriods: v, currentPeriod: v, targetPeriods: v, maxPeriods: v });
      x.records.FIT112 = { status: 'pendente', attempts: [], plannedPeriod: v };
    });
    expect(blockingErrors(s)).toEqual([]);
    expect(importa(s).state).toBeUndefined(); // backup continua rejeitado por inteiro
    expect(engine.periodRange(1, v)).toHaveLength(engine.MAX_SHOWN_PERIODS);
    expect(() => [engine.overall(s), engine.paceNow(s), engine.paceAfterCurrent(s), criticalPath(s), engine.availability(s, 'FIT112')]).not.toThrow();
  });
  it('o limite de exibição não corta nada do que é válido', () => {
    expect(engine.periodRange(6, 15)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    expect(engine.periodRange(1, 100)).toHaveLength(100);
    expect(engine.periodRange(7, 6)).toEqual([]);
    expect(engine.periodRange(7, NaN)).toEqual([]);
  });
});
