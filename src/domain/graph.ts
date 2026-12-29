import { DEPENDENTS, OBLIGATORY } from '../data/curriculum';
import { statusOf } from './engine';
import type { AppState } from './types';

/**
 * Análise de caminho crítico sobre as dependências CONHECIDAS (setas da grade).
 * Pré-requisito: exige período posterior. Correquisito: permite o mesmo período (aresta de peso 0),
 * tratado separadamente para não criar ciclos artificiais.
 */
export interface CriticalInfo {
  code: string;
  /** período relativo (1 = próximo período cursável) mais cedo possível */
  earliest: number;
  /** comprimento da cadeia pendente mais longa que COMEÇA nesta disciplina */
  chainFromHere: number;
  directUnlocks: string[];
  allUnlocks: string[];
  critical: boolean;
}

export interface CriticalPathResult {
  /** estimativa otimista de períodos necessários (sem oferta/horários) */
  minPeriods: number;
  longestChain: string[];
  nodes: Record<string, CriticalInfo>;
  ranking: CriticalInfo[];
}

function topoOrder(): string[] {
  const indeg: Record<string, number> = {};
  const codes = OBLIGATORY.map((c) => c.code);
  for (const c of OBLIGATORY) indeg[c.code] = c.prerequisites.length + c.corequisites.length;
  const q = codes.filter((c) => indeg[c] === 0);
  const out: string[] = [];
  while (q.length) {
    const n = q.shift()!;
    out.push(n);
    for (const d of DEPENDENTS[n] ?? []) if (--indeg[d.code] === 0) q.push(d.code);
  }
  if (out.length !== codes.length) throw new Error('Ciclo detectado no grafo de pré-requisitos.');
  return out;
}

/**
 * Só conta o que falta cumprir: disciplina aprovada está concluída, e o que vinha antes dela deixa de ser etapa de
 * qualquer cadeia (o mesmo critério de `availability`, que olha apenas os requisitos diretos).
 * @param assumeCurrentPass trata disciplinas "cursando" como concluídas ao fim do período atual.
 */
export function criticalPath(state: AppState, assumeCurrentPass = true): CriticalPathResult {
  const order = topoOrder();
  const byCode = Object.fromEntries(OBLIGATORY.map((c) => [c.code, c]));
  const weight = (code: string) => {
    const s = statusOf(state, code);
    if (s === 'aprovada') return 0;
    if (s === 'cursando' && assumeCurrentPass) return 0;
    return 1;
  };
  /** aprovada ou já em curso: não espera mais pelos próprios requisitos */
  const started = (code: string) => weight(code) === 0 || statusOf(state, code) === 'cursando';
  // start[c] = número de períodos futuros que precisam terminar antes de c começar
  const start: Record<string, number> = {};
  const pred: Record<string, string | undefined> = {};
  for (const code of order) {
    const c = byCode[code];
    let s = 0;
    let p: string | undefined;
    if (!started(code)) {
      for (const x of c.prerequisites) if (weight(x) && start[x] + 1 > s) (s = start[x] + 1), (p = x);
      for (const x of c.corequisites) if (start[x] > s) (s = start[x]), (p = x);
    }
    start[code] = s;
    pred[code] = p;
  }
  // cadeia a partir de cada nó (ordem reversa)
  const tail: Record<string, number> = {};
  for (const code of [...order].reverse()) {
    let pre = 0;
    let co = 0;
    for (const d of DEPENDENTS[code] ?? []) {
      if (started(d.code)) continue;
      if (d.type === 'pre') pre = Math.max(pre, tail[d.code]);
      else co = Math.max(co, tail[d.code]); // correquisito pode ocorrer no mesmo período
    }
    tail[code] = weight(code) && Math.max(1 + pre, co);
  }

  const nodes: Record<string, CriticalInfo> = {};
  let minPeriods = 0;
  let end = '';
  for (const code of order) {
    const w = weight(code);
    if (w && start[code] + w > minPeriods) (minPeriods = start[code] + w), (end = code);
    const direct = (DEPENDENTS[code] ?? []).map((d) => d.code).filter((x) => statusOf(state, x) !== 'aprovada');
    const all = new Set<string>();
    const stack = [...(DEPENDENTS[code] ?? []).map((d) => d.code)];
    while (stack.length) {
      const n = stack.pop()!;
      if (all.has(n)) continue;
      if (statusOf(state, n) === 'aprovada') continue; // concluída: o que vem depois dela já não depende desta
      all.add(n);
      for (const d of DEPENDENTS[n] ?? []) stack.push(d.code);
    }
    nodes[code] = { code, earliest: start[code] + 1, chainFromHere: tail[code], directUnlocks: direct, allUnlocks: [...all], critical: false };
  }
  const chain: string[] = [];
  for (let n: string | undefined = end; n; n = pred[n]) if (weight(n)) chain.unshift(n);
  // marca como crítica toda disciplina pendente cuja cadeia iguala o mínimo de períodos
  for (const n of Object.values(nodes)) {
    if (weight(n.code) && start[n.code] + n.chainFromHere >= minPeriods && minPeriods > 1) n.critical = true;
  }
  const ranking = Object.values(nodes)
    .filter((n) => weight(n.code) > 0)
    .sort((a, b) => b.chainFromHere - a.chainFromHere || b.allUnlocks.length - a.allUnlocks.length || a.code.localeCompare(b.code));
  return { minPeriods, longestChain: chain, nodes, ranking };
}
