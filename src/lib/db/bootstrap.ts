// Idempotent bootstrap DDL. Mirrors ./schema.ts so the app runs with zero setup
// (embedded PGlite locally, or any Postgres e.g. Supabase via DATABASE_URL).
// For production schema changes, use `npm run db:generate` + drizzle-kit migrations.
export const BOOTSTRAP_SQL = /* sql */ `
CREATE TABLE IF NOT EXISTS bots (
  id text PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  tagline text NOT NULL DEFAULT '',
  avatar_url text,
  theme jsonb NOT NULL,
  content_tier text NOT NULL DEFAULT 'standard',
  published boolean NOT NULL DEFAULT false,
  active_version_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS bot_versions (
  id text PRIMARY KEY,
  bot_id text NOT NULL,
  version integer NOT NULL,
  persona jsonb NOT NULL,
  model_policy jsonb NOT NULL,
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_versions_bot_idx ON bot_versions (bot_id);

CREATE TABLE IF NOT EXISTS domains (
  hostname text PRIMARY KEY,
  bot_id text NOT NULL,
  verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS end_users (
  id text PRIMARY KEY,
  age_verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS conversations (
  id text PRIMARY KEY,
  bot_id text NOT NULL,
  end_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversations_bot_user_idx ON conversations (bot_id, end_user_id);

CREATE TABLE IF NOT EXISTS messages (
  id text PRIMARY KEY,
  conversation_id text NOT NULL,
  role text NOT NULL,
  content text NOT NULL,
  model text,
  flagged boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON messages (conversation_id);

CREATE TABLE IF NOT EXISTS memories (
  id text PRIMARY KEY,
  bot_id text NOT NULL,
  end_user_id text NOT NULL,
  content text NOT NULL,
  importance integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS memories_bot_user_idx ON memories (bot_id, end_user_id);

CREATE TABLE IF NOT EXISTS relationship_state (
  bot_id text NOT NULL,
  end_user_id text NOT NULL,
  xp integer NOT NULL DEFAULT 0,
  level integer NOT NULL DEFAULT 1,
  affection integer NOT NULL DEFAULT 0,
  streak_days integer NOT NULL DEFAULT 0,
  last_active_date text,
  PRIMARY KEY (bot_id, end_user_id)
);

CREATE TABLE IF NOT EXISTS events (
  id text PRIMARY KEY,
  bot_id text NOT NULL,
  end_user_id text,
  type text NOT NULL,
  props jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS events_bot_type_idx ON events (bot_id, type);

CREATE TABLE IF NOT EXISTS character_sheets (
  id text PRIMARY KEY,
  bot_id text NOT NULL,
  version integer NOT NULL,
  identity_block text NOT NULL,
  style_block text NOT NULL,
  status text NOT NULL,
  anchor_asset_id text,
  active boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS character_sheets_bot_idx ON character_sheets (bot_id);

CREATE TABLE IF NOT EXISTS media_assets (
  id text PRIMARY KEY,
  bot_id text NOT NULL,
  sheet_id text,
  kind text NOT NULL,
  label text,
  status text NOT NULL DEFAULT 'queued',
  approved boolean NOT NULL DEFAULT false,
  provider text,
  model text,
  provider_request_id text,
  prompt jsonb NOT NULL,
  prompt_text text NOT NULL,
  reference_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  aspect_ratio text NOT NULL DEFAULT '4:5',
  seed integer,
  storage_key text,
  mime_type text,
  width integer,
  height integer,
  cost_credits integer,
  attempts integer NOT NULL DEFAULT 0,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS media_assets_bot_idx ON media_assets (bot_id);
CREATE INDEX IF NOT EXISTS media_assets_sheet_idx ON media_assets (sheet_id);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id text PRIMARY KEY,
  end_user_id text NOT NULL,
  bot_id text,
  delta integer NOT NULL,
  reason text NOT NULL,
  ref_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS credit_ledger_user_idx ON credit_ledger (end_user_id);
-- One debit and at most one refund per media asset (idempotency).
CREATE UNIQUE INDEX IF NOT EXISTS credit_ledger_ref_reason_uidx ON credit_ledger (ref_id, reason) WHERE ref_id IS NOT NULL;

-- Additive migrations for databases created by earlier versions.
ALTER TABLE end_users ADD COLUMN IF NOT EXISTS adult_attested_at timestamptz;
ALTER TABLE end_users ADD COLUMN IF NOT EXISTS terms_version text;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS end_user_id text;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS route text;
CREATE INDEX IF NOT EXISTS media_assets_user_idx ON media_assets (end_user_id, created_at);
-- Phase C
ALTER TABLE bots ADD COLUMN IF NOT EXISTS photo_pricing jsonb NOT NULL DEFAULT '{"mode":"pay_per_photo"}'::jsonb;
ALTER TABLE character_sheets ADD COLUMN IF NOT EXISTS lora_status text NOT NULL DEFAULT 'none';
ALTER TABLE character_sheets ADD COLUMN IF NOT EXISTS lora_trigger text;
ALTER TABLE character_sheets ADD COLUMN IF NOT EXISTS lora_url text;
ALTER TABLE character_sheets ADD COLUMN IF NOT EXISTS lora_storage_key text;
ALTER TABLE character_sheets ADD COLUMN IF NOT EXISTS lora_request_id text;
ALTER TABLE character_sheets ADD COLUMN IF NOT EXISTS lora_error text;
ALTER TABLE character_sheets ADD COLUMN IF NOT EXISTS lora_trained_at timestamptz;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS source_asset_id text;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS locked boolean NOT NULL DEFAULT false;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS preview_key text;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS unlocked_at timestamptz;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS upscaled boolean NOT NULL DEFAULT false;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS provenance text;
-- Phase D
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS duration_sec integer;
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS delivery jsonb;
-- Image QA gate
ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS qa jsonb;
-- Phase E: age assurance
CREATE TABLE IF NOT EXISTS age_checks (
  id text PRIMARY KEY,
  end_user_id text NOT NULL,
  provider text NOT NULL,
  provider_ref text,
  status text NOT NULL DEFAULT 'pending',
  method text,
  return_path text NOT NULL DEFAULT '/',
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS age_checks_user_idx ON age_checks (end_user_id);
CREATE INDEX IF NOT EXISTS age_checks_ref_idx ON age_checks (provider, provider_ref);

CREATE TABLE IF NOT EXISTS bot_integrations (
  bot_id text NOT NULL,
  provider text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  secret text,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bot_id, provider)
);

CREATE TABLE IF NOT EXISTS channel_identities (
  channel text NOT NULL,
  bot_id text NOT NULL,
  external_id text NOT NULL,
  end_user_id text NOT NULL,
  display_name text,
  last_inbound_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel, bot_id, external_id)
);

CREATE TABLE IF NOT EXISTS social_posts (
  id text PRIMARY KEY,
  bot_id text NOT NULL,
  status text NOT NULL DEFAULT 'generating',
  caption text NOT NULL,
  hashtags jsonb NOT NULL DEFAULT '[]'::jsonb,
  brief jsonb NOT NULL,
  media_asset_id text,
  scheduled_local text NOT NULL,
  timezone text NOT NULL,
  platforms jsonb NOT NULL DEFAULT '[]'::jsonb,
  external_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS social_posts_bot_idx ON social_posts (bot_id, created_at);

CREATE TABLE IF NOT EXISTS bot_knowledge (
  id text PRIMARY KEY,
  bot_id text NOT NULL,
  source_url text NOT NULL,
  title text NOT NULL DEFAULT '',
  chunk integer NOT NULL DEFAULT 0,
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bot_knowledge_bot_idx ON bot_knowledge (bot_id);

ALTER TABLE bots ADD COLUMN IF NOT EXISTS owner_id text;
CREATE INDEX IF NOT EXISTS bots_owner_idx ON bots (owner_id);

CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL DEFAULT '',
  password_hash text,
  role text NOT NULL DEFAULT 'creator',
  status text NOT NULL DEFAULT 'active',
  email_verified_at timestamptz,
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);

CREATE TABLE IF NOT EXISTS auth_tokens (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  type text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens (user_id);

CREATE TABLE IF NOT EXISTS audit_log (
  id text PRIMARY KEY,
  actor_id text,
  action text NOT NULL,
  target_type text NOT NULL DEFAULT '',
  target_id text NOT NULL DEFAULT '',
  meta jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_log_created_idx ON audit_log (created_at);

CREATE TABLE IF NOT EXISTS build_artifacts (
  id text PRIMARY KEY,
  source_key text NOT NULL UNIQUE,
  source text NOT NULL,
  label text NOT NULL DEFAULT '',
  storage_key text NOT NULL,
  mime_type text NOT NULL,
  bytes integer NOT NULL DEFAULT 0,
  width integer,
  height integer,
  meta jsonb NOT NULL DEFAULT '{}',
  produced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Fan accounts (email magic-link login). A fan_account owns one "primary" end_user id that is
-- never stored in a device cookie; anonymous device end_users are merged into it on login.
CREATE TABLE IF NOT EXISTS fan_accounts (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  primary_end_user_id text NOT NULL UNIQUE,
  email_verified_at timestamptz,
  last_login_at timestamptz,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE end_users ADD COLUMN IF NOT EXISTS account_id text;
ALTER TABLE end_users ADD COLUMN IF NOT EXISTS anon_message_count integer NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS end_users_account_idx ON end_users (account_id);
CREATE TABLE IF NOT EXISTS fan_login_tokens (
  id text PRIMARY KEY,
  email text NOT NULL,
  host text NOT NULL,
  return_path text NOT NULL DEFAULT '/',
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fan_login_tokens_email_idx ON fan_login_tokens (email);
CREATE TABLE IF NOT EXISTS fan_sessions (
  id text PRIMARY KEY,
  account_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  user_agent text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fan_sessions_account_idx ON fan_sessions (account_id);
-- One welcome grant per email address, ever (keyed by an HMAC of the email, kept after deletion).
CREATE TABLE IF NOT EXISTS fan_welcome_claims (
  email_hash text PRIMARY KEY,
  claimed_at timestamptz NOT NULL DEFAULT now()
);
`;
