-- Check-in by kiosk, by rotating code, by card or tag, and from the app, under
-- one set of rules per gym.

-- Gives the tables below a composite key to point at, like every other tenant table.
alter table locations add constraint locations_tenant_key unique (org_id, id);

-- A gym without a row uses the defaults in modules/checkin/settings.ts.
create table checkin_settings (
  org_id               uuid primary key references orgs (id) on delete cascade,
  -- Kiosk and app check-in open this long before a class starts, and close when it ends.
  opens_minutes_before integer not null check (opens_minutes_before between 5 and 240),
  -- What to do about someone who has not signed, has nothing that covers the visit, or owes a payment.
  waiver_policy        text not null check (waiver_policy in ('block', 'warn', 'allow')),
  membership_policy    text not null check (membership_policy in ('block', 'warn', 'allow')),
  past_due_policy      text not null check (past_due_policy in ('block', 'warn', 'allow')),
  -- gym_code: the poster's or a kiosk's code; kiosk_code: only a kiosk's, which changes all the time.
  app_checkin          text not null check (app_checkin in ('off', 'anywhere', 'gym_code', 'kiosk_code')),
  kiosk_lookup         boolean not null,
  kiosk_open_gym       boolean not null,
  -- A second open-gym check-in within this time is the same visit.
  repeat_minutes       integer not null check (repeat_minutes between 1 and 1440)
);

-- Both codes shown at a location are computed from this; replacing it makes every printed poster worthless.
create table location_checkin_secrets (
  location_id uuid primary key,
  org_id      uuid not null references orgs (id) on delete cascade,
  secret      text not null,
  foreign key (org_id, location_id) references locations (org_id, id) on delete cascade
);

create table checkin_credentials (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs (id) on delete cascade,
  person_id    uuid not null,
  kind         text not null check (kind in ('qr', 'card_code', 'nfc')),
  label        text,
  -- qr: what the device computes its codes from, and the sign-in on that device. The credential ends when the sign-in does.
  secret       text,
  session_id   uuid references sessions (id) on delete cascade,
  expires_at   timestamptz,
  -- qr: the time step of the last code accepted. Only later ones are, so a code works once.
  last_step    bigint,
  -- card_code and nfc: a hash of what the reader yields.
  value_hash   text,
  created_by_user_id uuid references users (id) on delete set null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz,
  unique (org_id, id),
  -- One per gym and sign-in, also after it is revoked: a stolen phone must not simply ask for another.
  unique (org_id, session_id),
  check ((kind = 'qr') = (secret is not null and session_id is not null and expires_at is not null)),
  check ((kind = 'qr') = (value_hash is null)),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
-- One live holder per card or tag. A revoked one can be given to someone else.
create unique index checkin_credentials_value_key on checkin_credentials (org_id, value_hash) where revoked_at is null;
create index checkin_credentials_person_idx on checkin_credentials (org_id, person_id);
create index checkin_credentials_session_idx on checkin_credentials (session_id) where session_id is not null;

create table kiosks (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs (id) on delete cascade,
  location_id        uuid not null,
  name               text not null,
  -- Null until a tablet has been paired.
  token_hash         text unique,
  pairing_code_hash  text unique,
  pairing_expires_at timestamptz,
  created_at         timestamptz not null default now(),
  last_seen_at       timestamptz,
  revoked_at         timestamptz,
  unique (org_id, id),
  foreign key (org_id, location_id) references locations (org_id, id) on delete cascade
);
create index kiosks_org_idx on kiosks (org_id, created_at);

-- Someone a kiosk has identified and may check in for the next moments. The
-- kiosk gets the id of this row and never the person's.
create table kiosk_visits (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  kiosk_id   uuid not null,
  person_id  uuid not null,
  -- Made up by the kiosk, so that a scan repeated after a lost answer is not refused as a used code.
  request_id uuid not null,
  expires_at timestamptz not null,
  unique (kiosk_id, request_id),
  foreign key (org_id, kiosk_id) references kiosks (org_id, id) on delete cascade,
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);

alter table checkins
  -- Reasons to refuse this check-in that the gym's rules or a staff member let pass.
  add column problems text[] not null default '{}',
  add column override_reason text,
  add column overridden_by_user_id uuid references users (id) on delete set null;

do $$
declare t text;
begin
  foreach t in array array['checkin_settings', 'location_checkin_secrets', 'checkin_credentials', 'kiosks', 'kiosk_visits'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update on checkin_settings, location_checkin_secrets, checkin_credentials, kiosks to openjim_app;
grant select, insert, delete on kiosk_visits to openjim_app;

update roles set permissions = permissions || array['checkin.manage']
  where name = 'Admin' and not is_owner and 'org.update' = any (permissions);
