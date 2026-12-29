/**
 * Regra ÚNICA de notas, usada pela interface, pelo reducer e pela leitura do estado salvo.
 * Escala da UFRJ: 0 a 10. Nota é sempre opcional: campo vazio = sem nota (nunca confundido com zero).
 */
export const GRADE_MIN = 0;
export const GRADE_MAX = 10;

/** nota armazenável: número finito entre 0 e 10 (inclusive) */
export function isValidGrade(x: unknown): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= GRADE_MIN && x <= GRADE_MAX;
}

/** aprovação por média: nota final igual ou superior a 5,0 (Resolução CEG 15/1971, art. 10) */
export const PASSING_GRADE = 5;
export const resultOf = (grade: number): 'aprovada' | 'reprovada' => (grade >= PASSING_GRADE ? 'aprovada' : 'reprovada');

export type GradeInput = { ok: true; value: number | undefined } | { ok: false; error: string };

/**
 * Converte o texto digitado. Aceita vírgula ou ponto e até 2 casas decimais ("7", "7,5", "9.75", "10").
 * Vazio → sem nota. Qualquer outra coisa (negativo, > 10, texto, "1e1", "Infinity") é rejeitada com mensagem.
 */
export function parseGrade(text: string): GradeInput {
  const t = text.trim();
  if (t === '') return { ok: true, value: undefined };
  if (!/^\d{1,2}([.,]\d{1,2})?$/.test(t)) return { ok: false, error: 'Nota inválida — use um número de 0 a 10 (ex.: 7,5).' };
  const v = Number(t.replace(',', '.'));
  if (!isValidGrade(v)) return { ok: false, error: 'A nota deve estar entre 0 e 10.' };
  return { ok: true, value: v };
}
