/** Classificação informal por área (filtro de conveniência, NÃO é categoria acadêmica). */
export const AREAS: { id: string; label: string; re: RegExp }[] = [
  { id: 'ia', label: 'Inteligência Artificial', re: /intelig|neura|enxame|aprendiz|vis[aã]o comput|teoria dos jogos|teor jogos/i },
  { id: 'ml', label: 'Machine Learning', re: /aprendiz|neura|big-data|componentes indep|estima/i },
  { id: 'dados', label: 'Ciência de Dados', re: /dados|big-data|otimiza|program linear|estima/i },
  { id: 'comp', label: 'Computação', re: /comput|software|program|algorit|paralela|jogos|anima|gr[aá]fica|smartphone|microcomp|sistemas digitais|teoria da comp/i },
  { id: 'soft', label: 'Engenharia de Software', re: /software|orient a obj|orient.*objetos|interface e integr|fer\.amb/i },
  { id: 'redes', label: 'Redes', re: /redes|internet|tcp|roteamento|distrib conte|protoc/i },
  { id: 'seg', label: 'Segurança Digital', re: /segur/i },
  { id: 'tel', label: 'Telecomunicações', re: /comunica|telev|telefonia|transmiss|antenas|microondas|m[oó]ve|sonar|smart grids/i },
  { id: 'ele', label: 'Eletrônica', re: /eletr[oô]n|circ|micro|optoel|sensores|semicond|instrument|pot[eê]ncia|energia/i },
  { id: 'ctrl', label: 'Controle', re: /control|rob[oó]t|automa|eventos discretos|n[aã]o linear|identif/i },
  { id: 'sinais', label: 'Processamento de Sinais', re: /sinais|imagens|[aá]udio|fala|voz|filtros|wavelet|compress|compacta/i },
  { id: 'gestao', label: 'Gestão', re: /gest|empreend|neg[oó]cio|inova|com[eé]rcio|economia|projetos|planej|p[uú]blic|normaliza|metrol/i },
  { id: 'hum', label: 'Humanidades', re: /hist|filos|[eé]tica|sociedade|social|cultur|pol[ií]tic|antropo|est[eé]tica|direito|ci[eê]ncia|textual|sinais i\b|l[ií]ng|trabalho|debates|epist/i },
];

export function areasOf(name: string): string[] {
  return AREAS.filter((a) => a.re.test(name)).map((a) => a.id);
}
