import { getCourse } from './engine';
import { isValidGrade } from './grade';
import type { AppState, Attempt, CourseRecord } from './types';

/**
 * CR (de um período) e CRA (acumulado): valores derivados dos registros, nunca armazenados.
 *
 * Metodologia: Resolução CEG 15/1971, arts. 9º a 11, e Manual do Aluno do SIGA/UFRJ (p. 38, 39 e 52): média das notas
 * finais ponderada pelos créditos da disciplina. Toda tentativa com grau entra, inclusive reprovações; ficam fora
 * dispensas (art. 11, parágrafo único), trancamentos, notas "I"/em andamento e atividades sem créditos. O denominador
 * são os créditos das tentativas com grau, e não os integralizados. O CRA não é a média dos CRs semestrais.
 *
 * Cada resultado final conta uma vez:
 * - aprovação: no máximo uma por disciplina (`grade` do registro; na falta dela, a da tentativa aprovada);
 * - reprovação: uma por disciplina e semestre. Vale a nota da própria tentativa; a nota solta no registro de uma
 *   disciplina REPROVADA só completa a reprovação mais recente quando esta não tem nota.
 * Resultado sem nota nunca vira zero: fica fora e é contado em `missing…`, o que torna o valor uma estimativa.
 */
export interface CrSummary {
  /** média ponderada com precisão completa, 0 a 10; null = nenhum resultado com nota */
  value: number | null;
  /** apresentação do SIGA: uma casa decimal, arredondada para o valor mais próximo */
  rounded: number | null;
  /** soma de nota × créditos */
  points: number;
  credits: number;
  /** resultados finais com nota considerados */
  counted: number;
  missingFailures: number;
  missingApprovals: number;
  /** true = há resultados sem nota: o valor pode diferir do oficial */
  estimated: boolean;
}

interface Result {
  code: string;
  term: string;
  kind: Attempt['result'];
  credits: number;
  grade?: number;
}

const valid = (g: unknown) => (isValidGrade(g) ? g : undefined);
/** semestre comparável em ordem de texto; "2024" (período especial, como o SIGA imprime) = "2024/0"; ilegível = '' */
export const normTerm = (t: string | undefined) => {
  const m = /^(\d{4})(?:\/(\d))?$/.exec((t ?? '').trim());
  return m ? `${m[1]}/${m[2] ?? 0}` : '';
};

/** posição da reprovação mais recente (empate: a última registrada); -1 = nenhuma */
export function latestFailure(attempts: Attempt[]): number {
  let at = -1;
  attempts.forEach((a, i) => {
    if (a.result === 'reprovada' && (at < 0 || normTerm(a.term) >= normTerm(attempts[at].term))) at = i;
  });
  return at;
}

function resultsOf(state: AppState, code: string, r: CourseRecord): Result[] {
  const own = valid(r.grade);
  const credits = (c: string) => (getCourse(state, c) ?? getCourse(state, code))?.credits ?? 0;
  const make = (c: string, term: string | undefined, kind: Result['kind'], grade?: number): Result => ({ code: c, term: normTerm(term), kind, credits: credits(c), grade });

  const out: Result[] = [];
  const last = latestFailure(r.attempts);
  r.attempts.forEach((a, i) => {
    if (a.result !== 'reprovada') return;
    const x = make(a.code ?? code, a.term, 'reprovada', valid(a.grade) ?? (i === last && r.status === 'reprovada' ? own : undefined));
    // não se reprova duas vezes na mesma disciplina no mesmo semestre: é o mesmo registro repetido
    const same = x.term && out.find((y) => y.code === x.code && y.term === x.term);
    if (!same) out.push(x);
    else if (x.grade !== undefined) same.grade = x.grade;
  });
  if (last < 0 && r.status === 'reprovada' && own !== undefined) out.push(make(code, undefined, 'reprovada', own));

  const passed = r.attempts.filter((a) => a.result === 'aprovada');
  const graded = passed.filter((a) => valid(a.grade) !== undefined).pop();
  if (r.status === 'aprovada' && (own !== undefined || !graded)) out.push(make(code, r.approvedTerm ?? passed[passed.length - 1]?.term, 'aprovada', own));
  else if (passed.length) {
    const a = graded ?? passed[passed.length - 1];
    out.push(make(a.code ?? code, a.term, 'aprovada', valid(a.grade)));
  }
  return out;
}

function allResults(state: AppState): Result[] {
  const inGrid = Object.entries(state.records).flatMap(([code, r]) => resultsOf(state, code, r));
  // disciplinas fora da grade: só pesam se a nota e os créditos oficiais tiverem sido informados
  const others = state.otherAttempts.map((o): Result => ({ code: o.code, term: normTerm(o.term), kind: o.result, credits: o.credits ?? 1, grade: o.credits ? valid(o.grade) : undefined }));
  return [...inGrid, ...others].filter((x) => x.credits > 0); // atividade sem créditos (ex.: ACE) não pesa
}

function summarize(results: Result[]): CrSummary {
  let hundredths = 0; // soma exata em centésimos: igual em qualquer ordem dos registros, sem arredondar parcelas
  let credits = 0;
  let counted = 0;
  const missing = { reprovada: 0, aprovada: 0 };
  for (const x of results) {
    if (x.grade === undefined) missing[x.kind]++;
    else {
      hundredths += Math.round(x.grade * 100) * x.credits;
      credits += x.credits;
      counted++;
    }
  }
  return {
    value: credits > 0 ? hundredths / 100 / credits : null,
    rounded: credits > 0 ? Math.floor((hundredths + 5 * credits) / (10 * credits)) / 10 : null,
    points: hundredths / 100,
    credits,
    counted,
    missingFailures: missing.reprovada,
    missingApprovals: missing.aprovada,
    estimated: missing.reprovada + missing.aprovada > 0,
  };
}

/** CRA atual */
export const accumulatedCr = (state: AppState): CrSummary => summarize(allResults(state));

export interface CrPeriod {
  term: string;
  /** CR: só os resultados deste semestre */
  cr: CrSummary;
  /** CRA até este semestre: todas as tentativas até ele (não é a média dos CRs) */
  cra: CrSummary;
}
/** Evolução por semestre efetivamente cursado; `undated` = resultados sem semestre registrado, fora da série */
export function crHistory(state: AppState): { periods: CrPeriod[]; undated: number } {
  const all = allResults(state);
  const dated = all.filter((x) => x.term);
  const terms = [...new Set(dated.map((x) => x.term))].sort();
  return {
    periods: terms.map((term) => ({ term, cr: summarize(dated.filter((x) => x.term === term)), cra: summarize(dated.filter((x) => x.term <= term)) })),
    undated: all.length - dated.length,
  };
}
