import { COURSE_INDEX, DRAWERS } from '../data/curriculum';
import { isValidGrade } from './grade';

/**
 * Validador ÚNICO do estado acadêmico: estrutura, valores e referências. Só acusa, nunca corrige.
 *
 * Dois níveis, porque versões publicadas sempre deixaram a tela de Configurações gravar números sem limite:
 * - impeditivo: nenhuma versão do app produz isto; o estado não abre, não é importado e não é enviado;
 * - ajustável (`soft`): fora do domínio, mas o app funciona e o usuário corrige na tela; abre, não é importado nem enviado.
 *
 * Cada problema tem identidade própria (regra + campo + entidade) e valor: a mensagem é só texto para o usuário, nunca
 * serve para decidir. Um problema ajustável jamais encerra a inspeção: todos os campos são sempre conferidos.
 *
 * Não julga trajetórias (muitas reprovações, períodos fora de ordem, disciplina fora do catálogo no histórico): são
 * legítimas. Regras acadêmicas ficam em engine/actions.
 */
export interface Issue {
  /** regra + caminho + entidade (código, id); estável entre duas inspeções do mesmo dado */
  id: string;
  msg: string;
  soft?: true;
  /** valor ofensivo, para saber se mudou */
  value: string;
  /** distância até o domínio (só nos numéricos): diminuir é corrigir, aumentar é piorar */
  off?: number;
}

export const SUPPORTED_SCHEMA = 1;
/** o armazenamento do navegador não comporta mais que isto; um backup real tem dezenas de kB */
export const MAX_TEXT = 4_000_000;
const MAX_DEPTH = 12; // o formato usa 5 níveis
const MAX_NODES = 200_000;
// folgas de ordens de grandeza sobre o uso real; existem porque os cálculos crescem com estes números
const MAX = { records: 5000, attempts: 200, custom: 500, activities: 2000, other: 1000 };
/** planejar além disto só foi possível com um prazo máximo absurdo digitado nas configurações (telas: ver `periodRange`) */
const PERIOD_MAX = 1000;
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);

const STATUSES = ['aprovada', 'cursando', 'planejada', 'reprovada', 'pendente'];
const RESULTS = ['aprovada', 'reprovada'];
const ACT_STATUSES = ['planejada', 'andamento', 'concluida', 'reconhecida'];
const CATEGORIES = ['condicionada', 'restrita', 'livre'];
const DRAWER_IDS = new Set(DRAWERS.map((d) => d.id));
const known = (code: string) => (Object.prototype.hasOwnProperty.call(COURSE_INDEX, code) ? COURSE_INDEX[code] : undefined);

type Obj = Record<string, unknown>;
export const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isId = (x: unknown): x is string => typeof x === 'string' && x.trim() !== '';
const optStr = (x: unknown) => x === undefined || typeof x === 'string';
const optGrade = (x: unknown) => x === undefined || isValidGrade(x);
/** só o código, curto e sem quebras: aparece em mensagens */
const label = (k: string) => k.replace(/\s+/g, ' ').slice(0, 20) || '(vazio)';

/** chaves perigosas, aninhamento e tamanho: percorre tudo uma vez, sem recursão */
function shape(root: unknown): string | null {
  const stack: Array<[unknown, number]> = [[root, 0]];
  let nodes = 0;
  while (stack.length) {
    const [x, depth] = stack.pop()!;
    if (typeof x !== 'object' || x === null) continue;
    if (depth > MAX_DEPTH) return 'Estrutura aninhada demais.';
    const keys = Object.keys(x);
    nodes += keys.length;
    if (nodes > MAX_NODES) return 'Há registros demais para um histórico acadêmico.';
    for (const k of keys) {
      if (!Array.isArray(x) && DANGEROUS.has(k)) return 'O arquivo contém um campo não permitido.';
      stack.push([(x as Obj)[k], depth + 1]);
    }
  }
  return null;
}

export function inspectState(x: unknown): Issue[] {
  const out: Issue[] = [];
  const add = (id: string, msg: string, value: unknown, more?: Pick<Issue, 'soft' | 'off'>) => void out.push({ id, msg, value: JSON.stringify(value) ?? 'undefined', ...more });
  const bad = (id: string, msg: string, value?: unknown) => add(id, msg, value);
  /** número finito fora do domínio: o lado faz parte da identidade (de alto demais para baixo demais é outro problema) */
  const range = (id: string, msg: string, v: number, min: number, max: number) => {
    if (v < min) add(`${id}:min`, msg, v, { soft: true, off: min - v });
    else if (v > max) add(`${id}:max`, msg, v, { soft: true, off: v - max });
  };
  if (!isObj(x)) return [{ id: 'estado', msg: 'O arquivo não contém um histórico acadêmico.', value: typeof x }];
  // tamanho ou aninhamento abusivo: não dá para inspecionar o resto com segurança
  const s = shape(x);
  if (s) return [{ id: 'forma', msg: s, value: '' }];

  if (!isNum(x.schemaVersion)) bad('versao', 'A versão do formato está ausente.', x.schemaVersion);
  else if (!Number.isInteger(x.schemaVersion) || x.schemaVersion < 1 || x.schemaVersion > SUPPORTED_SCHEMA) bad('versao', `Versão de formato não suportada (${x.schemaVersion}).`, x.schemaVersion);

  // ── disciplinas e tentativas ──
  if (!isObj(x.records)) bad('disciplinas', 'A lista de disciplinas está ausente ou inválida.');
  else {
    const all = Object.entries(x.records);
    if (all.length > MAX.records) bad('disciplinas:total', 'Há disciplinas demais para um histórico acadêmico.', all.length);
    for (const [k, r] of all) {
      const at = label(k);
      const id = `disciplina/${k}`;
      if (!isId(k) || !isObj(r) || !STATUSES.includes(r.status as string) || !Array.isArray(r.attempts)) {
        bad(id, `Registro inválido: ${at}`, r);
        continue;
      }
      if (!optGrade(r.grade)) bad(`${id}/nota`, `Nota inválida: ${at}`, r.grade);
      if (!optStr(r.approvedTerm) || !optStr(r.notes)) bad(`${id}/texto`, `Texto inválido em ${at}`, [r.approvedTerm, r.notes]);
      if (r.plannedPeriod !== undefined) {
        if (!Number.isInteger(r.plannedPeriod) || (r.plannedPeriod as number) < 1) bad(`${id}/planejado`, `Período planejado inválido: ${at}`, r.plannedPeriod);
        else range(`${id}/planejado`, `Período planejado alto demais: ${at}`, r.plannedPeriod as number, 1, PERIOD_MAX);
      }
      if (r.attempts.length > MAX.attempts) bad(`${id}/tentativas`, `Tentativas demais: ${at}`, r.attempts.length);
      const ids = new Set<string>();
      r.attempts.forEach((a: unknown, i) => {
        const n = `${at}, tentativa ${i + 1}`;
        const t = `${id}/tentativa/${i}`;
        if (!isObj(a) || typeof a.term !== 'string' || !RESULTS.includes(a.result as string) || !optStr(a.code) || !optStr(a.note)) return bad(t, `Tentativa acadêmica inválida: ${n}`, a);
        if (!optGrade(a.grade)) bad(`${t}/nota`, `Nota inválida no histórico: ${n}`, a.grade);
        if (a.id === undefined) return;
        if (!isId(a.id)) bad(`${t}/id`, `Identificador de tentativa inválido: ${n}`, a.id);
        else if (ids.has(a.id)) bad(`${t}/id`, `Identificador de tentativa repetido: ${n}`, a.id);
        else ids.add(a.id);
      });
    }
  }

  // ── disciplinas manuais (antes das eletivas, que se referem a elas) ──
  const custom = new Set<string>();
  if (!Array.isArray(x.customCourses)) bad('manuais', 'A lista de disciplinas manuais está ausente ou inválida.');
  else {
    if (x.customCourses.length > MAX.custom) bad('manuais:total', 'Há disciplinas manuais demais.', x.customCourses.length);
    x.customCourses.forEach((c: unknown, i) => {
      if (!isObj(c) || !isId(c.code) || typeof c.name !== 'string' || typeof c.recognized !== 'boolean' || !optStr(c.term) || !optStr(c.notes)) return bad(`manual#${i}`, `Disciplina manual inválida (${i + 1}ª).`, c);
      const at = label(c.code);
      const id = `manual/${c.code}`;
      if (known(c.code) || custom.has(c.code)) bad(`${id}/codigo#${i}`, `Código repetido em disciplina manual: ${at}`, c.code);
      custom.add(c.code);
      if (!isNum(c.credits) || c.credits < 0) bad(`${id}/creditos`, `Créditos inválidos: ${at}`, c.credits);
      else range(`${id}/creditos`, `Créditos altos demais: ${at}`, c.credits, 0, 100);
      if (!isNum(c.hours) || c.hours < 0) bad(`${id}/horas`, `Carga horária inválida: ${at}`, c.hours);
      else range(`${id}/horas`, `Carga horária alta demais: ${at}`, c.hours, 0, 10_000);
    });
  }

  if (!isObj(x.electives)) bad('eletivas', 'A lista de eletivas está ausente ou inválida.');
  else
    for (const [k, l] of Object.entries(x.electives)) {
      const at = label(k);
      const id = `eletiva/${k}`;
      if (!isObj(l) || l.code !== k || typeof l.drawerId !== 'string' || !CATEGORIES.includes(l.countsToward as string)) bad(id, `Vínculo de eletiva inválido: ${at}`, l);
      else {
        if (!DRAWER_IDS.has(l.drawerId)) bad(`${id}/gaveta`, `Gaveta inexistente: ${at}`, l.drawerId);
        const cat = known(k)?.category;
        if (cat ? cat === 'obrigatoria' : !custom.has(k)) bad(`${id}/disciplina`, `Eletiva desconhecida: ${at}`, k);
        // do catálogo: a própria categoria ou livre escolha (única transferência que existe); manual não tem categoria oficial
        else if (cat && l.countsToward !== cat && l.countsToward !== 'livre') bad(`${id}/categoria`, `Categoria de eletiva incompatível: ${at}`, l.countsToward);
      }
    }

  // ── atividades complementares ──
  if (!Array.isArray(x.activities)) bad('atividades', 'A lista de atividades complementares está ausente ou inválida.');
  else {
    if (x.activities.length > MAX.activities) bad('atividades:total', 'Há atividades complementares demais.', x.activities.length);
    const ids = new Set<string>();
    x.activities.forEach((a: unknown, i) => {
      const n = `${i + 1}ª`;
      if (!isObj(a) || !isId(a.id)) return bad(`atividade#${i}`, `Atividade complementar inválida (${n}).`, a);
      const id = `atividade/${a.id}`;
      if (typeof a.name !== 'string' || typeof a.category !== 'string' || !ACT_STATUSES.includes(a.status as string) || ![a.code, a.startDate, a.endDate, a.proofRef, a.notes].every(optStr)) bad(id, `Atividade complementar inválida (${n}).`, a);
      if (ids.has(a.id)) bad(`${id}#${i}`, `Atividade complementar repetida (${n}).`, a.id);
      ids.add(a.id);
      // cada campo é conferido: um valor ajustável num deles não esconde outro impossível
      for (const k of ['expectedHours', 'completedHours', 'recognizedHours'] as const) {
        const h = a[k];
        if (!isNum(h) || h < 0) bad(`${id}/${k}`, `Horas inválidas em atividade complementar (${n}).`, h);
        else range(`${id}/${k}`, `Horas altas demais em atividade complementar (${n}).`, h, 0, 100_000);
      }
    });
  }

  // ── preferências acadêmicas ──
  const st = x.settings;
  if (!isObj(st)) bad('config', 'As configurações acadêmicas estão ausentes ou inválidas.');
  else {
    for (const [k, name, min, max] of [
      ['completedPeriods', 'Períodos integralizados', 0, 100],
      ['currentPeriod', 'Período em andamento', 1, 100],
      ['targetPeriods', 'Meta de conclusão', 1, 100],
      ['maxPeriods', 'Prazo máximo', 0, 100],
      ['preferredLoad', 'Carga desejada', 0, 1000],
      ['loadWarning', 'Aviso de carga alta', 0, 1000],
    ] as const) {
      const v = st[k];
      const id = `config/${k}`;
      const msg = `${name}: use um número${k.endsWith('Load') || k === 'loadWarning' ? '' : ' inteiro'} de ${min} a ${max}.`;
      if (!isNum(v)) bad(id, `${name}: valor ausente ou inválido.`, v);
      else {
        // qualquer número finito pôde ser digitado nas versões publicadas: sempre legível e corrigível, por maior que seja
        range(id, msg, v, min, max);
        if (!Number.isInteger(v) && (k.endsWith('Period') || k.endsWith('Periods'))) add(`${id}:inteiro`, msg, v, { soft: true });
      }
    }
    if (typeof st.currentTerm !== 'string') bad('config/currentTerm', 'Semestre atual ausente ou inválido.', st.currentTerm);
    if (!['system', 'light', 'dark'].includes(st.theme as string)) bad('config/theme', 'Tema inválido.', st.theme);
    if (!['grid', 'period'].includes(st.gridView as string)) bad('config/gridView', 'Modo de visualização inválido.', st.gridView);
  }

  // ── dados históricos do boletim ──
  const b = x.boaSnapshot;
  if (!isObj(b) || typeof b.date !== 'string' || !isValidGrade(b.cr) || !isNum(b.completedPeriods) || b.completedPeriods < 0) bad('boletim', 'boaSnapshot inválido.', b);
  if (!isObj(x.occurrences) || Object.values(x.occurrences).some((o) => typeof o !== 'string')) bad('ocorrencias', 'As ocorrências do BOA estão ausentes ou inválidas.', x.occurrences);
  if (!Array.isArray(x.otherAttempts)) bad('outras', 'A lista de tentativas fora da grade está ausente ou inválida.');
  else {
    if (x.otherAttempts.length > MAX.other) bad('outras:total', 'Há tentativas demais fora da grade.', x.otherAttempts.length);
    x.otherAttempts.forEach((o: unknown, i) => {
      if (!isObj(o) || !isId(o.code) || typeof o.name !== 'string' || typeof o.term !== 'string' || !RESULTS.includes(o.result as string) || (o.credits !== undefined && (!isNum(o.credits) || o.credits < 0 || o.credits > 100)))
        bad(`outra#${i}`, `Tentativa fora da grade inválida (${i + 1}ª).`, o);
      else if (!optGrade(o.grade)) bad(`outra#${i}/nota`, `Nota inválida no histórico: ${label(o.code)}`, o.grade);
    });
  }
  return out;
}

/** regra completa (importação, envio e alterações do usuário). Vazio = válido. */
export const validateState = (x: unknown): string[] => inspectState(x).map((i) => i.msg);
/** só o que impede de abrir (armazenamento local, cópia guardada, resposta da nuvem). Vazio = pode abrir. */
export const blockingErrors = (x: unknown): string[] => inspectState(x).filter((i) => !i.soft).map((i) => i.msg);
/**
 * Problema que impede aplicar uma alteração do usuário (null = pode aplicar). Quem já tem valores antigos fora do domínio
 * pode corrigi-los aos poucos e mexer em qualquer outra coisa; o que não pode é criar um problema novo (nem noutro campo,
 * noutra entidade ou do outro lado do limite) nem piorar um existente. Só a identidade e o valor decidem, nunca a mensagem.
 */
export function newIssue(before: unknown, after: unknown): string | null {
  const found = inspectState(after);
  if (!found.length) return null;
  const old = new Map(inspectState(before).map((i) => [i.id, i]));
  const refused = found.find((i) => {
    const o = old.get(i.id);
    if (!o) return true;
    if (o.value === i.value) return false; // o mesmo problema, intocado
    return !(i.soft && o.soft && i.off !== undefined && o.off !== undefined && i.off < o.off);
  });
  return refused?.msg ?? null;
}
