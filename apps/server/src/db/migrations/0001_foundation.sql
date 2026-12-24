-- Phase 0 foundation: identity, organizations, locations, roles, event outbox.
--
-- Tenancy model: every tenant table carries org_id and has row-level security.
-- Request code runs inside a transaction that switches to the unprivileged
-- role openjim_app and sets app.org_id, so a missing WHERE clause cannot leak
-- another organization's rows. System code (login, migrations, the outbox
-- relay) uses the connection's own role, which owns the tables.

do $$
begin
  if not exists (select from pg_roles where rolname = 'openjim_app') then
    create role openjim_app nologin;
  end if;
end $$;

grant openjim_app to current_user;

create function app_org_id() returns uuid
  language sql stable
  as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;

create table users (
  id            uuid primary key default gen_random_uuid(),
  email         text not null,
  name          text not null,
  password_hash text,
  created_at    timestamptz not null default now()
);
create unique index users_email_key on users (lower(email));

create table sessions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  token_hash  text not null unique,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null
);
create index sessions_user_id_idx on sessions (user_id);

create table orgs (
  id               uuid primary key default gen_random_uuid(),
  name             text not null,
  default_currency char(3) not null default 'USD',
  created_at       timestamptz not null default now()
);

create table locations (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  timezone   text not null,
  created_at timestamptz not null default now()
);
create index locations_org_id_idx on locations (org_id);

create table roles (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs (id) on delete cascade,
  name        text not null,
  is_owner    boolean not null default false,
  permissions text[] not null default '{}',
  created_at  timestamptz not null default now(),
  unique (org_id, name),
  unique (org_id, id)
);

create table org_members (
  org_id     uuid not null references orgs (id) on delete cascade,
  user_id    uuid not null references users (id) on delete cascade,
  role_id    uuid not null,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id),
  -- The role must belong to the same organization.
  foreign key (org_id, role_id) references roles (org_id, id)
);
create index org_members_user_id_idx on org_members (user_id);

create table outbox_events (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs (id) on delete cascade,
  type          text not null,
  payload       jsonb not null,
  occurred_at   timestamptz not null default now(),
  dispatched_at timestamptz
);
create index outbox_events_pending_idx on outbox_events (occurred_at) where dispatched_at is null;
create index outbox_events_org_idx on outbox_events (org_id, occurred_at);

-- Row-level security -------------------------------------------------------

alter table orgs enable row level security;
create policy tenant on orgs to openjim_app
  using (id = app_org_id()) with check (id = app_org_id());

alter table locations enable row level security;
create policy tenant on locations to openjim_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());

alter table roles enable row level security;
create policy tenant on roles to openjim_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());

alter table org_members enable row level security;
create policy tenant on org_members to openjim_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());

alter table outbox_events enable row level security;
create policy tenant on outbox_events to openjim_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());

-- A tenant sees only users who belong to it, and never password hashes.
alter table users enable row level security;
create policy tenant_members on users for select to openjim_app
  using (exists (select 1 from org_members m where m.user_id = users.id));

grant select, update (name) on orgs to openjim_app;
grant select, insert, update, delete on locations, roles, org_members to openjim_app;
grant select, insert on outbox_events to openjim_app;
grant select (id, email, name, created_at) on users to openjim_app;
-- sessions: no access for openjim_app.
