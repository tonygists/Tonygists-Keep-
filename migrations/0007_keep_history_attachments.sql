-- Tonygists Keep v7: Track attachment upload counts & repair outcomes in Keep import history
-- Columns are added idempotently in server/db.ts & worker/index.ts to avoid duplicate-column errors on existing DBs.
CREATE INDEX IF NOT EXISTS idx_keep_import_history_status ON google_keep_import_history(user_id, status, created_at DESC);
