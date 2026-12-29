import { describe, expect, it } from 'vitest';
import { reduce, type Action } from './actions';
import { STORAGE_KEY, attemptsSig, loadState, readEnvelopeRepair, reconcileRepairs, repairGrades, repairsAfterUserAction, saveState, serialize, type RepairedField } from './persistence';
import { EMPTY_SEED, buildInitialState } from './seed';
import type { AppState, Attempt } from './types';

/** reparo automático nunca vira exclusão de nota válida da nuvem. Dados sintéticos. */
const run = (s: AppState, ...as: Action[]) => as.reduce(reduce, s);
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const mem = (failKey?: RegExp) => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (failKey?.test(k)) throw new DOMException('cota', 'QuotaExceededError');
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
    m,
  };
};
const base = () => run(buildInitialState(EMPTY_SEED), { type: 'setStatus', code: 'EEL170', status: 'aprovada' }, { type: 'setGrade', code: 'EEL170', grade: 8 });
const withAttempts = (atts: Attempt[], status: AppState['records'][string]['status'] = 'reprovada') => {
  const s = base();
  s.records.MAC118 = { ...s.records.MAC118, status, attempts: clone(atts) };
  return s;
};
const R2 = (): Attempt[] => [
  { term: '2025/2', result: 'reprovada', grade: 2 },
  { term: '2026/1', result: 'reprovada', grade: 3 },
];
/** grava `s` no armazenamento com notas inválidas (como versões antigas: NaN → null) nas posições indicadas */
const stored = (s: AppState, mutate: (raw: AppState) => void) => {
  const st = mem();
  saveState(st, s);
  const env = JSON.parse(st.getItem(STORAGE_KEY)!);
  mutate(env.state);
  st.setItem(STORAGE_KEY, JSON.stringify(env));
  return st;
};
/** campo legado (sem id): posição + estrutura do histórico no momento do reparo */
const L = (atts: Attempt[], index: number): RepairedField => ({ code: 'MAC118', index, sig: attemptsSig(atts) });
const strip = (atts: Attempt[]) => atts.map(({ grade: _g, ...a }) => a);

describe('identidade do campo reparado', () => {
  it('tentativa legada: posição + estrutura; tentativa nova: id; nota final: código', () => {
    const st = stored(withAttempts(R2()), (r) => ((r.records.MAC118.attempts[1] as { grade: unknown }).grade = null));
    expect(loadState(st).repaired).toEqual([L(R2(), 1)]);
    const withId = withAttempts([{ id: 'a1', term: '2026/1', result: 'reprovada', grade: 3 }]);
    expect(loadState(stored(withId, (r) => ((r.records.MAC118.attempts[0] as { grade: unknown }).grade = 99))).repaired).toEqual([{ code: 'MAC118', id: 'a1' }]);
    expect(loadState(stored(base(), (r) => ((r.records.EEL170 as { grade: unknown }).grade = null))).repaired).toEqual([{ code: 'EEL170' }]);
  });
  it('toda tentativa criada pelo app recebe id único e imutável', () => {
    let s = run(base(), { type: 'addAttempt', code: 'MAC118', term: '2026/1', result: 'reprovada' }, { type: 'addAttempt', code: 'MAC118', term: '2026/1', result: 'reprovada' });
    const [x, y] = s.records.MAC118.attempts;
    expect(x.id && y.id && x.id !== y.id).toBeTruthy();
    s = run(s, { type: 'setStatus', code: 'MAC118', status: 'cursando' }, { type: 'removeAttempt', code: 'MAC118', index: 0 });
    expect(s.records.MAC118.attempts[0].id).toBe(y.id);
  });
});

describe('reconcileRepairs — só correspondência comprovada restaura; o resto protege', () => {
  const remote = withAttempts(R2());
  const local = (atts: Attempt[]) => withAttempts(atts);
  it('histórico legado intacto nos dois lados → nota restaurada exatamente', () => {
    const out = reconcileRepairs(local([R2()[0], strip(R2())[1]]), remote, [L(R2(), 1)]);
    expect(out.pending).toEqual([]);
    expect(out.state.records.MAC118.attempts[1].grade).toBe(3);
  });
  it('(1ª tentativa removida offline) → inconclusivo, nada transferido', () => {
    const l = local([strip(R2())[1]]);
    const out = reconcileRepairs(l, remote, [L(R2(), 1)]);
    expect(out.pending).toHaveLength(1);
    expect(out.state).toBe(l);
  });
  it('def: duplicar e remover a original → a nova (com id) NUNCA herda a nota', () => {
    const orig: Attempt[] = [{ term: '2026/1', result: 'reprovada', grade: 3 }];
    let s = withAttempts(strip(orig));
    s = run(s, { type: 'addAttempt', code: 'MAC118', term: '2026/1', result: 'reprovada' }, { type: 'removeAttempt', code: 'MAC118', index: 0 });
    const out = reconcileRepairs(s, withAttempts(orig), [L(orig, 0)]);
    expect(out.pending).toHaveLength(1);
    expect(out.state.records.MAC118.attempts[0].grade).toBeUndefined();
  });
  it('remover e recriar com o mesmo período/resultado → inconclusivo', () => {
    let s = withAttempts(strip(R2()));
    s = run(s, { type: 'removeAttempt', code: 'MAC118', index: 1 }, { type: 'addAttempt', code: 'MAC118', term: '2026/1', result: 'reprovada' });
    expect(reconcileRepairs(s, remote, [L(R2(), 1)]).pending).toHaveLength(1);
  });
  it('duas tentativas legadas com a mesma combinação são indistinguíveis → inconclusivo, nada atribuído', () => {
    const two: Attempt[] = [{ term: '2026/1', result: 'reprovada', grade: 3 }, { term: '2026/1', result: 'reprovada', grade: 4 }];
    const out = reconcileRepairs(local(strip(two)), withAttempts(two), [L(two, 0), L(two, 1)]);
    expect(out.pending).toHaveLength(2);
    expect(out.state.records.MAC118.attempts.map((a) => a.grade)).toEqual([undefined, undefined]);
    // revisão F3: nuvem editada por versão antiga (A removida, C recriada) com a mesma estrutura → nada transferido
    const remoteOld: Attempt[] = [{ term: '2026/1', result: 'reprovada', grade: 4 }, { term: '2026/1', result: 'reprovada' }];
    expect(reconcileRepairs(local([{ term: '2026/1', result: 'reprovada' }, two[1]]), withAttempts(remoteOld), [L(two, 0)]).state.records.MAC118.attempts[0].grade).toBeUndefined();
  });
  it('revisão F2: nota final só volta para a MESMA aprovação (período e histórico iguais)', () => {
    const r = withAttempts([], 'aprovada');
    r.records.MAC118.grade = 8;
    r.records.MAC118.approvedTerm = '2026/2';
    let l = clone(r);
    delete l.records.MAC118.grade;
    expect(reconcileRepairs(l, r, [{ code: 'MAC118' }]).state.records.MAC118.grade).toBe(8);
    l = run(l, { type: 'setStatus', code: 'MAC118', status: 'reprovada' }, { type: 'setStatus', code: 'MAC118', status: 'aprovada' });
    const out = reconcileRepairs(l, r, [{ code: 'MAC118' }]);
    expect(out.pending).toEqual([{ code: 'MAC118' }]);
    expect(out.state.records.MAC118.grade).toBeUndefined();
  });
  it('estrutura alterada na NUVEM (outro aparelho) → inconclusivo', () => {
    const r = withAttempts([...R2(), { term: '2026/2', result: 'reprovada', grade: 1 }]);
    expect(reconcileRepairs(local(strip(R2())), r, [L(R2(), 1)]).pending).toHaveLength(1);
  });
  it('tentativa com id: correspondência por id; ausente no aparelho → inconclusivo; ausente na nuvem → só nada a proteger se a nuvem não tiver notas válidas', () => {
    const r = withAttempts([{ term: '2024/1', result: 'reprovada', grade: 1 }, { id: 'k', term: '2026/1', result: 'reprovada', grade: 3 }]);
    const out = reconcileRepairs(local([{ id: 'n', term: '2026/1', result: 'reprovada' }, { id: 'k', term: '2026/1', result: 'reprovada' }]), r, [{ code: 'MAC118', id: 'k' }]);
    expect(out.state.records.MAC118.attempts.map((a) => a.grade)).toEqual([undefined, 3]);
    expect(reconcileRepairs(local([{ id: 'n', term: '2026/1', result: 'reprovada' }]), r, [{ code: 'MAC118', id: 'k' }]).pending).toHaveLength(1);
    expect(reconcileRepairs(local([]), remote, [{ code: 'MAC118', id: 'k' }]).pending).toHaveLength(1); // nuvem com notas válidas sem esse id
    expect(reconcileRepairs(local([]), withAttempts([{ term: '2026/1', result: 'reprovada' }]), [{ code: 'MAC118', id: 'k' }]).pending).toEqual([]);
  });
  it('reprovação seguida de aprovação: nota final e da tentativa, ambas restauradas', () => {
    const r = withAttempts([{ term: '2025/2', result: 'reprovada', grade: 3 }], 'aprovada');
    r.records.MAC118.grade = 7;
    const l = clone(r);
    delete l.records.MAC118.grade;
    delete l.records.MAC118.attempts[0].grade;
    const out = reconcileRepairs(l, r, [{ code: 'MAC118' }, L(r.records.MAC118.attempts, 0)]);
    expect(out.pending).toEqual([]);
    expect(out.state.records.MAC118.grade).toBe(7);
    expect(out.state.records.MAC118.attempts[0].grade).toBe(3);
  });
  it('nuvem sem nota válida (ou sem dados) → nada a proteger, nada inventado', () => {
    const one: Attempt[] = [{ term: '2026/2', result: 'reprovada' }];
    const out = reconcileRepairs(local(one), withAttempts([{ term: '2026/1', result: 'reprovada' }]), [L(one, 0)]);
    expect(out.pending).toEqual([]);
    expect(out.state.records.MAC118.attempts[0].grade).toBeUndefined();
    expect(reconcileRepairs(local([]), null, [L(R2(), 1)]).pending).toEqual([]);
  });
  it('nota final: situação divergente → inconclusivo; valor do usuário prevalece', () => {
    const l = run(base(), { type: 'setStatus', code: 'EEL170', status: 'cursando' });
    delete l.records.EEL170.grade;
    expect(reconcileRepairs(l, base(), [{ code: 'EEL170' }]).pending).toEqual([{ code: 'EEL170' }]);
    const u = run(base(), { type: 'setGrade', code: 'EEL170', grade: 9.5 });
    expect(reconcileRepairs(u, base(), [{ code: 'EEL170' }]).state.records.EEL170.grade).toBe(9.5);
  });
  it('proteção em formato antigo/desconhecido → sempre inconclusiva (nunca descartada)', () => {
    expect(readEnvelopeRepair('{"repair":[{"code":1},{"code":"MAC118","term":"2026/1","result":"reprovada"}]}')).toEqual([{ code: 'MAC118', index: -1, sig: '' }]);
    expect(reconcileRepairs(local(strip(R2())), remote, [{ code: 'MAC118', index: -1, sig: '' }]).pending).toHaveLength(1);
  });
  it('não altera as entradas', () => {
    const l = local(strip(R2()));
    const before = JSON.stringify(l);
    reconcileRepairs(l, remote, [L(R2(), 1)]);
    expect(JSON.stringify(l)).toBe(before);
  });
});

describe('persistência fail-safe: estado reparado nunca é gravado sem a proteção', () => {
  const corruptText = () => {
    const st = stored(base(), (r) => ((r.records.EEL170 as { grade: unknown }).grade = null));
    return st.getItem(STORAGE_KEY)!;
  };
  it('proteção gravada no MESMO envelope do estado e lida na reabertura', () => {
    const r = loadState(stored(base(), (x) => ((x.records.EEL170 as { grade: unknown }).grade = null)));
    const st = mem();
    expect(saveState(st, r.state, r.repaired)).toBe(true);
    const again = loadState(st);
    expect(again.source).toBe('storage');
    expect(again.repaired).toEqual([{ code: 'EEL170' }]);
    expect('grade' in again.state.records.EEL170).toBe(false);
  });
  it('QuotaExceededError ao gravar: o envelope original (inválido) permanece → reabertura repara e protege de novo', () => {
    const original = corruptText();
    const st = mem(/^grade-ufrj-cs:state$/);
    st.m.set(STORAGE_KEY, original);
    const r = loadState(st);
    expect(saveState(st, r.state, r.repaired)).toBe(false);
    expect(st.getItem(STORAGE_KEY)).toBe(original);
    expect(loadState(st).repaired).toEqual([{ code: 'EEL170' }]);
  });
  it('armazenamento indisponível na leitura → nada é marcado como reparado (situação inicial, sem dados para enviar)', () => {
    const broken = { getItem: () => { throw new DOMException('negado', 'SecurityError'); }, setItem: () => undefined };
    const r = loadState(broken as unknown as Storage);
    expect(r.repaired).toBeUndefined();
  });
  it('envelope reparado + nova nota inválida: proteções se somam', () => {
    const st = mem();
    const s = base();
    s.records.MAC118 = { ...s.records.MAC118, status: 'reprovada', attempts: [{ term: '2026/1', result: 'reprovada' }] };
    st.setItem(STORAGE_KEY, serialize(s, [{ code: 'EEL170' }]));
    const env = JSON.parse(st.getItem(STORAGE_KEY)!);
    env.state.records.MAC118.attempts[0].grade = 99;
    st.setItem(STORAGE_KEY, JSON.stringify(env));
    expect(loadState(st).repaired).toEqual([{ code: 'EEL170' }, L([{ term: '2026/1', result: 'reprovada' }], 0)]);
  });
  it('exportação nunca carrega a proteção', () => {
    expect(JSON.parse(serialize(base())).repair).toBeUndefined();
  });
});

/**
 * PROPRIEDADE (determinística, 600 sequências reproduzíveis): nuvem com tentativas legadas e com id (inclusive
 * combinações repetidas); edições legítimas pelo PRÓPRIO reducer (remover, registrar, duplicar e remover a original,
 * mudar situação) antes e depois do reparo; notas corrompidas; reparo; reconciliação. A origem de cada tentativa é
 * rastreada por uma marca (note) que o algoritmo ignora. Invariantes: (1) só a MESMA tentativa recebe a nota da nuvem;
 * (2) tentativa nova nunca recebe nota; (3) nota válida corrompida volta exatamente ou a escrita fica bloqueada.
 */
describe('propriedade: recuperação nunca perde nem transfere nota', () => {
  const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const TERMS = ['2023/1', '2023/2', '2024/1', '2024/2', '2025/1', '2025/2', '2026/1'];
  it('600 sequências', () => {
    let restored = 0;
    let blockedN = 0;
    for (let seed = 1; seed <= 600; seed++) {
      const rnd = rng(seed);
      const pick = <T,>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
      const terms = TERMS.filter(() => rnd() < 0.5).map((t) => (rnd() < 0.25 ? '2026/1' : t));
      const rAtts: Attempt[] = terms.map((t, i) => ({
        ...(rnd() < 0.4 ? { id: `r${i}` } : {}),
        term: t,
        result: rnd() < 0.8 ? 'reprovada' : 'aprovada',
        ...(rnd() < 0.85 ? { grade: Math.round(rnd() * 40) / 10 } : {}),
      }));
      const remote = withAttempts(rAtts);
      const edit = (s: AppState) => {
        for (let k = Math.floor(rnd() * 3); k > 0; k--) {
          const list = s.records.MAC118.attempts;
          const op = pick(['remove', 'add', 'status', 'dup']);
          if (op === 'remove' && list.length) s = reduce(s, { type: 'removeAttempt', code: 'MAC118', index: Math.floor(rnd() * list.length) });
          if (op === 'add') s = reduce(s, { type: 'addAttempt', code: 'MAC118', term: pick(TERMS), result: 'reprovada' });
          if (op === 'status') s = reduce(s, { type: 'setStatus', code: 'MAC118', status: pick(['cursando', 'pendente', 'reprovada', 'planejada'] as const) });
          if (op === 'dup' && list.length) {
            const i = Math.floor(rnd() * list.length);
            const x = list[i];
            s = reduce(s, { type: 'addAttempt', code: 'MAC118', term: x.term, result: x.result });
            if (rnd() < 0.6) s = reduce(s, { type: 'removeAttempt', code: 'MAC118', index: i });
          }
        }
        return s;
      };
      const intended = edit(withAttempts(rAtts.map((a, i) => ({ ...clone(a), note: `o${i}` }))));
      const env = JSON.parse(serialize(intended));
      const corrupted = new Set<string>();
      for (const a of env.state.records.MAC118.attempts as Array<Record<string, unknown>>)
        if ('grade' in a && rnd() < 0.5) {
          a.grade = null;
          if (typeof a.note === 'string') corrupted.add(a.note);
        }
      const rep = repairGrades(JSON.stringify(env));
      if (!rep) continue;
      const after = edit(rep.state); // edições legítimas offline depois do reparo
      const out = reconcileRepairs(after, remote, rep.fields);
      const blocked = out.pending.length > 0;
      if (blocked) blockedN++;
      out.state.records.MAC118.attempts.forEach((a, i) => {
        const o = a.note ? Number(a.note.slice(1)) : null;
        if (a.grade !== after.records.MAC118.attempts[i].grade) {
          restored++;
          expect(o, `seed ${seed}: tentativa nova recebeu nota`).not.toBeNull();
          expect(a.grade, `seed ${seed}: nota de outra tentativa`).toBe(rAtts[o!].grade);
        }
        if (!blocked && o !== null && corrupted.has(a.note!) && rAtts[o].grade !== undefined)
          expect(a.grade, `seed ${seed}: nota válida perdida sem bloqueio`).toBe(rAtts[o].grade);
      });
    }
    expect(restored).toBeGreaterThan(20); // os dois caminhos são de fato exercitados
    expect(blockedN).toBeGreaterThan(20);
  });
});

describe('gate único de escrita remota', () => {
  it('save_state é chamado em UM único lugar (push), sempre depois de writeBlock', async () => {
    const { readFileSync, readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : /\.tsx?$/.test(n) && !/\.test\./.test(n) && files.push(join(d, n))));
    walk('src');
    const calls = files.flatMap((f) => (readFileSync(f, 'utf8').match(/rpc\(\s*'save_state_v2'/g) ?? []).map(() => f));
    expect(calls).toHaveLength(1);
    const src = readFileSync(calls[0], 'utf8');
    const i = src.indexOf("rpc('save_state_v2'");
    expect(src.lastIndexOf('writeBlock(uid, ep, sent', i)).toBeGreaterThan(src.lastIndexOf('const push = useCallback', i));
  });
});

describe('autorização única de remoção de proteção', () => {
  const fields: RepairedField[] = [{ code: 'EEL170' }, { code: 'MAC118', id: 'k' }, { code: 'MAC118', index: 0, sig: '[]' }];
  const st = withAttempts([{ id: 'k', term: '2026/1', result: 'reprovada' }, { term: '2025/2', result: 'reprovada' }]);
  it('só nota final informada e remoção da tentativa de mesmo id removem; todo o resto preserva', () => {
    expect(repairsAfterUserAction(fields, { type: 'setGrade', code: 'EEL170', grade: 9 }, st)).toEqual(fields.slice(1));
    expect(repairsAfterUserAction(fields, { type: 'removeAttempt', code: 'MAC118', index: 0 }, st)).toEqual([fields[0], fields[2]]);
    const keeps: Action[] = [
      { type: 'replace', state: base() }, // importação de backup e restauração do BOA
      { type: 'removeAttempt', code: 'MAC118', index: 1 }, // tentativa legada: identidade não comprovável
      { type: 'setGrade', code: 'MAC118', grade: 5 },
      { type: 'setGrade', code: 'EEL170', grade: undefined }, // limpar a nota não decide sobre o valor da nuvem
      { type: 'setStatus', code: 'EEL170', status: 'cursando' },
      { type: 'addAttempt', code: 'MAC118', term: '2026/1', result: 'reprovada' },
      { type: 'setAttemptGrade', code: 'MAC118', index: 0, expect: st.records.MAC118.attempts[0], grade: 5 }, // editar tentativa não libera a proteção
    ];
    for (const a of keeps) expect(repairsAfterUserAction(fields, a, st), a.type).toBe(fields);
  });
  it('pontos de remoção de proteção são exatamente os auditados (qualquer novo exige revisão)', async () => {
    const { readFileSync } = await import('node:fs');
    const calls = (f: string) => [...readFileSync(f, 'utf8').matchAll(/setRepairs\(([^)]*\)?)\)/g)].map((m) => m[1]);
    // store: autorização única (dispatch), desfazer (volta à proteção anterior, maior), outra aba (adota a proteção gravada)
    expect(calls('src/state/store.tsx')).toEqual(['keep', 'prev.r', 'theirs', 'mergeRepairs(repairRef.current, y.repairs)']);
    // CloudSync: troca de conta (proteção da conta acompanha os dados), estado = nuvem, reconciliação comprovada,
    // "Manter este dispositivo" depois do envio confirmado
    expect(calls('src/sync/CloudSync.tsx')).toEqual(['rep', '[]', 'out.pending', '[]']);
    const { readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const others: string[] = [];
    const walk = (d: string) => readdirSync(d).forEach((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : /\.tsx?$/.test(n) && !/\.test\./.test(n) && others.push(join(d, n))));
    walk('src');
    for (const f of others.filter((x) => !/(store|CloudSync)\.tsx$/.test(x))) expect(calls(f), f).toEqual([]);
    // a cópia local (com a proteção) só é descartada por discardLocalData, que força conflito na próxima sincronização
    const removers = others.filter((f) => /removeItem\((STORAGE_KEY|'grade-ufrj-cs:state')/.test(readFileSync(f, 'utf8')));
    expect(removers.map((f) => f.replace(/\\/g, '/'))).toEqual(['src/ErrorBoundary.tsx']);
    // a proteção só é gravada pelo envelope do store (saveState) e lida no carregamento — sem outros escritores
    for (const f of others.filter((x) => !/(store\.tsx|CloudSync\.tsx|persistence\.ts)$/.test(x))) expect(readFileSync(f, 'utf8'), f).not.toMatch(/saveState\(|repairRef/);
  });
});

describe('descarte da cópia local pela tela de erro (revisão da regra de remoção)', () => {
  it('guarda a cópia, remove o estado e força conflito explícito em vez de envio sobre a nuvem', async () => {
    const { discardLocalData } = await import('../ErrorBoundary');
    const { decide } = await import('../sync/logic');
    const st = mem();
    st.setItem(STORAGE_KEY, 'BRUTO');
    st.setItem('grade-ufrj-cs:sync', JSON.stringify({ userId: 'u', revision: 12, dirty: true, lastSyncedAt: null }));
    expect(discardLocalData(st, 'BRUTO', 1)).toBe(true);
    expect(st.getItem(STORAGE_KEY)).toBeNull();
    expect(st.getItem(`${STORAGE_KEY}:corrompido:1`)).toBe('BRUTO');
    const m = JSON.parse(st.getItem('grade-ufrj-cs:sync')!);
    expect(decide(m, 'u', { revision: 12 })).toBe('conflict');
  });
  it('falha ao gravar → nada removido', async () => {
    const { discardLocalData } = await import('../ErrorBoundary');
    const st = mem(/corrompido|sync/);
    st.m.set(STORAGE_KEY, 'BRUTO');
    expect(discardLocalData(st, 'BRUTO')).toBe(false);
    expect(st.getItem(STORAGE_KEY)).toBe('BRUTO');
  });
});
