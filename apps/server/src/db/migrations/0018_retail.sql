-- Selling things over the counter: products, a stock ledger, sales, returns and card readers.

create table product_categories (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);
create unique index product_categories_name_key on product_categories (org_id, lower(name));

create table products (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs (id) on delete cascade,
  category_id     uuid,
  name            text not null,
  description     text,
  currency        char(3) not null,
  -- False for what is never counted, such as a coffee or a towel rental: it has no stock movements.
  track_stock     boolean not null default true,
  allow_oversell  boolean not null default false,
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, category_id) references product_categories (org_id, id) on delete set null (category_id)
);
create index products_category_idx on products (org_id, category_id);

-- What is actually sold and counted. A product without sizes or colors has one, with neither.
create table product_variants (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references orgs (id) on delete cascade,
  product_id          uuid not null,
  position            integer not null,
  size                text,
  color               text,
  sku                 text,
  barcode             text,
  price_amount        integer not null check (price_amount >= 0),
  tax_rate_id         uuid,
  -- Warn when a location has this many or fewer. Null: never.
  low_stock_threshold integer check (low_stock_threshold >= 0),
  active              boolean not null default true,
  created_at          timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, product_id) references products (org_id, id) on delete cascade,
  foreign key (org_id, tax_rate_id) references tax_rates (org_id, id)
);
create index product_variants_product_idx on product_variants (org_id, product_id);
create unique index product_variants_sku_key on product_variants (org_id, lower(sku)) where sku is not null and active;
create unique index product_variants_barcode_key on product_variants (org_id, barcode) where barcode is not null and active;
create unique index product_variants_options_key on product_variants (product_id, lower(coalesce(size, '')), lower(coalesce(color, ''))) where active;

-- Invoices for a walk-in who left no name, and ones that wait for the person's next renewal.
alter table invoices alter column person_id drop not null;
alter table invoices add column collect_on_renewal boolean not null default false;
alter table invoices add check (person_id is not null or (subscription_id is null and not collect_on_renewal));
create index invoices_on_account_idx on invoices (org_id, person_id) where status = 'open' and collect_on_renewal;

alter table invoice_lines
  add column variant_id uuid,
  -- Taken off the listed price before tax is worked out.
  add column discount_amount integer not null default 0,
  add column discount_reason text,
  add foreign key (org_id, variant_id) references product_variants (org_id, id),
  add check (variant_id is null or kind = 'product'),
  add check (discount_amount = 0 or (discount_amount between 0 and quantity * unit_amount and discount_reason is not null)),
  drop constraint invoice_lines_check3,
  add constraint invoice_lines_amount_check
    check (amount = quantity * unit_amount - discount_amount + case when tax_inclusive then 0 else tax_amount end);
create index invoice_lines_variant_idx on invoice_lines (org_id, variant_id) where variant_id is not null;

alter table payments
  -- How money that is not a charge of a stored method arrived. Null: a stored method, or not said.
  add column tender text check (tender in ('cash', 'terminal', 'reader')),
  add column provider_reader_id text,
  add check ((tender is not distinct from 'reader') = (provider_reader_id is not null));

create table card_readers (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs (id) on delete cascade,
  location_id        uuid not null,
  provider           text not null,
  provider_reader_id text not null,
  label              text not null,
  created_at         timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, provider, provider_reader_id),
  foreign key (org_id, location_id) references locations (org_id, id) on delete cascade
);

-- The till's side of an invoice: where, by whom, and what has come back.
create table sales (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references orgs (id) on delete cascade,
  location_id     uuid not null,
  invoice_id      uuid not null,
  -- Made by the client, so that a repeated request does not sell twice.
  request_id      uuid not null,
  sold_by_user_id uuid references users (id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  unique (org_id, invoice_id),
  foreign key (org_id, location_id) references locations (org_id, id),
  foreign key (org_id, invoice_id) references invoices (org_id, id) on delete cascade
);
create index sales_location_idx on sales (org_id, location_id, created_at desc);

alter table refunds add constraint refunds_tenant_key unique (org_id, id);
create table sale_returns (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references orgs (id) on delete cascade,
  sale_id             uuid not null,
  request_id          uuid not null,
  -- Null when no money went back. A return whose refund the provider rejects counts for nothing.
  refund_id           uuid,
  reason              text,
  returned_by_user_id uuid references users (id) on delete set null,
  created_at          timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, sale_id) references sales (org_id, id) on delete cascade,
  foreign key (org_id, refund_id) references refunds (org_id, id) on delete cascade
);
create index sale_returns_sale_idx on sale_returns (org_id, sale_id);
create table sale_return_lines (
  org_id          uuid not null references orgs (id) on delete cascade,
  return_id       uuid not null,
  invoice_line_id uuid not null,
  quantity        integer not null check (quantity > 0),
  restocked       boolean not null,
  primary key (return_id, invoice_line_id),
  foreign key (org_id, return_id) references sale_returns (org_id, id) on delete cascade,
  foreign key (org_id, invoice_line_id) references invoice_lines (org_id, id) on delete cascade
);
create index sale_return_lines_line_idx on sale_return_lines (org_id, invoice_line_id);

create table stocktakes (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references orgs (id) on delete cascade,
  location_id         uuid not null,
  status              text not null default 'open' check (status in ('open', 'finished', 'canceled')),
  started_by_user_id  uuid references users (id) on delete set null,
  finished_by_user_id uuid references users (id) on delete set null,
  created_at          timestamptz not null default now(),
  finished_at         timestamptz,
  unique (org_id, id),
  foreign key (org_id, location_id) references locations (org_id, id) on delete cascade,
  check ((status = 'open') = (finished_at is null))
);
create unique index stocktakes_open_key on stocktakes (org_id, location_id) where status = 'open';
create table stocktake_counts (
  org_id             uuid not null references orgs (id) on delete cascade,
  stocktake_id       uuid not null,
  variant_id         uuid not null,
  counted            integer not null check (counted >= 0),
  -- What the ledger said at the moment of counting, so that selling on during a stocktake does no harm.
  expected           integer not null,
  counted_by_user_id uuid references users (id) on delete set null,
  counted_at         timestamptz not null default now(),
  primary key (stocktake_id, variant_id),
  foreign key (org_id, stocktake_id) references stocktakes (org_id, id) on delete cascade,
  foreign key (org_id, variant_id) references product_variants (org_id, id) on delete cascade
);

-- The stock ledger. What is on hand is the sum of these and is kept nowhere else.
-- Tenant code can add to it but never change it.
create table stock_movements (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs (id) on delete cascade,
  variant_id   uuid not null,
  location_id  uuid not null,
  kind         text not null check (kind in ('received', 'sold', 'returned', 'adjusted', 'transferred')),
  -- Added to what is on hand; negative takes away.
  quantity     integer not null check (quantity <> 0),
  reason       text,
  sale_id      uuid,
  stocktake_id uuid,
  -- Made by the client for a change by hand. Both halves of a transfer carry the same one.
  request_id   uuid,
  -- Null when the system did it, for example because a charge failed.
  by_user_id   uuid references users (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (org_id, request_id, variant_id, location_id),
  foreign key (org_id, variant_id) references product_variants (org_id, id),
  foreign key (org_id, location_id) references locations (org_id, id),
  foreign key (org_id, sale_id) references sales (org_id, id) on delete set null (sale_id),
  foreign key (org_id, stocktake_id) references stocktakes (org_id, id),
  check (case kind when 'received' then quantity > 0 when 'returned' then quantity > 0 when 'sold' then quantity < 0 else true end),
  check (kind <> 'adjusted' or reason is not null)
);
create index stock_movements_on_hand_idx on stock_movements (org_id, variant_id, location_id) include (quantity);
create index stock_movements_sale_idx on stock_movements (org_id, sale_id) where sale_id is not null;

do $$
declare t text;
begin
  foreach t in array array['product_categories', 'products', 'product_variants', 'card_readers', 'sales', 'sale_returns',
                           'sale_return_lines', 'stocktakes', 'stocktake_counts', 'stock_movements'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update, delete on product_categories, card_readers, stocktake_counts to openjim_app;
grant select, insert, update on products, product_variants, stocktakes to openjim_app;
grant select, insert on sales, sale_returns, sale_return_lines, stock_movements to openjim_app;

update roles set permissions = permissions || array['retail.sell', 'retail.manage']
  where name = 'Admin' and not is_owner and 'org.update' = any (permissions);
update roles set permissions = permissions || array['retail.sell']
  where name = 'Front desk' and not is_owner and 'people.manage' = any (permissions);
