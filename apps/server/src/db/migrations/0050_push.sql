-- Notifications on the phones of people who use the app. They go through the
-- same queue and log as email and texts, one message for each account whatever
-- number of phones it has.

alter table messages drop constraint messages_channel_check;
alter table messages add constraint messages_channel_check check (channel in ('email', 'sms', 'push'));
alter table messages
  -- For notifications: what they are about, which is what people switch off, and the screen they open.
  add column push_kind text,
  add column push_link jsonb,
  -- Not sent any more from then on: the class has begun.
  add column relevant_until timestamptz,
  -- A text waits for these and is left out once all of them have arrived.
  add column spared_by uuid[],
  add constraint messages_push_check check ((channel = 'push') = (push_link is not null) and (channel = 'push') = (push_kind is not null) and (channel <> 'push' or user_id is not null));

alter table message_templates drop constraint message_templates_channel_check;
alter table message_templates add constraint message_templates_channel_check check (channel in ('email', 'sms', 'push'));
alter table message_templates drop constraint message_templates_check;
-- The title of a notification is its subject.
alter table message_templates add constraint message_templates_check check ((channel = 'sms') = (subject is null));

-- A phone belongs to the session that is signed in on it, so signing out, or losing the session in any other way, ends its
-- notifications. Belongs to an account and not to a gym: no gym may know the token, or that the account has one through
-- another gym, so openjim_app gets no access.
create table push_devices (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users (id) on delete cascade,
  session_id   uuid not null unique references sessions (id) on delete cascade,
  service      text not null,
  token        text not null,
  platform     text not null check (platform in ('ios', 'android', 'web')),
  created_at   timestamptz not null default now(),
  refreshed_at timestamptz not null default now(),
  -- One phone shows the notifications of one account.
  unique (service, token)
);
create index push_devices_user_idx on push_devices (user_id);

-- What the push service has accepted and not yet said the outcome of.
create table push_receipts (
  service    text not null,
  receipt_id text not null,
  message_id uuid not null references messages (id) on delete cascade,
  device_id  uuid references push_devices (id) on delete set null,
  sent_at    timestamptz not null,
  checks     integer not null default 0,
  check_at   timestamptz not null,
  primary key (service, receipt_id)
);
create index push_receipts_due_idx on push_receipts (check_at);
create index push_receipts_message_idx on push_receipts (message_id);

alter table push_devices enable row level security;
alter table push_receipts enable row level security;

-- Whether an account that belongs to the current gym can be reached on a phone. The only thing about devices that code
-- working for one gym can ask.
create function app_reachable_by_push(account uuid, via text) returns boolean
  language sql stable security definer
  set search_path = public, pg_temp
  as $$
    select exists (select 1 from push_devices d join sessions s on s.id = d.session_id where d.user_id = account and d.service = via and s.expires_at > now())
      and (exists (select 1 from people where org_id = app_org_id() and user_id = account) or exists (select 1 from org_members where org_id = app_org_id() and user_id = account))
  $$;
revoke all on function app_reachable_by_push(uuid, text) from public;
grant execute on function app_reachable_by_push(uuid, text) to openjim_app;

-- Which notifications an account has switched off or on at a gym. Everything is on until then.
create table push_preferences (
  org_id     uuid not null references orgs (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  kind       text not null,
  enabled    boolean not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, user_id, kind)
);
alter table push_preferences enable row level security;
create policy tenant on push_preferences to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update on push_preferences to openjim_app;
