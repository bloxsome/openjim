-- Holds, plan switches, a chosen start date and a billing day for the whole gym.

create table billing_settings (
  org_id                uuid primary key references orgs (id) on delete cascade,
  -- Monthly plans sold from now on bill on this day. It stops at 28 so that every month has it. Null = the day each was sold.
  billing_day           integer check (billing_day between 1 and 28),
  -- What members may do about a hold on their own: nothing, ask staff, or start one.
  member_holds          text not null check (member_holds in ('off', 'request', 'start')),
  member_hold_max_days  integer not null check (member_hold_max_days between 1 and 365),
  member_holds_per_year integer not null check (member_holds_per_year between 1 and 12)
);

-- Charged for every billing period spent on hold, instead of the price.
alter table plans add column hold_fee_amount integer not null default 0 check (hold_fee_amount >= 0);

-- Billing periods are counted from here. Null = from started_at, as it is until a hold, a switch or a billing day moves them.
alter table subscriptions add column billing_anchor timestamptz;
-- The gym's billing day when it was sold. A period that begins on another day is charged in proportion.
alter table subscriptions add column billing_day integer check (billing_day between 1 and 28);

-- On a line that charges or credits part of a billing period: the listed price of a whole one.
alter table invoice_lines add column whole_amount integer check (whole_amount >= 0);

create table membership_holds (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references orgs (id) on delete cascade,
  subscription_id      uuid not null,
  status               text not null check (status in ('requested', 'declined', 'scheduled', 'active', 'ended', 'canceled')),
  -- From this instant up to, not including, that one. Null = until someone ends it.
  starts_at            timestamptz not null,
  ends_at              timestamptz check (ends_at >= starts_at),
  -- The calendar the days on hold are counted on.
  timezone             text not null,
  reason               text not null check (reason in ('injury', 'travel', 'family', 'work', 'money', 'other')),
  note                 text,
  by_member            boolean not null,
  -- The plan's fee when the hold was agreed, and when it is next due.
  fee_amount           integer not null check (fee_amount >= 0),
  next_fee_at          timestamptz,
  -- What to do with the bookings in this time. Null = there were none.
  bookings             text check (bookings in ('cancel', 'keep')),
  bookings_canceled_at timestamptz,
  -- Whether the days on hold have been added to the period they interrupted.
  time_returned        boolean not null default false,
  request_id           uuid not null,
  created_by           uuid references users (id) on delete set null,
  created_at           timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, subscription_id) references subscriptions (org_id, id) on delete cascade
);
create unique index membership_holds_live_key on membership_holds (subscription_id) where status in ('requested', 'scheduled', 'active');
create index membership_holds_subscription_idx on membership_holds (org_id, subscription_id, starts_at);

create table plan_switches (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs (id) on delete cascade,
  subscription_id uuid not null,
  -- 'scheduled' waits for the renewal, 'charging' for the provider to say whether the difference was paid.
  status          text not null check (status in ('scheduled', 'charging', 'applied', 'failed', 'canceled')),
  from_plan_id    uuid not null,
  to_plan_id      uuid not null,
  -- The new plan's listed price as agreed, which renewals keep.
  price_amount    integer not null check (price_amount >= 0),
  -- For a switch in the middle of a period, as shown to staff: what follows is applied once the difference is paid.
  invoice_id      uuid,
  credits         integer check (credits >= 0),
  billing_anchor  timestamptz,
  billing_day     integer,
  -- Unused time worth more than the new plan costs goes back to the member.
  pay_back_amount integer not null default 0 check (pay_back_amount >= 0),
  applied_at      timestamptz,
  request_id      uuid not null,
  created_by      uuid references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  check ((status = 'applied') = (applied_at is not null)),
  foreign key (org_id, subscription_id) references subscriptions (org_id, id) on delete cascade,
  foreign key (org_id, from_plan_id) references plans (org_id, id),
  foreign key (org_id, to_plan_id) references plans (org_id, id),
  foreign key (org_id, invoice_id) references invoices (org_id, id) on delete cascade
);
create unique index plan_switches_live_key on plan_switches (subscription_id) where status in ('scheduled', 'charging');
create index plan_switches_subscription_idx on plan_switches (org_id, subscription_id);
create index plan_switches_invoice_idx on plan_switches (invoice_id) where invoice_id is not null;

-- Which refunds pay a switch back, so that one the provider rejects is seen to be still owed.
alter table refunds add column plan_switch_id uuid;
alter table refunds add foreign key (org_id, plan_switch_id) references plan_switches (org_id, id);
create index refunds_plan_switch_idx on refunds (plan_switch_id) where plan_switch_id is not null;

do $$
declare t text;
begin
  foreach t in array array['billing_settings', 'membership_holds', 'plan_switches'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update on billing_settings, membership_holds, plan_switches to openjim_app;
