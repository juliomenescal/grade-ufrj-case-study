# Optional cloud sync

[← README](../README.md)

The demo does not need this. Use **your own** Supabase project, preferably a new one, with test data.

1. **Create the schema.** In the SQL editor, run the files in `supabase/migrations/` in filename order.
2. **Expose it.** In the Data API settings, add `grade_ufrj` to the exposed schemas.
3. **Create a user** in Authentication. The app has a sign-in screen but no sign-up.
4. **Configure the app.** Copy `.env.example` to `.env.local` and fill in the project URL and the **publishable** key. Never use a secret or `service_role` key.
5. **Allow the connection when hosting.** `vercel.json` only permits requests to the app's own origin. Add your project URL to `connect-src`.
6. Run `npm run dev` and sign in. The fictional student is not included in this mode.

`supabase/security_test.sql` checks permissions and the write guard in your project. It creates temporary users and always rolls back; run it as the database owner.

## Design

- One row per user, protected by row-level security.
- `save_state_v2` receives the state, its base revision and the declared difference. A trigger enforces the same rules for any other write path.
- History keeps recent versions plus daily and monthly ones, and cannot be edited by the app.
- `scripts/backup-nuvem.mjs` creates an encrypted copy (AES-256-GCM) and accepts it only after restoring it into a disposable database.

> `supabase/rollback/20261130000000_grade_ufrj_down.sql` deletes the schema and all synced data.
