-- Coaches: who leads what, when they are available, who covers, and what their hours come to.

-- Profiles ---------------------------------------------------------------------
-- What members see of a coach. A staff member becomes a coach by having a row here.

create table coach_profiles (
  org_id          uuid not null references orgs (id) on delete cascade,
  user_id         uuid not null,
  name            text not null,
  photo_url       text,
  bio             text,
  -- An inactive coach keeps their history but is not offered for classes or cover.
  active          boolean not null default true,
  -- False: leads only the types in coach_class_types.
  all_class_types boolean not null default true,
  created_at      timestamptz not null default now(),
  primary key (org_id, user_id),
  foreign key (org_id, user_id) references org_members (org_id, user_id) on delete cascade
);

create table coach_class_types (
  org_id        uuid not null references orgs (id) on delete cascade,
  user_id       uuid not null,
  class_type_id uuid not null,
  primary key (org_id, user_id, class_type_id),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade,
  foreign key (org_id, class_type_id) references class_types (org_id, id)
);

create table coach_qualifications (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs (id) on delete cascade,
  user_id       uuid not null,
  name          text not null,
  -- The classes that need it; null = every class.
  class_type_id uuid,
  -- The last day it is valid; null = it does not expire.
  expires_on    date,
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade,
  foreign key (org_id, class_type_id) references class_types (org_id, id)
);
create index coach_qualifications_coach_idx on coach_qualifications (org_id, user_id);

-- Private notes live in a table of their own so that no query for a profile can return them.
create table coach_notes (
  org_id     uuid not null references orgs (id) on delete cascade,
  user_id    uuid not null,
  notes      text not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, user_id),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade
);

insert into coach_profiles (org_id, user_id, name)
select m.org_id, m.user_id, u.name
from org_members m
join users u on u.id = m.user_id
join roles r on r.org_id = m.org_id and r.id = m.role_id
where r.name = 'Coach'
   or exists (select 1 from class_series s where s.org_id = m.org_id and s.coach_user_id = m.user_id)
   or exists (select 1 from class_sessions s where s.org_id = m.org_id and s.coach_user_id = m.user_id);

-- Availability -----------------------------------------------------------------
-- Hours are wall-clock times at a location. A range stays within one day; '24:00'
-- ends one at midnight, and another from '00:00' the next day continues it.

create table coach_weekly_hours (
  org_id      uuid not null references orgs (id) on delete cascade,
  user_id     uuid not null,
  location_id uuid not null references locations (id) on delete cascade,
  -- 0 = Sunday ... 6 = Saturday.
  weekday     smallint not null check (weekday between 0 and 6),
  start_time  text not null check (start_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  end_time    text not null check (end_time ~ '^(([01]\d|2[0-3]):[0-5]\d|24:00)$'),
  primary key (org_id, user_id, location_id, weekday, start_time),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade,
  check (end_time > start_time)
);

-- Replaces the weekly hours at one location on one date. No ranges = not there that day.
create table coach_date_hours (
  org_id      uuid not null references orgs (id) on delete cascade,
  user_id     uuid not null,
  location_id uuid not null references locations (id) on delete cascade,
  date        date not null,
  ranges      jsonb not null,
  primary key (org_id, user_id, location_id, date),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade
);

create table coach_time_off (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs (id) on delete cascade,
  user_id       uuid not null,
  -- Calendar days, first and last included, read in the zone of whichever location a class is at.
  starts_on     date not null,
  ends_on       date not null,
  -- Leaves partway through the first day, or is back partway through the last.
  start_time    text check (start_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  end_time      text check (end_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  reason        text,
  status        text not null default 'requested' check (status in ('requested', 'approved', 'declined', 'canceled')),
  decision_note text,
  decided_by    uuid references users (id) on delete set null,
  decided_at    timestamptz,
  -- Made by the client, so that a repeated request is not a second one.
  request_id    uuid not null,
  created_at    timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade,
  check (ends_on > starts_on or (ends_on = starts_on and coalesce(end_time, '24:00') > coalesce(start_time, '00:00')))
);
create index coach_time_off_coach_idx on coach_time_off (org_id, user_id, ends_on);

-- Assignment -------------------------------------------------------------------
-- coach_user_id stays the lead coach of a series or session; assistants are listed here.

create table class_series_assistants (
  org_id    uuid not null references orgs (id) on delete cascade,
  series_id uuid not null,
  user_id   uuid not null,
  primary key (series_id, user_id),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade,
  foreign key (org_id, series_id) references class_series (org_id, id) on delete cascade
);

create table class_session_assistants (
  org_id     uuid not null references orgs (id) on delete cascade,
  session_id uuid not null,
  user_id    uuid not null,
  primary key (session_id, user_id),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade,
  foreign key (org_id, session_id) references class_sessions (org_id, id) on delete cascade
);
create index class_session_assistants_user_idx on class_session_assistants (org_id, user_id);
create index class_sessions_coach_idx on class_sessions (org_id, coach_user_id, starts_at);

-- True once the coaches of this one session were changed (a substitute, say). Changing the series leaves them alone.
alter table class_sessions add column own_coaches boolean not null default false;

-- Cover ------------------------------------------------------------------------

create table cover_requests (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs (id) on delete cascade,
  session_id   uuid not null,
  -- The coach who cannot make it, whose place the one who accepts takes.
  user_id      uuid not null,
  role         text not null check (role in ('lead', 'assistant')),
  requested_by uuid references users (id) on delete set null,
  note         text,
  -- expired: the class began and nobody had taken it.
  status       text not null default 'open' check (status in ('open', 'filled', 'canceled', 'expired')),
  -- Managers are told if nobody has accepted by then. The request stays open.
  respond_by   timestamptz not null,
  escalated_at timestamptz,
  accepted_by  uuid references users (id) on delete set null,
  closed_at    timestamptz,
  request_id   uuid not null,
  created_at   timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade,
  foreign key (org_id, session_id) references class_sessions (org_id, id) on delete cascade
);
create unique index cover_requests_open_key on cover_requests (session_id, user_id) where status = 'open';
create index cover_requests_due_idx on cover_requests (respond_by) where status = 'open';

-- The colleagues who were asked: qualified and free when the request was made.
create table cover_invitations (
  org_id       uuid not null references orgs (id) on delete cascade,
  cover_id     uuid not null,
  user_id      uuid not null,
  answer       text check (answer in ('accepted', 'declined')),
  answered_at  timestamptz,
  primary key (cover_id, user_id),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade,
  foreign key (org_id, cover_id) references cover_requests (org_id, id) on delete cascade
);
create index cover_invitations_user_idx on cover_invitations (org_id, user_id);

-- Calendar feed ----------------------------------------------------------------
-- The address is the secret; only its hash is kept, so it is shown once and can be replaced.

create table coach_calendar_feeds (
  org_id     uuid not null references orgs (id) on delete cascade,
  user_id    uuid not null,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id),
  foreign key (org_id, user_id) references org_members (org_id, user_id) on delete cascade
);

-- Hours and pay ----------------------------------------------------------------

-- A rate holds from its date until the next one for the same coach and role. Amounts are in the gym's currency.
create table coach_pay_rates (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs (id) on delete cascade,
  user_id        uuid not null,
  role           text not null check (role in ('lead', 'assistant')),
  basis          text not null check (basis in ('class', 'hour', 'head')),
  amount         integer not null check (amount >= 0),
  effective_from date not null,
  created_by     uuid references users (id) on delete set null,
  created_at     timestamptz not null default now(),
  unique (org_id, user_id, role, effective_from),
  foreign key (org_id, user_id) references coach_profiles (org_id, user_id) on delete cascade
);

create table pay_periods (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  starts_on  date not null,
  ends_on    date not null,
  currency   char(3) not null,
  closed_at  timestamptz,
  closed_by  uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  check (ends_on >= starts_on)
);

-- What a closed period came to, class by class. Written when it closes and never again: names, times and
-- rates are copies, so nothing that happens to the schedule or the staff later can change them.
create table pay_lines (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs (id) on delete cascade,
  period_id   uuid not null,
  user_id     uuid not null,
  coach_name  text not null,
  session_id  uuid not null,
  class_name  text not null,
  location    text not null,
  timezone    text not null,
  starts_at   timestamptz not null,
  role        text not null check (role in ('lead', 'assistant')),
  minutes     integer not null,
  attended    integer not null,
  -- Null when the coach had no rate.
  basis       text check (basis in ('class', 'hour', 'head')),
  rate        integer,
  amount      bigint,
  unique (period_id, session_id, user_id),
  foreign key (org_id, period_id) references pay_periods (org_id, id) on delete cascade
);

create table pay_corrections (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  period_id  uuid not null,
  user_id    uuid not null,
  coach_name text not null,
  minutes    integer not null default 0,
  amount     integer not null default 0,
  reason     text not null,
  created_by uuid references users (id) on delete set null,
  request_id uuid not null,
  created_at timestamptz not null default now(),
  unique (org_id, request_id),
  foreign key (org_id, period_id) references pay_periods (org_id, id) on delete cascade,
  check (minutes <> 0 or amount <> 0)
);
create index pay_corrections_period_idx on pay_corrections (org_id, period_id);

-- Tenancy ----------------------------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array[
    'coach_profiles', 'coach_class_types', 'coach_qualifications', 'coach_notes', 'coach_weekly_hours', 'coach_date_hours', 'coach_time_off',
    'class_series_assistants', 'class_session_assistants', 'cover_requests', 'cover_invitations', 'coach_calendar_feeds',
    'coach_pay_rates', 'pay_periods', 'pay_lines', 'pay_corrections'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update on coach_profiles, coach_time_off, cover_requests, cover_invitations to openjim_app;
grant select, insert, update, delete on coach_notes, coach_date_hours, coach_calendar_feeds to openjim_app;
grant select, insert, delete on
  coach_class_types, coach_qualifications, coach_weekly_hours, class_series_assistants, class_session_assistants, coach_pay_rates
  to openjim_app;
grant select, insert, update (closed_at, closed_by), delete on pay_periods to openjim_app;
create policy closed_stays on pay_periods as restrictive for delete to openjim_app using (closed_at is null);
-- Closed figures and corrections are append-only for tenant code.
grant select, insert on pay_lines, pay_corrections to openjim_app;

-- Existing gyms: the default Admin role runs the coaches. Pay stays with the owner until they grant it.
update roles set permissions = permissions || array['coach.manage']
  where name = 'Admin' and not is_owner and 'schedule.manage' = any (permissions);
