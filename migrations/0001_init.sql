-- SubsTracker v4 Cloudflare D1 Schema

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('active', 'paused', 'canceled')) DEFAULT 'active',
  renewal_policy TEXT NOT NULL CHECK(renewal_policy IN ('auto_advance', 'manual_renew', 'reset_on_pay')) DEFAULT 'manual_renew',
  calendar_type TEXT NOT NULL CHECK(calendar_type IN ('solar', 'lunar')) DEFAULT 'solar',
  interval_value INTEGER NOT NULL CHECK(interval_value >= 1 AND interval_value <= 1000) DEFAULT 1,
  interval_unit TEXT NOT NULL CHECK(interval_unit IN ('day', 'month', 'year')) DEFAULT 'month',
  end_of_month INTEGER NOT NULL CHECK(end_of_month IN (0, 1)) DEFAULT 0,
  start_date TEXT,
  next_billing_date TEXT NOT NULL,
  amount REAL,
  currency TEXT NOT NULL DEFAULT 'CNY',
  reminder_offsets_json TEXT NOT NULL DEFAULT '[7,3,1,0]',
  overdue_repeat_hours INTEGER CHECK(overdue_repeat_hours IS NULL OR (overdue_repeat_hours >= 1 AND overdue_repeat_hours <= 168)),
  overdue_acknowledged_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_subscriptions_status_due
  ON subscriptions(status, next_billing_date);

CREATE TABLE IF NOT EXISTS payment_records (
  id TEXT PRIMARY KEY,
  subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
  paid_at TEXT NOT NULL,
  amount REAL,
  currency TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('initial', 'manual', 'auto')),
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_payments_sub_paid
  ON payment_records(subscription_id, paid_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_auto_idempotent
  ON payment_records(subscription_id, period_start, period_end)
  WHERE kind = 'auto';

CREATE TABLE IF NOT EXISTS notification_channels (
  id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL CHECK(enabled IN (0, 1)) DEFAULT 0,
  config_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reminder_dedupe (
  dedupe_key TEXT PRIMARY KEY,
  fired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reminder_dedupe_expires
  ON reminder_dedupe(expires_at);

CREATE TABLE IF NOT EXISTS delivery_logs (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  subscription_id TEXT,
  rule_key TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('sent', 'failed')),
  error_message TEXT NOT NULL DEFAULT '',
  response_excerpt TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_delivery_logs_created
  ON delivery_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS scheduler_runs (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  timezone TEXT NOT NULL,
  local_hour INTEGER NOT NULL,
  in_window INTEGER NOT NULL CHECK(in_window IN (0, 1)),
  checked_count INTEGER NOT NULL DEFAULT 0,
  matched_count INTEGER NOT NULL DEFAULT 0,
  deduped_count INTEGER NOT NULL DEFAULT 0,
  sent_count INTEGER NOT NULL DEFAULT 0,
  auto_renewed_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('ok', 'error')),
  reason TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_scheduler_runs_started
  ON scheduler_runs(started_at DESC);

CREATE TABLE IF NOT EXISTS exchange_rates_cache (
  base_currency TEXT PRIMARY KEY,
  rates_json TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);
