import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

/**
 * De onde vem a situação acadêmica inicial (módulo `virtual:student-seed`):
 * - `demo`: estudante fictício, para experimentar sem cadastro (padrão quando não há nuvem configurada);
 * - `empty`: nenhuma, porque os dados chegam pela conta (padrão com nuvem configurada);
 * - `fixture`: situação fixa dos testes automatizados (padrão no Vitest).
 * `SEED_SOURCE` escolhe explicitamente. Valor desconhecido interrompe a execução.
 */
export type SeedSource = 'demo' | 'empty' | 'fixture';
const FILES: Record<SeedSource, string> = {
  demo: 'src/data/seed/demo-student.json',
  empty: 'src/data/seed/empty.json',
  fixture: 'e2e/fixtures/student-fixture.json',
};

export function seedSource(env: Record<string, string | undefined>, mode: string): SeedSource {
  const v = env.SEED_SOURCE;
  if (v !== undefined) {
    if (!Object.keys(FILES).includes(v)) throw new Error(`SEED_SOURCE inválida (${JSON.stringify(v)}): use demo, empty ou fixture.`);
    return v as SeedSource;
  }
  if (mode === 'test' || env.VITEST !== undefined) return 'fixture';
  return env.VITE_SUPABASE_URL && env.VITE_SUPABASE_PUBLISHABLE_KEY ? 'empty' : 'demo';
}

const ID = '\0virtual:student-seed';
export function studentSeed(source: SeedSource, root = process.cwd()): Plugin & { load: (id: string) => string | null } {
  const file = resolve(root, FILES[source]);
  return {
    name: 'student-seed',
    resolveId: (id: string) => (id === 'virtual:student-seed' ? ID : null),
    load(id: string) {
      if (id !== ID) return null;
      return `export const source = ${JSON.stringify(source)};\nexport default ${JSON.stringify(JSON.parse(readFileSync(file, 'utf8')))};`;
    },
  };
}
