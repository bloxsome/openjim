-- Appointments: one-to-one and small-group sessions booked against a coach's free time.
-- They are not class sessions: a class is on the schedule whether or not anyone comes.

-- Lets one constraint compare ids and time ranges together.
create extension if not exists btree_gist;

create table appointment_types (
  id                     uuid primary key default gen_random_uuid(),
  org_id                 uuid not null references orgs (id) on delete cascade,
  name                   text not null,
  description            text,
  duration_minutes       integer not null check (duration_minutes between 5 and 480),
  capacity               integer not null check (capacity between 1 and 20),
  -- Kept free on the coach's calendar around each appointment.
  buffer_before_minutes  integer not null check (buffer_before_minutes between 0 and 120),
  buffer_after_minutes   integer not null check (buffer_after_minutes between 0 and 120),
  -- Offered times fall on these minutes of the local clock.
  start_every_minutes    integer not null check (start_every_minutes in (15, 30, 60)),
  -- Per person and session. Null: it can only be booked with a membership or pack that covers it.
  price_amount           integer check (price_amount >= 0),
  currency               char(3) not null,
  tax_rate_id            uuid,
  -- Who offers it and where. Null: every active coach, every location. Types and staff are
  -- never deleted, only switched off, so an id here cannot dangle.
  coach_user_ids         uuid[] check (cardinality(coach_user_ids) > 0),
  location_ids           uuid[] check (cardinality(location_ids) > 0),
  -- Can be booked from a link by someone without an account.
  public                 boolean not null,
  min_notice_minutes     integer not null check (min_notice_minutes between 0 and 20160),
  booking_horizon_days   integer not null check (booking_horizon_days between 1 and 180),
  -- Canceling later than this before the start is late.
  cancel_cutoff_minutes  integer not null check (cancel_cutoff_minutes between 0 and 20160),
  -- What someone who cancels late or does not come loses: the credit or payment, and a fee on top.
  late_cancel_forfeits   boolean not null,
  late_cancel_fee_amount integer not null check (late_cancel_fee_amount >= 0),
  no_show_forfeits       boolean not null,
  no_show_fee_amount     integer not null check (no_show_fee_amount >= 0),
  active                 boolean not null default true,
  created_at             timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, tax_rate_id) references tax_rates (org_id, id)
);
create unique index appointment_types_name_key on appointment_types (org_id, lower(name));

create table appointments (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs (id) on delete cascade,
  type_id       uuid not null,
  location_id   uuid not null,
  coach_user_id uuid not null,
  starts_at     timestamptz not null,
  ends_at       timestamptz not null,
  -- The time with its buffers, as they were when it was booked.
  blocked_from  timestamptz not null,
  blocked_to    timestamptz not null,
  capacity      integer not null check (capacity >= 1),
  status        text not null default 'scheduled' check (status in ('scheduled', 'canceled')),
  created_at    timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, type_id) references appointment_types (org_id, id),
  foreign key (org_id, location_id) references locations (org_id, id),
  foreign key (org_id, coach_user_id) references coach_profiles (org_id, user_id),
  check (blocked_from <= starts_at and starts_at < ends_at and ends_at <= blocked_to),
  -- The last word on a coach being in one place at a time. Bookings hold the coach's row and check first, to say it in words.
  constraint appointments_one_at_a_time
    exclude using gist (org_id with =, coach_user_id with =, tstzrange(blocked_from, blocked_to) with &&) where (status = 'scheduled')
);
create index appointments_time_idx on appointments (org_id, starts_at);

-- A person's place in an appointment, and what pays for it.
create table appointment_bookings (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references orgs (id) on delete cascade,
  appointment_id    uuid not null,
  person_id         uuid not null,
  status            text not null default 'booked' check (status in ('booked', 'completed', 'canceled', 'no_show')),
  -- Canceled after the cutoff.
  late              boolean not null default false,
  -- The membership or pack it draws on. Null when it is paid for on its own, or free.
  subscription_id   uuid,
  credit_held       boolean not null default false,
  invoice_id        uuid,
  -- For canceling late or not coming.
  fee_invoice_id    uuid,
  payment_method_id uuid,
  -- The first charge has no outcome yet: the time is held, but nobody has been told that it is booked.
  awaiting_payment  boolean not null default false,
  -- Canceled in time, and the money has not gone back yet.
  refund_due        boolean not null default false,
  -- For someone without an account to see and cancel it.
  guest_token       text,
  -- Made by the client, so that a repeated request does not book twice.
  request_id        uuid not null,
  booked_by_user_id uuid references users (id) on delete set null,
  created_at        timestamptz not null default now(),
  canceled_at       timestamptz,
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, appointment_id) references appointments (org_id, id) on delete cascade,
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, subscription_id) references subscriptions (org_id, id),
  foreign key (org_id, invoice_id) references invoices (org_id, id),
  foreign key (org_id, fee_invoice_id) references invoices (org_id, id),
  foreign key (org_id, payment_method_id) references payment_methods (org_id, id) on delete set null (payment_method_id),
  check (not credit_held or subscription_id is not null),
  check (subscription_id is null or invoice_id is null),
  check (not awaiting_payment or status = 'booked'),
  check ((status = 'canceled') = (canceled_at is not null))
);
create unique index appointment_bookings_live_key on appointment_bookings (appointment_id, person_id) where status <> 'canceled';
create unique index appointment_bookings_guest_key on appointment_bookings (guest_token) where guest_token is not null;
create index appointment_bookings_person_idx on appointment_bookings (org_id, person_id);
create index appointment_bookings_invoice_idx on appointment_bookings (org_id, invoice_id) where invoice_id is not null;
create index appointment_bookings_fee_idx on appointment_bookings (org_id, fee_invoice_id) where fee_invoice_id is not null;
create index appointment_bookings_unsettled_idx on appointment_bookings (created_at) where awaiting_payment or refund_due;

-- What a coach writes down about a client. Only its author ever reads one.
create table client_notes (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs (id) on delete cascade,
  person_id      uuid not null,
  author_user_id uuid not null references users (id) on delete cascade,
  body           text not null,
  -- Made by the client, so that a repeated request does not write it twice.
  request_id     uuid not null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (org_id, request_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
create index client_notes_author_idx on client_notes (org_id, author_user_id, person_id, created_at desc);

-- The appointment types a plan covers, besides its classes and open gym.
alter table plans add column appointment_type_ids uuid[] not null default '{}';

alter table checkins
  add column appointment_id uuid,
  add foreign key (org_id, appointment_id) references appointments (org_id, id) on delete cascade,
  add check (session_id is null or appointment_id is null);
create unique index checkins_appointment_person_key on checkins (appointment_id, person_id) where appointment_id is not null;

-- Appointments are paid at a rate of their own. In a closed period, session_id is then the appointment's id.
alter table coach_pay_rates drop constraint coach_pay_rates_role_check;
alter table coach_pay_rates add constraint coach_pay_rates_role_check check (role in ('lead', 'assistant', 'appointment'));
alter table pay_lines drop constraint pay_lines_role_check;
alter table pay_lines add constraint pay_lines_role_check check (role in ('lead', 'assistant', 'appointment'));

do $$
declare t text;
begin
  foreach t in array array['appointment_types', 'appointments', 'appointment_bookings', 'client_notes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update on appointment_types, appointments, appointment_bookings to openjim_app;
grant select, insert, update, delete on client_notes to openjim_app;

update roles set permissions = permissions || array['appointment.manage']
  where name in ('Admin', 'Front desk') and not is_owner and 'attendance.manage' = any (permissions);
