-- Messaging: templates, consent, suppression, and one table that is both the
-- send queue and the log. A message is written in the same transaction as the
-- change that caused it, so it can be neither lost nor sent for a change that
-- was rolled back.

create table org_messaging_settings (
  org_id         uuid primary key references orgs (id) on delete cascade,
  -- Null = the installation's shared sender, if the server has one.
  email_provider text,
  sms_provider   text,
  email_from     text,
  sender_name    text,
  reply_to       text,
  -- Marketing email must carry the sender's postal address.
  postal_address text,
  -- Texts wait outside these hours, in the gym's own time zone.
  quiet_start    text not null default '21:00' check (quiet_start ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  quiet_end      text not null default '08:00' check (quiet_end ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  -- Calling code assumed for phone numbers written without one.
  country_code   text not null default '1' check (country_code ~ '^[1-9]\d{0,2}$'),
  updated_at     timestamptz not null default now()
);

create table message_templates (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  -- Set when this row replaces a built-in template's text or switch; null for the gym's own templates.
  key        text,
  name       text not null,
  channel    text not null check (channel in ('email', 'sms')),
  category   text not null check (category in ('transactional', 'marketing')),
  subject    text,
  body       text not null,
  enabled    boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, key),
  check ((channel = 'email') = (subject is not null))
);

create table messages (
  id                  uuid primary key default gen_random_uuid(),
  -- Null for account messages (password reset, email verification): they belong to a person's
  -- account, not to a gym, and no gym may see them.
  org_id              uuid references orgs (id) on delete cascade,
  person_id           uuid,
  user_id             uuid references users (id) on delete cascade,
  channel             text not null check (channel in ('email', 'sms')),
  category            text not null check (category in ('transactional', 'marketing')),
  template_key        text,
  template_id         uuid,
  recipient           text not null,
  recipient_name      text,
  subject             text,
  body_text           text not null,
  body_html           text,
  -- Contains a sign-in or invite link: never shown to staff, and erased once sent.
  sensitive           boolean not null default false,
  urgent              boolean not null default false,
  status              text not null default 'queued'
                      check (status in ('queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped', 'canceled')),
  -- Why it was skipped, or what the provider said when it failed.
  detail              text,
  idempotency_key     text not null,
  attempts            integer not null default 0,
  send_after          timestamptz not null default now(),
  claimed_at          timestamptz,
  provider            text,
  -- Whose provider account sent it; null = the installation's shared sender.
  sender_org_id       uuid references orgs (id) on delete cascade,
  provider_message_id text,
  sent_by_user_id     uuid references users (id) on delete set null,
  created_at          timestamptz not null default now(),
  sent_at             timestamptz,
  finished_at         timestamptz,
  unique nulls not distinct (org_id, idempotency_key),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
create index messages_due_idx on messages (category desc, send_after) where status = 'queued';
create index messages_sending_idx on messages (claimed_at) where status = 'sending';
create index messages_org_idx on messages (org_id, created_at desc);
create index messages_person_idx on messages (org_id, person_id, created_at desc);
create index messages_provider_idx on messages (provider, provider_message_id) where provider_message_id is not null;

-- Addresses that must not be used. Org null = everywhere: a STOP sent to the
-- installation's shared number, which carriers enforce for that whole number.
create table message_suppressions (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid references orgs (id) on delete cascade,
  channel    text not null check (channel in ('email', 'sms')),
  address    text not null,
  reason     text not null check (reason in ('bounce', 'complaint', 'stop', 'manual')),
  created_at timestamptz not null default now(),
  unique nulls not distinct (org_id, channel, address)
);

-- Every change of mind, never edited: the latest row per person, channel and
-- category is the current answer and the rest is the evidence.
create table message_consents (
  id         bigint generated always as identity primary key,
  org_id     uuid not null references orgs (id) on delete cascade,
  person_id  uuid not null,
  channel    text not null check (channel in ('email', 'sms')),
  category   text not null check (category in ('transactional', 'marketing')),
  granted    boolean not null,
  source     text not null check (source in ('signup', 'member', 'staff', 'unsubscribe_link', 'complaint')),
  by_user_id uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
create index message_consents_latest_idx on message_consents (org_id, person_id, channel, category, id desc);

do $$
declare t text;
begin
  foreach t in array array['org_messaging_settings', 'message_templates', 'messages', 'message_suppressions', 'message_consents'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update, delete on org_messaging_settings, message_templates, message_suppressions to openjim_app;
grant select, insert, update on messages to openjim_app;
grant select, insert on message_consents to openjim_app;

-- Existing gyms: the default Admin role manages messaging, Front desk can read and send.
update roles set permissions = permissions || array['message.read', 'message.send', 'message.manage']
  where name = 'Admin' and not is_owner and 'org.update' = any (permissions);
update roles set permissions = permissions || array['message.read', 'message.send']
  where name = 'Front desk' and 'people.manage' = any (permissions);
