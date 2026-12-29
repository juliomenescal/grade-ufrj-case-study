import type { AppState } from './types';

/**
 * DIFERENÇA entre dois estados, registro a registro. É a linguagem comum das três camadas: o contrato de
 * cada ação diz quais registros ela muda e para qual valor; o aparelho guarda, junto dos dados, a diferença autorizada e
 * ainda não enviada; o banco recalcula a diferença por conta própria (mesma regra, em SQL) e só grava se for idêntica.
 *
 * Cada registro é comparado INTEIRO (uma disciplina com todas as tentativas, na ordem): nada muda "de carona" num registro
 * que podia mudar. Caminhos: r/disciplina · e/eletiva · c/manual · a/atividade · o/ocorrência · s/configuração · b boletim ·
 * x tentativas fora da grade · v versão · z/qualquer outra seção · p/preferência de exibição (tema, visualização: contam
 * como alteração local, mas não são dado acadêmico e o banco não as confere).
 */
export interface Change {
  p: string;
  /** valor antes; ausente = não existia */
  a?: unknown;
  /** valor depois; ausente = deixou de existir */
  b?: unknown;
}
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
export const PREFS = ['theme', 'gridView'];
export const isPref = (p: string) => p.startsWith('p/');

/** texto canônico: mesma equivalência do jsonb (ordem das chaves e `undefined` não contam; ordem das listas conta) */
export function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => canon(x ?? null)).join()}]`;
  if (!v || typeof v !== 'object') return JSON.stringify(v) ?? '';
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canon(o[k])}`)
    .join()}}`;
}
export const same = (a: unknown, b: unknown) => a === b || canon(a) === canon(b);

export function leaves(s: AppState): Map<string, unknown> {
  const m = new Map<string, unknown>();
  for (const [k, v] of Object.entries(s) as Array<[string, unknown]>) {
    if (v === undefined) continue;
    const each = (prefix: string, o: unknown) => isObj(o) && Object.entries(o).forEach(([c, x]) => x !== undefined && m.set(prefix + c, x));
    if (k === 'records') each('r/', v);
    else if (k === 'electives') each('e/', v);
    else if (k === 'occurrences') each('o/', v);
    else if (k === 'settings' && isObj(v)) for (const [c, x] of Object.entries(v)) x !== undefined && m.set((PREFS.includes(c) ? 'p/' : 's/') + c, x);
    else if (k === 'customCourses' || k === 'activities') (v as Array<Record<string, unknown>>).forEach((x) => m.set((k === 'activities' ? 'a/' : 'c/') + String(k === 'activities' ? x.id : x.code), x));
    else m.set(k === 'boaSnapshot' ? 'b' : k === 'otherAttempts' ? 'x' : k === 'schemaVersion' ? 'v' : `z/${k}`, v);
  }
  return m;
}

export function diff(before: AppState, after: AppState): Change[] {
  if (before === after) return [];
  const a = leaves(before);
  const b = leaves(after);
  const out: Change[] = [];
  for (const [p, v] of a) if (!b.has(p)) out.push({ p, a: v });
  for (const [p, v] of b) {
    if (!a.has(p)) out.push({ p, b: v });
    else if (!same(a.get(p), v)) out.push({ p, a: a.get(p), b: v });
  }
  return out;
}
export const invert = (d: Change[]): Change[] => d.map(({ p, a, b }) => ({ p, ...(b === undefined ? {} : { a: b }), ...(a === undefined ? {} : { b: a }) }));

/**
 * Duas diferenças seguidas viram uma só. O que foi feito e desfeito some: uma operação desfeita não continua autorizando
 * nada. `null` = a segunda não parte de onde a primeira terminou (as duas não descrevem a mesma história).
 */
export function compose(first: Change[], second: Change[]): Change[] | null {
  const m = new Map(first.map((c) => [c.p, c]));
  for (const c of second) {
    const old = m.get(c.p);
    if (!old) {
      m.set(c.p, c);
      continue;
    }
    if (!same(old.b, c.a)) return null;
    if (same(old.a, c.b)) m.delete(c.p);
    else m.set(c.p, { p: c.p, ...(old.a === undefined ? {} : { a: old.a }), ...(c.b === undefined ? {} : { b: c.b }) });
  }
  return [...m.values()];
}
/** as duas descrevem exatamente as mesmas mudanças, com os mesmos valores antes e depois? */
export function sameChanges(x: Change[], y: Change[]): boolean {
  if (x.length !== y.length) return false;
  const m = new Map(y.map((c) => [c.p, c]));
  return m.size === x.length && x.every((c) => m.has(c.p) && same(c.a, m.get(c.p)!.a) && same(c.b, m.get(c.p)!.b));
}

/** aplica valores finais a um estado (cópia). Só para reaplicar, sobre o que outra aba gravou, alterações já autorizadas */
export function apply(s: AppState, changes: Change[]): AppState {
  const n = structuredClone(s) as unknown as Record<string, unknown>;
  const put = (o: Record<string, unknown>, k: string, v: unknown) => (v === undefined ? delete o[k] : (o[k] = structuredClone(v)));
  for (const { p, b } of changes) {
    const kind = p.slice(0, 2);
    const key = p.slice(2);
    if (kind === 'r/') put(n.records as Record<string, unknown>, key, b);
    else if (kind === 'e/') put(n.electives as Record<string, unknown>, key, b);
    else if (kind === 'o/') put(n.occurrences as Record<string, unknown>, key, b);
    else if (kind === 's/' || kind === 'p/') put(n.settings as Record<string, unknown>, key, b);
    else if (kind === 'c/' || kind === 'a/') {
      const [list, id] = kind === 'c/' ? ['customCourses', 'code'] : ['activities', 'id'];
      const xs = n[list] as Array<Record<string, unknown>>;
      const i = xs.findIndex((x) => x[id] === key);
      if (b === undefined) i >= 0 && xs.splice(i, 1);
      else if (i >= 0) xs[i] = structuredClone(b) as Record<string, unknown>;
      else xs.push(structuredClone(b) as Record<string, unknown>);
    } else put(n, p === 'b' ? 'boaSnapshot' : p === 'x' ? 'otherAttempts' : p === 'v' ? 'schemaVersion' : key, b);
  }
  return n as unknown as AppState;
}

/**
 * Reaplica `mine` sobre um estado que mudou por fora. Registro que o outro lado também mudou, para outro valor, NÃO é
 * sobrescrito: fica o dele e volta em `clash`, para o usuário saber.
 */
export function rebase(onto: AppState, mine: Change[]): { state: AppState; applied: Change[]; clash: Change[] } {
  const now = leaves(onto);
  const applied: Change[] = [];
  const clash: Change[] = [];
  for (const c of mine) {
    if (same(now.get(c.p), c.b)) continue; // já está lá
    (same(now.get(c.p), c.a) ? applied : clash).push(c);
  }
  return { state: applied.length ? apply(onto, applied) : onto, applied, clash };
}

/** disciplina que só existe na lista, sem nada registrado */
const blank = (v: unknown) => same(v, { status: 'pendente', attempts: [] });

type Rec = { status?: string; grade?: number; attempts?: Array<{ grade?: number }>; notes?: string };
/** o que um conjunto de mudanças tira ou troca, em palavras (para o usuário decidir sabendo). Acréscimos não aparecem */
export function losses(d: Change[]): string[] {
  const out: string[] = [];
  if (d.some((c) => c.p.startsWith('s/') && c.a !== undefined)) out.push('configurações');
  for (const { p, a, b } of d) {
    if (p.startsWith('s/') || isPref(p) || a === undefined || blank(a)) continue;
    const key = p.slice(2);
    if (p.startsWith('r/')) {
      const x = a as Rec;
      const y = (b ?? {}) as Rec;
      const grades = (r: Rec) => [r.grade, ...(r.attempts ?? []).map((t) => t.grade)].filter((g) => g !== undefined);
      const what = [
        b === undefined || (x.status !== y.status && (x.status === 'aprovada' || x.status === 'reprovada')) ? 'situação' : '',
        !grades(x).every((g) => grades(y).includes(g)) ? 'nota' : '',
        (x.attempts ?? []).length > (y.attempts ?? []).length ? 'tentativa' : '',
        x.notes && x.notes !== y.notes ? 'anotação' : '',
      ].filter(Boolean);
      if (what.length) out.push(`${key} (${what.join(', ')})`);
    } else if (b === undefined) {
      const label = { 'e/': 'eletiva', 'c/': 'disciplina manual', 'o/': 'ocorrência' }[p.slice(0, 2)];
      out.push(p.startsWith('a/') ? `atividade ${(a as { name?: string }).name || key}` : `${label ?? 'seção'} ${key}`);
    } else if (/^[ca]\//.test(p)) out.push(`${p.startsWith('a/') ? 'atividade' : 'disciplina manual'} ${(a as { name?: string }).name || key}`);
    else if (p === 'x') out.push('tentativas fora da grade');
  }
  return out;
}
const SITUACAO: Record<string, string> = { aprovada: 'Aprovada', cursando: 'Cursando', planejada: 'Planejada', reprovada: 'Reprovada', pendente: 'Pendente' };
/** os dois valores de um registro em disputa, em palavras que os distingam */
export function describe({ p, a, b }: Change): { p: string; name: string; here: string; there: string } {
  const text = (v: unknown) => {
    if (v === undefined) return 'sem registro';
    if (!p.startsWith('r/')) return isObj(v) ? 'com registro' : String(v);
    const r = v as Rec;
    const n = r.attempts?.length ?? 0;
    return [SITUACAO[r.status ?? ''] ?? r.status, r.grade === undefined ? '' : `nota ${String(r.grade).replace('.', ',')}`, n ? `${n} tentativa${n > 1 ? 's' : ''}` : '', r.notes ? `anotação “${r.notes.length > 40 ? `${r.notes.slice(0, 40)}…` : r.notes}”` : ''].filter(Boolean).join(', ');
  };
  const [here, there] = [text(a), text(b)];
  const name = p.startsWith('s/') ? 'configurações' : { b: 'boletim', x: 'tentativas fora da grade', v: 'versão dos dados' }[p] ?? (((a ?? b) as { name?: string } | undefined)?.name || p.slice(2));
  return { p, name, here, there: here === there ? `${there}, com outros detalhes` : there };
}
/** o que um conjunto de mudanças acrescenta ou atualiza sem tirar nada (o complemento de `losses`) */
export function gains(d: Change[]): string[] {
  const out = d.filter((c) => !isPref(c.p) && !losses([c]).length).map(({ p, a, b }) => {
    const x = (b ?? a) as { name?: string } | undefined;
    if (p.startsWith('s/')) return 'configurações';
    if (/^[ca]\//.test(p)) return x?.name || p.slice(2);
    return { b: 'boletim', x: 'tentativas fora da grade', v: 'versão dos dados' }[p] ?? p.slice(2);
  });
  return [...new Set(out)];
}
