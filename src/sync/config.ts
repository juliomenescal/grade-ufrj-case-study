/** Configuração somente por variáveis de ambiente públicas (nunca chaves privilegiadas). */
export const CLOUD_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
export const CLOUD_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
export const CLOUD_CONFIGURED = !!(CLOUD_URL && CLOUD_KEY);
/** sem nuvem configurada, o app é uma demonstração local com um estudante fictício */
export const DEMO = !CLOUD_CONFIGURED;
