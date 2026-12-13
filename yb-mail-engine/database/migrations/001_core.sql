-- YB MAIL ENGINE - core schema (migration 001)
-- All tables are prefixed mail_. Project isolation is enforced by always
-- scoping queries with project_id (see src/core/*). Verification codes and other
-- sensitive template variables are NEVER stored in plaintext: queue payloads are
-- AES-256-GCM encrypted and wiped when a job reaches a terminal state.

CREATE TABLE mail_projects (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                 text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
  name                 text NOT NULL,
  description          text NOT NULL DEFAULT '',
  parent_org           text NOT NULL DEFAULT 'YB TECH COMPANY',
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','disabled')),
  environment          text NOT NULL DEFAULT 'production' CHECK (environment IN ('development','staging','production')),
  allowed_domains      text[] NOT NULL DEFAULT '{}',
  reply_to             text,
  default_locale       text NOT NULL DEFAULT 'en',
  branding             jsonb NOT NULL DEFAULT '{}'::jsonb,
  custom_variables     text[] NOT NULL DEFAULT '{}',
  rate_limit_per_minute integer NOT NULL DEFAULT 60 CHECK (rate_limit_per_minute > 0),
  daily_quota          integer NOT NULL DEFAULT 100 CHECK (daily_quota >= 0),
  monthly_quota        integer NOT NULL DEFAULT 2000 CHECK (monthly_quota >= 0),
  recipient_hourly_limit integer NOT NULL DEFAULT 10 CHECK (recipient_hourly_limit > 0),
  admin_contact        text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_activity_at     timestamptz
);

CREATE TABLE mail_senders (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id  uuid NOT NULL REFERENCES mail_projects(id) ON DELETE CASCADE,
  email       text NOT NULL,
  name        text NOT NULL,
  verified    boolean NOT NULL DEFAULT false,   -- set only by an administrator after the provider confirms
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, email)
);
CREATE UNIQUE INDEX mail_senders_one_default ON mail_senders (project_id) WHERE is_default;

CREATE TABLE mail_project_credentials (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    uuid NOT NULL REFERENCES mail_projects(id) ON DELETE CASCADE,
  label         text NOT NULL DEFAULT '',
  key_prefix    text NOT NULL UNIQUE,
  key_hash      text NOT NULL,                  -- HMAC-SHA256(pepper, secret); the secret itself is never stored
  environment   text NOT NULL DEFAULT 'production',
  scopes        text[] NOT NULL DEFAULT '{send,read}',
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  expires_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  last_used_at  timestamptz
);
CREATE INDEX mail_credentials_project ON mail_project_credentials (project_id);

-- Extensible event types / categories. Optional (marketing-style) categories are
-- subject to unsubscribe and optional-scope suppression; transactional ones are not.
CREATE TABLE mail_event_types (
  code         text PRIMARY KEY CHECK (code ~ '^[a-z0-9_]{2,64}$'),
  category     text NOT NULL,
  description  text NOT NULL DEFAULT '',
  optional     boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mail_templates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES mail_projects(id) ON DELETE CASCADE,
  slug            text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,60}$'),
  locale          text NOT NULL DEFAULT 'en',
  category        text NOT NULL,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','inactive','archived')),
  active_version  integer,
  created_by      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, slug, locale)
);

CREATE TABLE mail_template_versions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id   uuid NOT NULL REFERENCES mail_templates(id) ON DELETE CASCADE,
  version       integer NOT NULL,
  name          text NOT NULL,
  subject       text NOT NULL,
  preview_text  text NOT NULL DEFAULT '',
  html_body     text NOT NULL,
  text_body     text NOT NULL,
  sender_id     uuid REFERENCES mail_senders(id) ON DELETE SET NULL,
  reply_to      text,
  variables     jsonb NOT NULL DEFAULT '[]'::jsonb,  -- [{name,type,required,sensitive,max_length}]
  author        text,
  note          text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, version)
);

CREATE TABLE mail_messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid NOT NULL REFERENCES mail_projects(id) ON DELETE CASCADE,
  event_type          text NOT NULL REFERENCES mail_event_types(code),
  category            text NOT NULL,
  optional            boolean NOT NULL DEFAULT false,
  template_id         uuid REFERENCES mail_templates(id) ON DELETE SET NULL,
  template_slug       text NOT NULL,
  template_version    integer,
  locale              text NOT NULL,
  recipient_email     text NOT NULL,
  recipient_name      text,
  subject             text,                      -- rendered subject; templates must not put secrets in subjects
  priority            smallint NOT NULL DEFAULT 2 CHECK (priority BETWEEN 0 AND 3), -- 0 critical,1 high,2 normal,3 low
  status              text NOT NULL DEFAULT 'pending' CHECK (status IN
                        ('pending','processing','accepted','delivered','deferred','failed','retrying','suppressed','cancelled','expired','dead_lettered')),
  provider            text,
  provider_message_id text,
  idempotency_key     text NOT NULL,
  request_hash        text NOT NULL,
  business_ref        text,
  failure_category    text,
  last_error          text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  accepted_at         timestamptz,
  delivered_at        timestamptz,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, idempotency_key)
);
CREATE INDEX mail_messages_project_created ON mail_messages (project_id, created_at DESC, id);
CREATE INDEX mail_messages_status ON mail_messages (status, created_at DESC);
CREATE INDEX mail_messages_recipient ON mail_messages (project_id, lower(recipient_email), created_at DESC);
CREATE INDEX mail_messages_provider_id ON mail_messages (provider, provider_message_id);

CREATE TABLE mail_queue (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id         uuid NOT NULL UNIQUE REFERENCES mail_messages(id) ON DELETE CASCADE,
  project_id         uuid NOT NULL REFERENCES mail_projects(id) ON DELETE CASCADE,
  state              text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','processing','done','dead','cancelled')),
  priority           smallint NOT NULL DEFAULT 2,
  attempts           integer NOT NULL DEFAULT 0,
  max_attempts       integer NOT NULL DEFAULT 6,
  next_attempt_at    timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  locked_by          text,
  locked_until       timestamptz,
  reconcile_required boolean NOT NULL DEFAULT false,
  payload_enc        text,                        -- AES-256-GCM encrypted rendered message; wiped on completion
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mail_queue_claim ON mail_queue (state, priority, next_attempt_at);
CREATE INDEX mail_queue_project ON mail_queue (project_id, state);

CREATE TABLE mail_delivery_attempts (
  id                  bigserial PRIMARY KEY,
  message_id          uuid NOT NULL REFERENCES mail_messages(id) ON DELETE CASCADE,
  attempt_no          integer NOT NULL,
  provider            text NOT NULL,
  started_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  outcome             text CHECK (outcome IN ('accepted','temporary_failure','permanent_failure','config_failure','ambiguous','reconciled')),
  error_class         text,
  error_message       text,                       -- provider error text with secrets/addresses stripped
  http_status         integer,
  provider_message_id text
);
CREATE INDEX mail_attempts_message ON mail_delivery_attempts (message_id, attempt_no);

CREATE TABLE mail_webhook_events (
  id                  bigserial PRIMARY KEY,
  provider            text NOT NULL,
  event_hash          text NOT NULL,
  event_type          text NOT NULL,
  provider_message_id text,
  message_id          uuid,
  detail              jsonb NOT NULL DEFAULT '{}'::jsonb,
  received_at         timestamptz NOT NULL DEFAULT now(),
  processed_at        timestamptz,
  UNIQUE (provider, event_hash)
);

CREATE TABLE mail_suppressions (
  id          bigserial PRIMARY KEY,
  scope_key   text NOT NULL,                     -- project uuid, or '*' for company-wide
  project_id  uuid REFERENCES mail_projects(id) ON DELETE CASCADE,
  email_lower text NOT NULL,
  scope       text NOT NULL CHECK (scope IN ('all','optional')),
  reason      text NOT NULL CHECK (reason IN ('hard_bounce','complaint','unsubscribe','invalid','manual')),
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (scope_key, email_lower, scope)
);
CREATE INDEX mail_suppressions_lookup ON mail_suppressions (email_lower);

CREATE TABLE mail_usage_daily (
  project_id uuid NOT NULL REFERENCES mail_projects(id) ON DELETE CASCADE,
  day        date NOT NULL,
  category   text NOT NULL,
  submitted  integer NOT NULL DEFAULT 0,   -- requests accepted into the engine
  attempts   integer NOT NULL DEFAULT 0,   -- provider API attempts
  accepted   integer NOT NULL DEFAULT 0,   -- messages accepted by the provider
  delivered  integer NOT NULL DEFAULT 0,   -- confirmed delivered by provider events
  failed     integer NOT NULL DEFAULT 0,
  bounced    integer NOT NULL DEFAULT 0,
  complaints integer NOT NULL DEFAULT 0,
  suppressed integer NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, day, category)
);
CREATE INDEX mail_usage_day ON mail_usage_daily (day);

CREATE TABLE mail_rate_limits (
  bucket       text NOT NULL,
  window_start timestamptz NOT NULL,
  count        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);

CREATE TABLE mail_providers (
  name                 text PRIMARY KEY,
  enabled              boolean NOT NULL DEFAULT true,
  priority             integer NOT NULL DEFAULT 1,
  status               text NOT NULL DEFAULT 'not_checked' CHECK (status IN ('not_checked','not_configured','healthy','degraded','auth_failed','paused')),
  daily_limit          integer NOT NULL DEFAULT 200,     -- conservative default; set to your actual plan in Settings
  monthly_limit        integer NOT NULL DEFAULT 6000,
  last_success_at      timestamptz,
  last_failure_at      timestamptz,
  last_error           text,
  consecutive_failures integer NOT NULL DEFAULT 0,
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mail_settings (
  key        text PRIMARY KEY,
  value      jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mail_admin_users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL UNIQUE,
  name              text NOT NULL,
  password_hash     text NOT NULL,
  role              text NOT NULL CHECK (role IN ('SUPER_ADMIN','EMAIL_ADMIN','PROJECT_ADMIN','SUPPORT_OPERATOR','AUDITOR')),
  assigned_projects uuid[] NOT NULL DEFAULT '{}',
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  failed_logins     integer NOT NULL DEFAULT 0,
  locked_until      timestamptz,
  last_login_at     timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE mail_admin_sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id    uuid NOT NULL REFERENCES mail_admin_users(id) ON DELETE CASCADE,
  token_hash  text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  ip          text
);

CREATE TABLE mail_audit_logs (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_type  text NOT NULL CHECK (actor_type IN ('admin','project','system')),
  actor_id    text,
  action      text NOT NULL,
  project_id  uuid,
  target      text,
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip          text
);
CREATE INDEX mail_audit_at ON mail_audit_logs (at DESC);
CREATE INDEX mail_audit_project ON mail_audit_logs (project_id, at DESC);

-- Audit logs are append-only: no UPDATE or DELETE through any path.
CREATE FUNCTION mail_audit_immutable() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'mail_audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER mail_audit_no_update BEFORE UPDATE OR DELETE ON mail_audit_logs
  FOR EACH ROW EXECUTE FUNCTION mail_audit_immutable();

CREATE TABLE mail_alerts (
  id              bigserial PRIMARY KEY,
  at              timestamptz NOT NULL DEFAULT now(),
  severity        text NOT NULL CHECK (severity IN ('info','warning','critical')),
  kind            text NOT NULL,
  message         text NOT NULL,
  project_id      uuid,
  dedupe_key      text NOT NULL,
  acknowledged_at timestamptz,
  acknowledged_by text
);
-- At most one open alert per dedupe key.
CREATE UNIQUE INDEX mail_alerts_open_dedupe ON mail_alerts (dedupe_key) WHERE acknowledged_at IS NULL;
