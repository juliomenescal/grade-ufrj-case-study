// ───────────────────────── Tipos do domínio acadêmico ─────────────────────────

export type CategoryId = 'obrigatoria' | 'condicionada' | 'restrita' | 'livre';
export type ElectiveCategoryId = Exclude<CategoryId, 'obrigatoria'>;

/** Estado acadêmico exibido (convenção de cores obrigatória). */
export type Status = 'aprovada' | 'cursando' | 'planejada' | 'reprovada' | 'pendente';

/** Disciplina da base curricular (imutável). */
export interface Course {
  code: string;
  name: string; // nome curto exibido (grade)
  officialName: string; // nome conforme o BOA
  credits: number;
  hours: number;
  category: CategoryId;
  recommendedPeriod?: number;
  /** créditos "total-teórico-prático" como impresso na grade */
  triplet?: string;
  prerequisites: string[];
  corequisites: string[];
  /** false = requisitos desconhecidos (eletivas): "regra não verificada" */
  rulesKnown: boolean;
  layout?: { col: number; row: number };
  custom?: boolean;
}

export interface Attempt {
  /** identidade estável e imutável (tentativas criadas a partir desta versão); ausente em registros legados */
  id?: string;
  term: string; // ex.: "2024/2"
  result: 'reprovada' | 'aprovada';
  grade?: number;
  code?: string; // código cursado, se diferente do código da grade
  note?: string;
}

/** Registro pessoal por disciplina. */
export interface CourseRecord {
  status: Status;
  grade?: number;
  attempts: Attempt[];
  approvedTerm?: string;
  /** período absoluto planejado (> próximo período). O próximo período usa status 'planejada' sem este campo;
   *  'planejada' COM este campo = planejada para o período em andamento, aguardando confirmação da inscrição. */
  plannedPeriod?: number;
  notes?: string;
}

/** Vínculo de uma eletiva (catálogo ou manual) ao plano. */
export interface ElectiveLink {
  code: string;
  drawerId: string;
  /**
   * Requisito para o qual os créditos contam. Por padrão = categoria acadêmica.
   * Só muda para 'livre' quando o aproveitamento de excedente for confirmado pelo usuário.
   */
  countsToward: ElectiveCategoryId;
}

export interface CustomCourse {
  code: string;
  name: string;
  credits: number;
  hours: number;
  term?: string;
  /** true = aproveitamento reconhecido oficialmente para integralização */
  recognized: boolean;
  notes?: string;
}

export type ActivityStatus = 'planejada' | 'andamento' | 'concluida' | 'reconhecida';

export interface ComplementaryActivity {
  id: string;
  code?: string;
  name: string;
  category: string;
  expectedHours: number;
  completedHours: number;
  recognizedHours: number;
  status: ActivityStatus;
  startDate?: string;
  endDate?: string;
  proofRef?: string;
  notes?: string;
}

export interface AcademicSettings {
  completedPeriods: number; // períodos integralizados (BOA)
  currentPeriod: number; // período em andamento
  currentTerm: string; // semestre acadêmico atual (ex.: 2026/2)
  targetPeriods: number; // meta de conclusão
  maxPeriods: number; // prazo máximo (BOA)
  preferredLoad: number; // créditos desejados por período
  loadWarning: number; // limite pessoal para aviso de carga
  theme: 'system' | 'light' | 'dark';
  gridView: 'grid' | 'period';
}

export interface AppState {
  schemaVersion: number;
  records: Record<string, CourseRecord>;
  electives: Record<string, ElectiveLink>;
  customCourses: CustomCourse[];
  activities: ComplementaryActivity[];
  settings: AcademicSettings;
  /** ocorrências registradas no BOA (informativas; NÃO são estados) */
  occurrences: Record<string, string>;
  boaSnapshot: { date: string; cr: number; completedPeriods: number };
  /** tentativas em códigos fora da grade, sem equivalência presumida */
  otherAttempts: { code: string; name: string; term: string; result: 'reprovada' | 'aprovada'; /** oficiais, do boletim: só com ambos pesa no CRA */ grade?: number; credits?: number }[];
}

export interface Drawer {
  id: string;
  category: ElectiveCategoryId;
  period: number;
  targetCredits: number;
  layout: { col: number; row: number };
}
