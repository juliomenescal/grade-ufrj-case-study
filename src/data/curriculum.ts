import catalog from './catalog.json';
import type { CategoryId, Course, Drawer, ElectiveCategoryId } from '../domain/types';

/**
 * Base curricular imutável.
 * - Créditos, carga horária e período recomendado: documentos do curso (fonte prioritária).
 * - Posição (col = período, row = linha), nome curto, tripla de créditos e setas: mapa de disciplinas do curso.
 */

interface GridSpec {
  name: string;
  col: number;
  row: number;
  triplet: string;
  pre?: string[];
  co?: string[];
}

// Setas reconstruídas a partir da imagem (cada seta = pré-requisito da disciplina de destino).
export const GRID: Record<string, GridSpec> = {
  // 1º período
  EEL170: { name: 'Computação I', col: 1, row: 0, triplet: '5-4-1' },
  MAC118: { name: 'Cálculo I', col: 1, row: 1, triplet: '6-6-0' },
  FIT112: { name: 'Física I', col: 1, row: 2, triplet: '4-4-0' },
  FIS111: { name: 'Física Experimental I', col: 1, row: 3, triplet: '1-0-1' },
  IQG111: { name: 'Química', col: 1, row: 4, triplet: '4-4-0' },
  // 2º período
  EEL270: { name: 'Computação II', col: 2, row: 0, triplet: '5-4-1', pre: ['EEL170'] },
  MAC128: { name: 'Cálculo II', col: 2, row: 1, triplet: '4-4-0', pre: ['MAC118'] },
  FIT122: { name: 'Física II', col: 2, row: 2, triplet: '4-4-0', pre: ['MAC118', 'FIT112'] },
  FIS121: { name: 'Física Experimental II', col: 2, row: 3, triplet: '1-0-1', pre: ['FIT112', 'FIS111'] },
  EEL280: { name: 'Circuitos Lógicos', col: 2, row: 4, triplet: '5-4-1' },
  MAE125: { name: 'Álgebra Linear II', col: 2, row: 5, triplet: '4-4-0' },
  EEH210: { name: 'Engenharia e Meio Ambiente', col: 2, row: 6, triplet: '2-2-0' },
  // 3º período
  MAC238: { name: 'Cálculo III', col: 3, row: 1, triplet: '4-4-0', pre: ['MAC128'] },
  FIM230: { name: 'Física III', col: 3, row: 2, triplet: '4-4-0', pre: ['MAC128', 'FIT112'] },
  FIN231: { name: 'Física Experimental III', col: 3, row: 3, triplet: '1-0-1', pre: ['FIS121'] },
  EEL350: { name: 'Sistemas Lineares I', col: 3, row: 4, triplet: '5-4-1', pre: ['MAC128'] },
  EEL356: { name: 'Métodos Matemáticos', col: 3, row: 5, triplet: '4-4-0', pre: ['MAC128'] },
  EEG105: { name: 'Sistemas Projetivos', col: 3, row: 6, triplet: '4-3-1' },
  // 4º período
  EEL315: { name: 'Eletrônica I', col: 4, row: 0, triplet: '3-2-1' },
  FIM240: { name: 'Física IV', col: 4, row: 2, triplet: '4-4-0', pre: ['MAC238', 'FIM230'] },
  FIN241: { name: 'Física Experimental IV', col: 4, row: 3, triplet: '1-0-1', pre: ['FIM230', 'FIN231'] },
  EEL420: { name: 'Circuitos Elétricos I', col: 4, row: 4, triplet: '5-4-1', pre: ['EEL350'] },
  EEL480: { name: 'Sistemas Digitais', col: 4, row: 5, triplet: '5-4-1', pre: ['EEL280'] },
  EEL470: { name: 'Algoritmos e Estruturas de Dados', col: 4, row: 6, triplet: '5-4-1' },
  // 5º período
  EEL410: { name: 'Eletrônica II', col: 5, row: 0, triplet: '5-4-1', pre: ['EEL315', 'EEL420'] },
  EEL535: { name: 'Teoria Eletromag. II', col: 5, row: 3, triplet: '5-4-1', pre: ['FIM230', 'FIN231'] },
  EEL525: { name: 'Circuitos Elétricos II', col: 5, row: 4, triplet: '5-4-1', pre: ['EEL420'] },
  EEL555: { name: 'Sistemas Lineares II', col: 5, row: 5, triplet: '5-4-1', pre: ['EEL350'] },
  EEL580: { name: 'Arquitetura de Computadores', col: 5, row: 6, triplet: '5-4-1' },
  // 6º período
  EEL515: { name: 'Eletrônica III', col: 6, row: 0, triplet: '5-4-1', pre: ['EEL410'] },
  EEL660: { name: 'Controle Linear I', col: 6, row: 3, triplet: '5-4-1', pre: ['EEL350'] },
  EEL640: { name: 'Comunicações I', col: 6, row: 4, triplet: '5-4-1', pre: ['EEL350'], co: ['EEL630'] },
  EEL630: { name: 'Modelos Probabilísticos', col: 6, row: 5, triplet: '4-4-0', pre: ['EEL350', 'EEL356'] },
  EEL670: { name: 'Linguagens de Programação', col: 6, row: 6, triplet: '5-4-1' },
  // 7º período
  EEL615: { name: 'Eletrônica IV', col: 7, row: 0, triplet: '5-4-1', pre: ['EEL515'] },
  EELX00: { name: 'Projeto Integrado', col: 7, row: 1, triplet: '1-0-1' },
  EEL760: { name: 'Controle Linear II', col: 7, row: 3, triplet: '5-4-1', pre: ['EEL660'] },
  EEL740: { name: 'Comunicações II', col: 7, row: 4, triplet: '5-4-1', pre: ['EEL640', 'EEL630'] },
  EEL711: { name: 'Processamento de Sinais', col: 7, row: 5, triplet: '5-4-1', pre: ['EEL525', 'EEL555'] },
  EEL770: { name: 'Sistemas Operacionais', col: 7, row: 6, triplet: '5-4-1' },
  // 8º período
  EEL710: { name: 'Instrumentação e Técnicas de Medidas', col: 8, row: 1, triplet: '5-4-1', pre: ['EEL515'] },
  EEE387: { name: 'Conversão de Energia', col: 8, row: 2, triplet: '5-4-1', pre: ['FIM230', 'FIN231', 'EEL525'] },
  EEWX00: { name: 'Projeto de Graduação', col: 8, row: 3, triplet: '4-0-4' },
  // 9º período
  EEI312: { name: 'Economia', col: 9, row: 2, triplet: '4-3-1' },
  // 10º período
  EEWU00: { name: 'Estágio Obrigatório', col: 10, row: 2, triplet: '2-0-2' },
  EEI321: { name: 'Organização das Indústrias', col: 10, row: 3, triplet: '4-3-1' },
};

/**
 * Setas reconstruídas da imagem cuja leitura ainda depende de confirmação no SIGA.
 * São usadas no planejamento, mas a interface as identifica como "a confirmar".
 */
export const UNCONFIRMED_EDGES = new Set(['EEL350>EEL660', 'EEL350>EEL640', 'EEL350>EEL630', 'EEL525>EEE387', 'FIN231>EEE387', 'FIM230>EEE387']);
export const isUnconfirmed = (from: string, to: string) => UNCONFIRMED_EDGES.has(`${from}>${to}`);

/** Gavetas de eletivas, conforme os blocos "Optativas" da grade. */
export const DRAWERS: Drawer[] = [
  { id: 'restrita-1', category: 'restrita', period: 1, targetCredits: 2, layout: { col: 1, row: 5 } },
  { id: 'condicionada-8', category: 'condicionada', period: 8, targetCredits: 12, layout: { col: 8, row: 4 } },
  { id: 'restrita-8', category: 'restrita', period: 8, targetCredits: 2, layout: { col: 8, row: 5 } },
  { id: 'restrita-9', category: 'restrita', period: 9, targetCredits: 4, layout: { col: 9, row: 3 } },
  { id: 'condicionada-9', category: 'condicionada', period: 9, targetCredits: 12, layout: { col: 9, row: 4 } },
  { id: 'livre-9', category: 'livre', period: 9, targetCredits: 4, layout: { col: 9, row: 5 } },
  { id: 'condicionada-10', category: 'condicionada', period: 10, targetCredits: 8, layout: { col: 10, row: 4 } },
  { id: 'livre-10', category: 'livre', period: 10, targetCredits: 4, layout: { col: 10, row: 5 } },
];

export const CATEGORY_INFO: Record<CategoryId | 'ace', { label: string; short: string; credits: number; hours: number }> = {
  obrigatoria: { label: 'Obrigatórias', short: 'Obrigatórias', credits: 189, hours: 3295 },
  condicionada: { label: 'Escolha condicionada', short: 'Condicionada', credits: 32, hours: 480 },
  restrita: { label: 'Escolha restrita — Grupo 1', short: 'Restrita G1', credits: 8, hours: 120 },
  livre: { label: 'Livre escolha', short: 'Livre', credits: 8, hours: 120 },
  ace: { label: 'Escolha restrita — Grupo ACE', short: 'ACE', credits: 0, hours: 405 },
};

export const PERIODS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
export const GRID_ROWS = 7;

type Raw = { code: string; name: string; credits: number; hours: number; period?: number };

function obligatory(r: Raw): Course {
  const g = GRID[r.code];
  if (!g) throw new Error(`Disciplina obrigatória sem posição na grade: ${r.code}`);
  return {
    code: r.code,
    name: g.name,
    officialName: r.name,
    credits: r.credits,
    hours: r.hours,
    category: 'obrigatoria',
    recommendedPeriod: r.period,
    triplet: g.triplet,
    prerequisites: g.pre ?? [],
    corequisites: g.co ?? [],
    rulesKnown: true,
    layout: { col: g.col, row: g.row },
  };
}

function elective(r: Raw, category: ElectiveCategoryId): Course {
  return {
    code: r.code,
    name: r.name,
    officialName: r.name,
    credits: r.credits,
    hours: r.hours,
    category,
    prerequisites: [],
    corequisites: [],
    rulesKnown: false,
  };
}

export const OBLIGATORY: Course[] = (catalog.obligatory as Raw[]).map(obligatory);
export const ELECTIVES: Course[] = [
  ...(catalog.conditioned as Raw[]).map((r) => elective(r, 'condicionada')),
  ...(catalog.restrictedG1 as Raw[]).map((r) => elective(r, 'restrita')),
];
export const ACE_CATALOG: { code: string; name: string; hours: number }[] = catalog.ace;

export const COURSE_INDEX: Record<string, Course> = Object.fromEntries(
  [...OBLIGATORY, ...ELECTIVES].map((c) => [c.code, c]),
);

/** Mapa inverso: quem cada disciplina desbloqueia. */
export const DEPENDENTS: Record<string, { code: string; type: 'pre' | 'co' }[]> = (() => {
  const m: Record<string, { code: string; type: 'pre' | 'co' }[]> = {};
  for (const c of OBLIGATORY) {
    for (const p of c.prerequisites) (m[p] ??= []).push({ code: c.code, type: 'pre' });
    for (const p of c.corequisites) (m[p] ??= []).push({ code: c.code, type: 'co' });
  }
  return m;
})();
