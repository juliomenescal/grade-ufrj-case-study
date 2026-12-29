import { nextTerm } from './actions';

/** "2026/2", reconhecendo também valores antigos como 2026.2, 2026-2 e 20262; undefined = não é um semestre letivo */
export function parseTerm(text: string): string | undefined {
  const m = /^(\d{4})\s*[/.-]?\s*([12])$/.exec(text.trim());
  return m ? `${m[1]}/${m[2]}` : undefined;
}

/**
 * Semestre seguinte (+1) ou anterior (-1), na mesma sequência do encerramento de período. Um valor antigo fora do formato
 * recomeça no semestre do calendário; nos extremos do formato (ano de 4 dígitos) nada muda.
 */
export function stepTerm(term: string, dir: 1 | -1, today = new Date()): string {
  const now = parseTerm(term);
  if (!now) return `${today.getFullYear()}/${today.getMonth() < 6 ? 1 : 2}`;
  const year = +now.slice(0, 4);
  const to = dir > 0 ? nextTerm(now) : now.endsWith('/2') ? `${now.slice(0, 4)}/1` : `${String(year - 1).padStart(4, '0')}/2`;
  return parseTerm(to) ?? now;
}

/**
 * Período em andamento e semestre letivo andam juntos: `n` períodos adiante são `n` semestres adiante, a partir do par
 * já configurado (sem tabela). Devolve os dois para UMA única alteração. Se o valor atual ou o pedido estiver fora do
 * domínio, só o período segue: a validação de sempre decide, e o semestre não vira um palpite.
 */
export function linkPeriod(s: { currentPeriod: number; currentTerm: string }, period: number): { currentPeriod: number; currentTerm?: string } {
  const from = Math.max(1, Math.round(s.currentPeriod));
  const to = Math.max(1, Math.round(period));
  const term = parseTerm(s.currentTerm);
  if (!term || from > 100 || to > 100) return { currentPeriod: period };
  const i = +term.slice(0, 4) * 2 + (+term.slice(5) - 1) + to - from; // semestres contados em sequência
  const year = Math.floor(i / 2);
  return year < 1000 || year > 9999 ? { currentPeriod: period } : { currentPeriod: to, currentTerm: `${year}/${(i % 2) + 1}` };
}
