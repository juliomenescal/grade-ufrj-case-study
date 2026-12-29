import { describe, expect, it } from 'vitest';
import { ACE_CATALOG, ELECTIVES, GRID, OBLIGATORY } from '../data/curriculum';
import { reduce } from './actions';
import { availability, overall } from './engine';
import { criticalPath } from './graph';
import { clearAccountData } from './identity';
import { parseBackup, serialize, THEME_KEY } from './persistence';
import { EMPTY_SEED, buildInitialState } from './seed';

const empty = () => buildInitialState(EMPTY_SEED);

describe('base curricular (pública)', () => {
  it('46 obrigatórias, 189 créditos e 3295 h, todas posicionadas na grade', () => {
    expect(OBLIGATORY).toHaveLength(46);
    expect(OBLIGATORY.reduce((s, c) => s + c.credits, 0)).toBe(189);
    expect(OBLIGATORY.reduce((s, c) => s + c.hours, 0)).toBe(3295);
    expect(Object.keys(GRID).sort()).toEqual(OBLIGATORY.map((c) => c.code).sort());
    for (const c of OBLIGATORY) expect(+c.triplet!.split('-')[0], c.code).toBe(c.credits);
  });
  it('catálogos completos', () => {
    expect(ELECTIVES.filter((c) => c.category === 'condicionada')).toHaveLength(120);
    expect(ELECTIVES.filter((c) => c.category === 'restrita')).toHaveLength(37);
    expect(ACE_CATALOG).toHaveLength(50);
  });
  it('grafo acíclico e requisitos existentes', () => {
    const codes = new Set(OBLIGATORY.map((c) => c.code));
    for (const c of OBLIGATORY) for (const p of [...c.prerequisites, ...c.corequisites]) expect(codes.has(p)).toBe(true);
    expect(() => criticalPath(empty())).not.toThrow();
  });
  it('estado vazio: exigências 237 cr / 4420 h e nada cumprido', () => {
    const o = overall(empty());
    expect([o.requiredCredits, o.requiredHours, o.effectiveCredits, o.effectiveHours]).toEqual([237, 4420, 0, 0]);
  });
  it('correquisito EEL630 → EEL640 (simultâneo)', () => {
    let s = empty();
    for (const c of ['MAC118', 'MAC128', 'EEL350', 'EEL356']) s = reduce(s, { type: 'setStatus', code: c, status: 'aprovada' });
    expect(availability(s, 'EEL640').kind).toBe('bloqueada');
    s = reduce(s, { type: 'setStatus', code: 'EEL630', status: 'planejada' });
    s = reduce(s, { type: 'setStatus', code: 'EEL640', status: 'planejada' });
    expect(availability(s, 'EEL640').kind).toBe('disponivel');
  });
  it('regras incertas aparecem como "a confirmar no SIGA"', () => {
    const r = availability(empty(), 'EEL660').reasons.join(' ');
    expect(r).toMatch(/confirmar no SIGA/);
  });
  it('backup: ida e volta válida', () => {
    expect(parseBackup(serialize(empty())).errors).toEqual([]);
  });
});

describe('privacidade local', () => {
  it('logout com limpeza remove todos os dados acadêmicos e mantém o tema', () => {
    const m = new Map<string, string>([
      ['grade-ufrj-cs:state', '{}'], ['grade-ufrj-cs:sync', '{}'], ['grade-ufrj-cs:backup-antes-da-nuvem', '{}'],
      ['grade-ufrj-cs:state:corrompido:1', '{}'], ['grade-ufrj-cs-legado:state', '{}'], [THEME_KEY, 'dark'], ['outro-app', 'x'],
    ]);
    const st = { get length() { return m.size; }, key: (i: number) => [...m.keys()][i] ?? null, getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
    clearAccountData(st as unknown as Storage, 'A');
    expect([...m.keys()].sort()).toEqual(['grade-ufrj-cs:theme', 'outro-app']);
  });
});
