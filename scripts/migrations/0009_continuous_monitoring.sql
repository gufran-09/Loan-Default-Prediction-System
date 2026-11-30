-- Migration 0009: Continuous Lifecycle Credit Monitoring
-- Primary target: Amazon RDS PostgreSQL (aegis-risk-db)

-- 1. Add persistent monitoring state columns to borrowers
ALTER TABLE borrowers
  ADD COLUMN IF NOT EXISTS monitoring_cadence TEXT NOT NULL DEFAULT 'monthly'
    CHECK (monitoring_cadence IN ('daily', 'weekly', 'biweekly', 'monthly')),
  ADD COLUMN IF NOT EXISTS last_monitored_at TIMESTAMP WITH TIME ZONE,
  ADD COLUMN IF NOT EXISTS next_monitoring_at TIMESTAMP WITH TIME ZONE,
  ADD COLUMN IF NOT EXISTS monitoring_status TEXT NOT NULL DEFAULT 'on_track'
    CHECK (monitoring_status IN ('on_track', 'due_soon', 'overdue', 'escalated')),
  ADD COLUMN IF NOT EXISTS previous_bucket TEXT,
  ADD COLUMN IF NOT EXISTS score_delta_30d NUMERIC DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_signal_source TEXT DEFAULT 'origination';

-- 2. Extend scoring_history.scoring_method CHECK constraint to allow scheduled/event sweeps
ALTER TABLE scoring_history
  DROP CONSTRAINT IF EXISTS scoring_history_scoring_method_check;

ALTER TABLE scoring_history
  ADD CONSTRAINT scoring_history_scoring_method_check
  CHECK (scoring_method IN ('batch', 'realtime', 'rescore', 'what_if', 'scheduled_sweep', 'event_trigger'));

-- 3. Helpful indexes for monitoring SLA queries and longitudinal history lookups
CREATE INDEX IF NOT EXISTS idx_borrowers_monitoring_status ON borrowers (monitoring_status);
CREATE INDEX IF NOT EXISTS idx_borrowers_next_monitoring ON borrowers (next_monitoring_at);
CREATE INDEX IF NOT EXISTS idx_scoring_history_borrower_time ON scoring_history (borrower_id, scored_at DESC);
