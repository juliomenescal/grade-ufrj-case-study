import { describe, expect, it } from 'vitest';
import { OBLIGATORY } from '../data/curriculum';
import { availability } from './engine';
import { criticalPath } from './graph';
import { buildInitialState } from './seed';
import type { AppState, Status } from './types';

/** situação fictícia: todas as obrigatórias em `base`, com exceções */
function make(base: Status, over: Record<string, Status> = {}): AppState {
  const s = structuredClone(buildInitialState());
  s.electives = {};
  s.customCourses = [];
  s.records = Object.fromEntries(OBLIGATORY.map((c) => [c.code, { status: over[c.code] ?? base, attempts: [] }]));
  return s;
}

/** conta por simulação, sem usar o grafo: a cada período cursa tudo o que os requisitos diretos permitem */
function simulate(s: AppState, assume: boolean) {
  const st = (c: string) => s.records[c].status;
  const done = new Set(OBLIGATORY.map((c) => c.code).filter((c) => st(c) === 'aprovada' || (assume && st(c) === 'cursando')));
  const at: Record<string, number> = {};
  let period = 0;
  while (done.size < OBLIGATORY.length) {
    period++;
    const now = new Set(OBLIGATORY.filter((c) => !done.has(c.code) && (st(c.code) === 'cursando' || c.prerequisites.every((x) => done.has(x)))).map((c) => c.code));
    // correquisito: já cumprido ou no mesmo período
    for (let again = true; again; ) {
      again = false;
      for (const c of OBLIGATORY) if (now.has(c.code) && st(c.code) !== 'cursando' && !c.corequisites.every((x) => done.has(x) || now.has(x))) now.delete(c.code), (again = true);
    }
    if (!now.size) throw new Error('simulação travada');
    for (const c of now) done.add(c), (at[c] = period);
  }
  return { period, at };
}

describe('caminho crítico', () => {
  it('disciplina do meio já aprovada encerra a cadeia: as duas restantes cabem no próximo período', () => {
    const s = make('aprovada', { MAC128: 'pendente', EEL525: 'pendente' });
    expect(availability(s, 'EEL525').kind).toBe('disponivel');
    const cp = criticalPath(s);
    expect(cp.minPeriods).toBe(1);
    expect(cp.nodes.EEL525.earliest).toBe(1);
    expect(cp.nodes.MAC128.chainFromHere).toBe(1);
    expect(cp.nodes.MAC128.allUnlocks).not.toContain('EEL525');
    expect(cp.longestChain).toHaveLength(1);
  });

  it('nada a cumprir: zero períodos, sem cadeia nem disciplina crítica', () => {
    const cp = criticalPath(make('aprovada'));
    expect([cp.minPeriods, cp.longestChain, cp.ranking]).toEqual([0, [], []]);
  });

  it('cursando só conta como cumprida quando a aprovação é suposta', () => {
    const s = make('aprovada', { EEL420: 'cursando', EEL525: 'planejada' });
    expect(criticalPath(s, true).minPeriods).toBe(1);
    const cp = criticalPath(s, false);
    expect(cp.minPeriods).toBe(2);
    expect(cp.longestChain).toEqual(['EEL420', 'EEL525']);
  });

  it('cursando com requisito ainda pendente (quebra de requisito): não espera por ele', () => {
    const s = make('aprovada', { MAC128: 'pendente', EEL420: 'cursando' });
    expect(criticalPath(s, false).minPeriods).toBe(1);
  });

  it('reprovada continua faltando e segura as seguintes', () => {
    const cp = criticalPath(make('aprovada', { EEL420: 'reprovada', EEL525: 'pendente' }));
    expect(cp.longestChain).toEqual(['EEL420', 'EEL525']);
    expect(cp.nodes.EEL420.critical).toBe(true);
  });

  it('correquisito pode ser no mesmo período', () => {
    const cp = criticalPath(make('aprovada', { EEL630: 'pendente', EEL640: 'pendente' }));
    expect(cp.minPeriods).toBe(1);
  });

  it('percurso inteiro pela frente: planejar não encurta a cadeia', () => {
    const full = criticalPath(make('pendente'));
    expect(full.minPeriods).toBe(simulate(make('pendente'), true).period);
    expect(criticalPath(make('planejada')).minPeriods).toBe(full.minPeriods);
  });

  it('300 situações sorteadas: igual à simulação período a período', () => {
    let x = 7;
    const rnd = () => (x = (x * 48271) % 2147483647) / 2147483647;
    const all: Status[] = ['aprovada', 'aprovada', 'aprovada', 'cursando', 'planejada', 'reprovada', 'pendente'];
    for (let i = 0; i < 300; i++) {
      const s = make('pendente', Object.fromEntries(OBLIGATORY.map((c) => [c.code, all[Math.floor(rnd() * all.length)]])));
      for (const assume of [true, false]) {
        const sim = simulate(s, assume);
        const cp = criticalPath(s, assume);
        expect(cp.minPeriods).toBe(sim.period);
        for (const n of cp.ranking) expect(n.earliest, n.code).toBe(sim.at[n.code]);
        // a cadeia mostrada tem de ocupar exatamente os períodos anunciados
        expect(new Set(cp.longestChain.map((c) => sim.at[c])).size).toBe(cp.minPeriods);
      }
    }
  });
});
