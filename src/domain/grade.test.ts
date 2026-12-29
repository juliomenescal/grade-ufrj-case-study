import { describe, expect, it } from 'vitest';
import { reduce, type Action } from './actions';
import { isValidGrade, parseGrade } from './grade';
import { loadState, parseBackup, saveState, serialize, STORAGE_KEY } from './persistence';
import { EMPTY_SEED, buildInitialState } from './seed';
import type { AppState } from './types';

/** nota inválida não pode chegar ao estado persistido nem derrubar o histórico na recarga. */
const run = (s: AppState, ...as: Action[]) => as.reduce(reduce, s);
const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
};
/** estado com histórico real (uma aprovada) para provar que nada válido é descartado */
const withHistory = () => run(buildInitialState(EMPTY_SEED), { type: 'setStatus', code: 'EEL170', status: 'aprovada' });
const reload = (s: AppState) => {
  const st = mem();
  saveState(st, s);
  return { ...loadState(st), storage: st };
};
const custom = (grade: number): Action => ({ type: 'addCustom', course: { code: 'LIV001', name: 'Livre', credits: 4, hours: 60, recognized: true }, status: 'aprovada', grade });
const close = (s: AppState, grade: number): AppState => {
  const c = run(s, { type: 'setStatus', code: 'MAC118', status: 'cursando' });
  return reduce(c, { type: 'advancePeriod', results: { MAC118: { result: 'aprovada', grade } }, promote: [], incrementCompleted: true, fromTerm: c.settings.currentTerm });
};

describe('reprodução: entradas inválidas não alcançam o estado salvo', () => {
  for (const bad of [11, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    it(`disciplina manual com nota ${bad}: recarga mantém o histórico`, () => {
      const r = reload(run(withHistory(), custom(bad)));
      expect(r.source).toBe('storage');
      expect(r.state.records.EEL170.status).toBe('aprovada');
    });
    it(`encerramento de período com nota ${bad}: recarga mantém o histórico`, () => {
      const r = reload(close(withHistory(), bad));
      expect(r.source).toBe('storage');
      expect(r.state.records.EEL170.status).toBe('aprovada');
    });
  }
  it('edição de nota fora de 0–10 não é "corrigida" inventando um valor', () => {
    const s = run(withHistory(), { type: 'setGrade', code: 'EEL170', grade: 7 }, { type: 'setGrade', code: 'EEL170', grade: 11 });
    expect(s.records.EEL170.grade).toBe(7); // rejeitada, não vira 10
  });
});

describe('parseGrade: regra única de entrada', () => {
  it.each([
    ['', undefined],
    ['  ', undefined],
    ['0', 0],
    ['10', 10],
    ['7,5', 7.5],
    ['7.5', 7.5],
    ['9,75', 9.75],
    [' 8 ', 8],
  ])('aceita %j → %s', (t, v) => expect(parseGrade(t)).toEqual({ ok: true, value: v }));
  it.each(['-1', '11', '10,5', 'abc', '7,5,1', '1e1', 'NaN', 'Infinity', '7,555', '100', '.5', '5.'])('rejeita %j com mensagem', (t) => {
    const r = parseGrade(t);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/0 a 10|entre 0 e 10/);
  });
  it('zero é nota, vazio é ausência', () => {
    expect(parseGrade('0')).toEqual({ ok: true, value: 0 });
    expect(parseGrade('')).toEqual({ ok: true, value: undefined });
    expect(isValidGrade(0)).toBe(true);
    expect([undefined, null, Number.NaN, -0.01, 10.01, Number.POSITIVE_INFINITY, '7'].some(isValidGrade)).toBe(false);
  });
});

describe('reducer: nenhuma nota inválida entra no estado', () => {
  it('setGrade aceita 0 e 10, remove com vazio e rejeita fora da escala', () => {
    let s = run(withHistory(), { type: 'setGrade', code: 'EEL170', grade: 0 });
    expect(s.records.EEL170).toMatchObject({ status: 'reprovada', attempts: [{ grade: 0 }] }); // zero é nota: reprovação com 0,0
    s = run(s, { type: 'setGrade', code: 'EEL170', grade: 10 });
    expect(s.records.EEL170.grade).toBe(10);
    for (const bad of [-1, 11, Number.NaN, Number.POSITIVE_INFINITY]) expect(reduce(s, { type: 'setGrade', code: 'EEL170', grade: bad })).toBe(s);
    s = run(s, { type: 'setGrade', code: 'EEL170', grade: undefined });
    expect(s.records.EEL170.grade).toBeUndefined();
  });
  it('encerramento com uma nota inválida não aplica nada (nem parcialmente)', () => {
    const c = run(withHistory(), { type: 'setStatus', code: 'MAC118', status: 'cursando' }, { type: 'setStatus', code: 'FIT112', status: 'cursando' });
    const out = reduce(c, { type: 'advancePeriod', results: { MAC118: { result: 'aprovada', grade: 8 }, FIT112: { result: 'reprovada', grade: 12 } }, promote: [], incrementCompleted: true, fromTerm: c.settings.currentTerm });
    expect(out).toBe(c);
  });
  it('encerramento: reprovação sem nota não grava campo vazio; com nota 0 grava 0', () => {
    const c = run(withHistory(), { type: 'setStatus', code: 'MAC118', status: 'cursando' }, { type: 'setStatus', code: 'FIT112', status: 'cursando' });
    const out = reduce(c, { type: 'advancePeriod', results: { MAC118: { result: 'reprovada' }, FIT112: { result: 'reprovada', grade: 0 } }, promote: [], incrementCompleted: true, fromTerm: c.settings.currentTerm });
    expect('grade' in out.records.MAC118.attempts.at(-1)!).toBe(false);
    expect(out.records.FIT112.attempts.at(-1)!.grade).toBe(0);
  });
  it('disciplina manual com nota válida é salva; sem nota não cria o campo', () => {
    const a = run(withHistory(), custom(9.5));
    expect(a.records.LIV001.grade).toBe(9.5);
    const b = run(withHistory(), { type: 'addCustom', course: { code: 'LIV002', name: 'L', credits: 2, hours: 30, recognized: true }, status: 'aprovada' });
    expect('grade' in b.records.LIV002).toBe(false);
  });
});

describe('estado antigo com nota inválida: recuperação segura', () => {
  const legacy = () => {
    const s = run(withHistory(), { type: 'setGrade', code: 'EEL170', grade: 8 }, { type: 'setStatus', code: 'MAC118', status: 'reprovada' });
    const env = JSON.parse(serialize(s));
    env.state.records.EEL170.grade = null; // NaN de versões anteriores vira null no JSON
    env.state.records.MAC118.attempts[0].grade = 99;
    return JSON.stringify(env);
  };
  it('remove só as notas inválidas, mantém todo o resto, avisa e preserva o original', () => {
    const original = legacy();
    const st = mem();
    st.setItem(STORAGE_KEY, original);
    const r = loadState(st);
    expect(r.source).toBe('storage'); // nunca BOA/grade vazia
    expect(r.state.records.EEL170.status).toBe('aprovada');
    expect('grade' in r.state.records.EEL170).toBe(false); // nada inventado
    expect(r.state.records.MAC118.status).toBe('reprovada');
    expect(r.state.records.MAC118.attempts).toHaveLength(1);
    expect('grade' in r.state.records.MAC118.attempts[0]).toBe(false);
    expect(r.warning).toMatch(/EEL170.*MAC118|MAC118.*EEL170/);
    const kept = [...st.m.keys()].find((k) => k.startsWith(`${STORAGE_KEY}:original:`))!;
    expect(st.m.get(kept)).toBe(original); // cópia byte a byte do original
  });
  it('estado com outro defeito além de nota: não é "consertado" (cópia preservada + aviso explícito)', () => {
    const env = JSON.parse(legacy());
    env.state.records.EEL170.status = 'inexistente';
    const st = mem();
    st.setItem(STORAGE_KEY, JSON.stringify(env));
    const r = loadState(st);
    expect(r.source).toBe('recovered');
    expect(r.warning).toMatch(/cópia foi preservada/);
    expect([...st.m.keys()].some((k) => k.startsWith(`${STORAGE_KEY}:corrompido:`))).toBe(true);
  });
  it('importação de backup com nota inválida é rejeitada com o motivo (nada substituído)', () => {
    const r = parseBackup(legacy());
    expect(r.state).toBeUndefined();
    expect(r.errors.join(' ')).toMatch(/Nota inválida/);
  });
});
