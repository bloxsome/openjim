-- Invoice lines and sales tax, and billing periods in the gym's time zone.

create table tax_rates (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  -- Millionths of the price, so every rate of up to four decimals is exact: 8.875% = 88750.
  rate_ppm   integer not null check (rate_ppm between 0 and 1000000),
  -- True: the tax is part of the listed price. False: it is added on top.
  inclusive  boolean not null,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);
create unique index tax_rates_name_key on tax_rates (org_id, lower(name)) where active;

alter table plans add column tax_rate_id uuid;
alter table plans add foreign key (org_id, tax_rate_id) references tax_rates (org_id, id);

-- What an invoice charges for. The tax rate is copied here at the time of sale,
-- and tenant code can add lines but never change them, so history stays as sold.
create table invoice_lines (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references orgs (id) on delete cascade,
  invoice_id    uuid not null,
  position      integer not null,
  kind          text not null check (kind in ('plan', 'product', 'fee')),
  plan_id       uuid,
  description   text not null,
  quantity      integer not null check (quantity > 0),
  -- As listed: contains the tax when tax_inclusive.
  unit_amount   integer not null,
  tax_rate_id   uuid,
  tax_name      text,
  tax_rate_ppm  integer,
  tax_inclusive boolean not null default false,
  tax_amount    integer not null default 0,
  -- What this line adds to the invoice, tax included.
  amount        integer not null,
  unique (org_id, id),
  unique (invoice_id, position),
  foreign key (org_id, invoice_id) references invoices (org_id, id) on delete cascade,
  foreign key (org_id, plan_id) references plans (org_id, id),
  foreign key (org_id, tax_rate_id) references tax_rates (org_id, id),
  check ((kind = 'plan') = (plan_id is not null)),
  check (num_nulls(tax_rate_id, tax_name, tax_rate_ppm) in (0, 3)),
  check (tax_rate_id is not null or (tax_amount = 0 and not tax_inclusive)),
  check (amount = quantity * unit_amount + case when tax_inclusive then 0 else tax_amount end)
);

alter table invoices add column tax_amount integer not null default 0;
comment on column invoices.amount is 'The total to pay, tax included. Equals the sum of the lines.';

insert into invoice_lines (org_id, invoice_id, position, kind, plan_id, description, quantity, unit_amount, amount)
  select i.org_id, i.id, 1, case when s.id is null then 'fee' else 'plan' end, s.plan_id, i.description, 1, i.amount, i.amount
  from invoices i left join subscriptions s on s.id = i.subscription_id;

-- Checked when the transaction commits, once the invoice and all its lines are written.
create function check_invoice_total() returns trigger language plpgsql as $$
declare
  checked uuid;
begin
  if tg_table_name = 'invoices' then
    checked := new.id;
  elsif tg_op = 'DELETE' then
    checked := old.invoice_id;
  else
    checked := new.invoice_id;
  end if;
  if exists (
    select 1 from invoices i left join invoice_lines l on l.invoice_id = i.id
    where i.id = checked
    group by i.id
    having i.amount <> coalesce(sum(l.amount), 0) or i.tax_amount <> coalesce(sum(l.tax_amount), 0)
  ) then
    raise exception 'invoice % does not equal the sum of its lines', checked using errcode = 'check_violation';
  end if;
  return null;
end $$;
create constraint trigger invoice_total after insert or update of amount, tax_amount on invoices
  deferrable initially deferred for each row execute function check_invoice_total();
create constraint trigger invoice_line_total after insert or update or delete on invoice_lines
  deferrable initially deferred for each row execute function check_invoice_total();

-- The part of a refund that is tax given back.
alter table refunds add column tax_amount integer not null default 0 check (tax_amount between 0 and amount);

-- The calendar billing periods are counted on, fixed at the sale so that moving a
-- gym to another time zone never shifts anyone's dates. Subscriptions sold before
-- this column were counted in UTC and stay there: recounting them could bill twice.
alter table subscriptions add column billing_timezone text not null default 'UTC';

do $$
declare t text;
begin
  foreach t in array array['tax_rates', 'invoice_lines'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update on tax_rates to openjim_app;
grant select, insert on invoice_lines to openjim_app;
