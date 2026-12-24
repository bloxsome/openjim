-- Broadcasts (one message to many people) and automations (messages that
-- follow from something a person did). Both only decide who gets what and when;
-- the messages themselves go through the queue in 0007.

create table broadcasts (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs (id) on delete cascade,
  -- Made up by the client, so a repeated request finds the broadcast it already made.
  request_id         uuid not null,
  name               text not null,
  channel            text not null check (channel in ('email', 'sms')),
  -- The text as it was when the broadcast was made: editing the template later must not split the audience.
  subject            text,
  body               text not null,
  filter             jsonb not null,
  -- 'sending' once every message is written; whether it is done is read from the messages.
  status             text not null default 'preparing' check (status in ('preparing', 'sending', 'canceled')),
  -- People are handled in id order; this is the last one done, so an interrupted broadcast continues.
  cursor_person_id   uuid,
  created_by_user_id uuid references users (id) on delete set null,
  created_at         timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id)
);
create index broadcasts_org_idx on broadcasts (org_id, created_at desc);
create index broadcasts_preparing_idx on broadcasts (created_at) where status = 'preparing';

create table automations (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs (id) on delete cascade,
  name         text not null,
  status       text not null default 'paused' check (status in ('active', 'paused')),
  trigger      jsonb not null,
  conditions   jsonb not null,
  steps        jsonb not null,
  -- When it was last switched on. What happened before then starts nothing.
  activated_at timestamptz,
  created_at   timestamptz not null default now(),
  unique (org_id, id)
);
create index automations_org_idx on automations (org_id, created_at);

create table automation_runs (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs (id) on delete cascade,
  automation_id   uuid not null,
  person_id       uuid not null,
  -- Copied from the automation, whose trigger may be edited while people are in it.
  trigger_type    text not null,
  -- The membership or pack it is about, for triggers that are about one.
  subscription_id uuid,
  -- What started it, taken from the domain fact (a subscription, a last visit), never from a delivery or a job run.
  occurrence_key  text not null,
  status          text not null default 'active' check (status in ('active', 'finished', 'stopped')),
  detail          text,
  steps_done      integer not null default 0,
  next_step_at    timestamptz,
  started_at      timestamptz not null,
  ended_at        timestamptz,
  unique (org_id, id),
  -- However often an event is delivered or a job runs, one occurrence starts one run.
  unique (automation_id, person_id, occurrence_key),
  check ((status = 'active') = (next_step_at is not null)),
  foreign key (org_id, automation_id) references automations (org_id, id) on delete cascade,
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, subscription_id) references subscriptions (org_id, id) on delete cascade
);
-- Someone already in an automation does not enter it a second time until they are through.
create unique index automation_runs_active_key on automation_runs (automation_id, person_id) where status = 'active';
create index automation_runs_due_idx on automation_runs (next_step_at) where status = 'active';
create index automation_runs_list_idx on automation_runs (automation_id, started_at desc);

alter table messages
  add column broadcast_id uuid,
  add column automation_id uuid,
  add column automation_run_id uuid,
  add foreign key (org_id, broadcast_id) references broadcasts (org_id, id) on delete set null (broadcast_id),
  -- The log of what was sent outlives the automation.
  add foreign key (org_id, automation_id) references automations (org_id, id) on delete set null (automation_id),
  add foreign key (org_id, automation_run_id) references automation_runs (org_id, id) on delete set null (automation_run_id);
create index messages_broadcast_idx on messages (broadcast_id, recipient) where broadcast_id is not null;
create index messages_automation_idx on messages (automation_id, created_at desc) where automation_id is not null;
create index messages_automation_run_idx on messages (automation_run_id) where automation_run_id is not null;

-- "Whose last visit was exactly this long ago" is asked every few minutes.
create index checkins_time_idx on checkins (org_id, checked_in_at);
-- "Was this person a lead before this change" is answered from the event before it.
create index outbox_events_person_idx on outbox_events ((payload ->> 'personId'), occurred_at)
  where type in ('person.created', 'person.updated');

do $$
declare t text;
begin
  foreach t in array array['broadcasts', 'automations', 'automation_runs'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update on broadcasts, automation_runs to openjim_app;
grant select, insert, update, delete on automations to openjim_app;
