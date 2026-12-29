-- ROLLBACK do Grade UFRJ — NÃO é uma migration (pasta separada de propósito).
-- Remove SOMENTE o schema grade_ufrj e tudo dentro dele. Não toca em public/auth.
-- ATENÇÃO: apaga os dados sincronizados do Grade UFRJ. Exporte antes:
--   pg_dump "$DB_URL" --schema=grade_ufrj --data-only > grade_ufrj_backup.sql
-- Depois, remova `grade_ufrj` de Project Settings → Data API → Exposed schemas.
drop schema if exists grade_ufrj cascade;
