-- Appointments that repeat. Each date is an appointment and a booking like any other; the series only says that they
-- belong together, so booking, moving, canceling and paying work on them one by one.
create table appointment_series (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references orgs (id) on delete cascade,
  person_id         uuid not null,
  every_weeks       integer not null check (every_weeks between 1 and 4),
  -- What each one costs before tax, as agreed when they were booked, because most are paid much later. Null: the type has no price.
  price_amount      integer check (price_amount >= 0),
  -- Made by the client, so that a repeated request does not book twice.
  request_id        uuid not null,
  booked_by_user_id uuid references users (id) on delete set null,
  created_at        timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);

alter table appointment_bookings
  add column series_id uuid,
  -- How it will be paid, while nothing has paid for it: with a plan as soon as one covers it, or closer to the time
  -- by charging payment_method_id or at the gym.
  add column pay_with text check (pay_with in ('plan', 'method', 'later')),
  add foreign key (org_id, series_id) references appointment_series (org_id, id),
  add check (pay_with is null or (series_id is not null and subscription_id is null and invoice_id is null));
create index appointment_bookings_series_idx on appointment_bookings (org_id, series_id) where series_id is not null;
create index appointment_bookings_to_pay_idx on appointment_bookings (appointment_id) where pay_with is not null and status = 'booked';

alter table appointment_series enable row level security;
create policy tenant on appointment_series to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert on appointment_series to openjim_app;
