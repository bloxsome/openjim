-- Phase 1: people, plans, billing, scheduling, attendance, documents.
-- Every table here is tenant data: org_id + row-level security, like 0001.

alter table orgs add column slug text;
update orgs set slug = trim(both '-' from regexp_replace(lower(name), '[^a-z0-9]+', '-', 'g')) || '-' || substr(id::text, 1, 6);
alter table orgs alter column slug set not null;
create unique index orgs_slug_key on orgs (slug);
-- Which payment provider this organization charges through. Null = manual payments only.
alter table orgs add column payment_provider text;
grant update (payment_provider) on orgs to openjim_app;

-- People ---------------------------------------------------------------------
-- A person is a member or lead of one organization. user_id links the profile
-- to a sign-in account once they have one; staff-created profiles start without.

create table people (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  user_id    uuid references users (id) on delete set null,
  first_name text not null,
  last_name  text not null,
  email      text,
  phone      text,
  status     text not null default 'lead' check (status in ('lead', 'active', 'inactive')),
  notes      text,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, user_id)
);
create unique index people_org_email_key on people (org_id, lower(email)) where email is not null;
create index people_org_name_idx on people (org_id, last_name, first_name);

-- Plans ----------------------------------------------------------------------

create table plans (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs (id) on delete cascade,
  name               text not null,
  description        text,
  kind               text not null check (kind in ('recurring', 'pack', 'drop_in')),
  price_amount       integer not null check (price_amount >= 0),
  currency           char(3) not null,
  interval_unit      text check (interval_unit in ('week', 'month', 'year')),
  interval_count     integer check (interval_count >= 1),
  class_credits      integer check (class_credits >= 1),
  expires_after_days integer check (expires_after_days >= 1),
  active             boolean not null default true,
  created_at         timestamptz not null default now(),
  unique (org_id, id),
  check (kind <> 'recurring' or (interval_unit is not null and interval_count is not null)),
  check (kind = 'recurring' or class_credits is not null)
);

-- Billing --------------------------------------------------------------------
-- OpenJim owns subscriptions and invoices; a payment provider only stores
-- payment methods and moves money. No card data is stored here, only the
-- provider's tokens and display details (brand, last four digits).

create table provider_customers (
  org_id               uuid not null references orgs (id) on delete cascade,
  person_id            uuid not null,
  provider             text not null,
  provider_customer_id text not null,
  created_at           timestamptz not null default now(),
  primary key (org_id, person_id, provider),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);

create table payment_methods (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs (id) on delete cascade,
  person_id          uuid not null,
  provider           text not null,
  provider_method_id text not null,
  kind               text not null,
  brand              text,
  last4              text,
  is_default         boolean not null default false,
  created_at         timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, provider, provider_method_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
create index payment_methods_person_idx on payment_methods (org_id, person_id);

create table subscriptions (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references orgs (id) on delete cascade,
  person_id            uuid not null,
  plan_id              uuid not null,
  status               text not null check (status in ('active', 'past_due', 'canceled', 'expired')),
  -- Price is copied from the plan at purchase, so editing a plan never changes what existing members pay.
  price_amount         integer not null check (price_amount >= 0),
  currency             char(3) not null,
  -- Null = paid outside OpenJim (cash, transfer); renewals then create open invoices for staff to mark paid.
  payment_method_id    uuid,
  started_at           timestamptz not null default now(),
  current_period_start timestamptz not null default now(),
  -- Recurring: next charge date. Packs: when unused credits expire (null = never).
  current_period_end   timestamptz,
  cancel_at_period_end boolean not null default false,
  -- Class bookings left: this period (recurring) or in total (packs). Null = unlimited.
  credits_remaining    integer check (credits_remaining >= 0),
  ended_at             timestamptz,
  created_at           timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, plan_id) references plans (org_id, id),
  foreign key (org_id, payment_method_id) references payment_methods (org_id, id)
);
create index subscriptions_person_idx on subscriptions (org_id, person_id);
create index subscriptions_due_idx on subscriptions (current_period_end) where status in ('active', 'past_due');

create table invoices (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs (id) on delete cascade,
  person_id       uuid not null,
  subscription_id uuid,
  status          text not null check (status in ('open', 'paid', 'void', 'uncollectible')),
  description     text not null,
  amount          integer not null check (amount >= 0),
  currency        char(3) not null,
  -- The billing period this invoice pays for. Unique per subscription, so a renewal can never be billed twice.
  period_start    timestamptz,
  period_end      timestamptz,
  attempt_count   integer not null default 0,
  next_attempt_at timestamptz,
  paid_at         timestamptz,
  created_at      timestamptz not null default now(),
  unique (org_id, id),
  unique (subscription_id, period_start),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, subscription_id) references subscriptions (org_id, id)
);
create index invoices_person_idx on invoices (org_id, person_id, created_at desc);
create index invoices_retry_idx on invoices (next_attempt_at) where status = 'open' and next_attempt_at is not null;

create table payments (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references orgs (id) on delete cascade,
  invoice_id          uuid not null,
  -- 'manual' for money taken outside OpenJim, otherwise the provider's name.
  provider            text not null,
  provider_payment_id text,
  status              text not null check (status in ('succeeded', 'pending', 'failed')),
  amount              integer not null check (amount >= 0),
  refunded_amount     integer not null default 0 check (refunded_amount >= 0 and refunded_amount <= amount),
  currency            char(3) not null,
  failure_reason      text,
  note                text,
  -- Sent to the provider so a retried request can never charge twice.
  idempotency_key     text not null unique,
  created_at          timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, invoice_id) references invoices (org_id, id) on delete cascade
);
create index payments_invoice_idx on payments (org_id, invoice_id);
create unique index payments_provider_ref_key on payments (provider, provider_payment_id) where provider_payment_id is not null;

-- Scheduling -----------------------------------------------------------------

create table class_series (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references orgs (id) on delete cascade,
  location_id       uuid not null references locations (id) on delete cascade,
  name              text not null,
  description       text,
  coach_user_id     uuid references users (id) on delete set null,
  -- 0 = Sunday ... 6 = Saturday, in the location's time zone.
  weekdays          smallint[] not null,
  -- Wall-clock 'HH:MM' in the location's time zone, so a 6:00 class stays at 6:00 across daylight saving changes.
  start_time        text not null,
  duration_minutes  integer not null check (duration_minutes > 0),
  capacity          integer not null check (capacity > 0),
  starts_on         date not null,
  ends_on           date,
  active            boolean not null default true,
  -- Sessions exist for every matching day up to and including this date.
  generated_through date,
  created_at        timestamptz not null default now(),
  unique (org_id, id)
);

create table class_sessions (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs (id) on delete cascade,
  location_id   uuid not null references locations (id) on delete cascade,
  series_id     uuid,
  name          text not null,
  coach_user_id uuid references users (id) on delete set null,
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  capacity      integer not null check (capacity > 0),
  status        text not null default 'scheduled' check (status in ('scheduled', 'canceled')),
  created_at    timestamptz not null default now(),
  unique (org_id, id),
  unique (series_id, starts_at),
  foreign key (org_id, series_id) references class_series (org_id, id) on delete set null (series_id)
);
create index class_sessions_time_idx on class_sessions (org_id, starts_at);

create table reservations (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs (id) on delete cascade,
  session_id      uuid not null,
  person_id       uuid not null,
  status          text not null check (status in ('booked', 'waitlisted', 'canceled')),
  -- The membership or pack this booking draws on. Null when staff overrode eligibility.
  subscription_id uuid,
  -- True while this booking holds one credit from subscription_id.
  credit_held     boolean not null default false,
  created_at      timestamptz not null default now(),
  canceled_at     timestamptz,
  unique (org_id, id),
  foreign key (org_id, session_id) references class_sessions (org_id, id) on delete cascade,
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, subscription_id) references subscriptions (org_id, id)
);
-- One live reservation per person per session.
create unique index reservations_live_key on reservations (session_id, person_id) where status <> 'canceled';
create index reservations_session_idx on reservations (org_id, session_id, status, created_at);
create index reservations_person_idx on reservations (org_id, person_id);

create table checkins (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs (id) on delete cascade,
  person_id     uuid not null,
  session_id    uuid,
  location_id   uuid not null references locations (id) on delete cascade,
  method        text not null check (method in ('staff', 'app', 'kiosk')),
  checked_in_at timestamptz not null default now(),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, session_id) references class_sessions (org_id, id) on delete cascade
);
create unique index checkins_session_person_key on checkins (session_id, person_id) where session_id is not null;
create index checkins_person_idx on checkins (org_id, person_id, checked_in_at desc);

-- Documents ------------------------------------------------------------------
-- A signature is evidence: it points at the exact text that was shown, which is
-- kept forever in document_versions, and neither table can be edited by tenant code.

create table documents (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  required   boolean not null default true,
  active     boolean not null default true,
  version    integer not null default 1,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);

create table document_versions (
  org_id       uuid not null references orgs (id) on delete cascade,
  document_id  uuid not null,
  version      integer not null,
  body         text not null,
  published_at timestamptz not null default now(),
  primary key (document_id, version),
  foreign key (org_id, document_id) references documents (org_id, id) on delete cascade
);

create table signatures (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references orgs (id) on delete cascade,
  document_id       uuid not null,
  version           integer not null,
  person_id         uuid not null,
  signed_name       text not null,
  -- The account that was signed in, and where the signature came from.
  signed_by_user_id uuid references users (id) on delete set null,
  ip                text,
  user_agent        text,
  signed_at         timestamptz not null default now(),
  unique (document_id, version, person_id),
  foreign key (document_id, version) references document_versions (document_id, version),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
create index signatures_person_idx on signatures (org_id, person_id);

-- Row-level security ---------------------------------------------------------

do $$
declare t text;
begin
  foreach t in array array[
    'people', 'plans', 'provider_customers', 'payment_methods', 'subscriptions', 'invoices', 'payments',
    'class_series', 'class_sessions', 'reservations', 'checkins', 'documents', 'document_versions', 'signatures'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update, delete on
  people, plans, provider_customers, payment_methods, subscriptions, invoices, payments,
  class_series, class_sessions, reservations, checkins, documents
  to openjim_app;
-- Published text and signatures are append-only for tenant code.
grant select, insert on document_versions, signatures to openjim_app;

-- A tenant may also see the accounts of its own members (people with a login), still without password hashes.
drop policy tenant_members on users;
create policy tenant_members on users for select to openjim_app
  using (
    exists (select 1 from org_members m where m.user_id = users.id)
    or exists (select 1 from people p where p.user_id = users.id)
  );
