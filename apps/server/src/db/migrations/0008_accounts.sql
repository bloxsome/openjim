-- Accounts: proving an email address, resetting a password, and inviting staff
-- instead of handing access to whoever holds an account with that email.

alter table users add column email_verified_at timestamptz;

-- One live link per person and purpose: issuing a new one overwrites the old.
create table user_tokens (
  user_id    uuid not null references users (id) on delete cascade,
  purpose    text not null check (purpose in ('reset', 'verify')),
  token_hash text not null unique,
  -- The gym whose own provider carried the link, and could therefore read it; null = the installation's sender.
  via_org_id uuid references orgs (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz,
  primary key (user_id, purpose)
);
-- user_tokens: no access for openjim_app, as for sessions.

create table staff_invites (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs (id) on delete cascade,
  -- Lower case, so that the index below means one invite per address.
  email       text not null check (email = lower(email)),
  name        text not null,
  role_id     uuid not null,
  token_hash  text not null unique,
  invited_by  uuid references users (id) on delete set null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  accepted_at timestamptz,
  -- A role nobody holds can be deleted; invites to it go with it.
  foreign key (org_id, role_id) references roles (org_id, id) on delete cascade
);
create unique index staff_invites_open_key on staff_invites (org_id, email) where accepted_at is null;

alter table staff_invites enable row level security;
create policy tenant on staff_invites to openjim_app
  using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on staff_invites to openjim_app;

-- Reservations canceled together with their class carry the same instant, which
-- tells the people to notify apart from those who had given up their place before.
alter table class_sessions add column canceled_at timestamptz;
