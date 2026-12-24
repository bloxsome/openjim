-- Products and stock kept alike with a till outside OpenJim, such as Square's.

create table commerce_connections (
  org_id               uuid primary key references orgs (id) on delete cascade,
  provider             text not null,
  -- Whose names, prices and counts win.
  owner                text not null check (owner in ('openjim', 'outside')),
  -- The account the links below belong to. The keys of another one must not be used with them.
  account_id           text not null,
  -- A new one with every change of the settings, so that a sync that began before it stops.
  settings_id          uuid not null default gen_random_uuid(),
  -- When to look next. Null: nothing is known to have changed.
  catalogue_due_at     timestamptz default now(),
  stock_due_at         timestamptz default now(),
  -- Held by the sync that is running. One that died leaves it behind, and it runs out.
  syncing_until        timestamptz,
  failed_attempts      integer not null default 0,
  catalogue_checked_at timestamptz,
  last_synced_at       timestamptz,
  -- The newest sale at the outside till that has been seen.
  sales_seen_until     timestamptz,
  connected_by_user_id uuid references users (id) on delete set null,
  created_at           timestamptz not null default now()
);

create table commerce_locations (
  org_id        uuid not null references commerce_connections (org_id) on delete cascade,
  location_id   uuid not null,
  external_id   text not null,
  external_name text not null,
  primary key (org_id, location_id),
  unique (org_id, external_id),
  foreign key (org_id, location_id) references locations (org_id, id) on delete cascade
);

-- What is known about a product on either side: linked, to be created on the side where it is missing, or left out by staff.
create table commerce_links (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references commerce_connections (org_id) on delete cascade,
  state       text not null check (state in ('linked', 'create', 'excluded')),
  product_id  uuid,
  external_id text,
  name        text not null,
  -- How both sides looked when they last agreed. What differs from it has changed since.
  agreed      jsonb,
  created_at  timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, product_id),
  unique (org_id, external_id),
  foreign key (org_id, product_id) references products (org_id, id) on delete cascade,
  check (product_id is not null or external_id is not null),
  check (state <> 'linked' or (product_id is not null and external_id is not null))
);

create table commerce_variants (
  org_id      uuid not null,
  link_id     uuid not null,
  variant_id  uuid not null,
  external_id text not null,
  primary key (org_id, variant_id),
  unique (org_id, external_id),
  foreign key (org_id, link_id) references commerce_links (org_id, id) on delete cascade,
  foreign key (org_id, variant_id) references product_variants (org_id, id) on delete cascade
);
create index commerce_variants_link_idx on commerce_variants (org_id, link_id);

-- The count both sides last agreed on, for each variant at each location. What the ledger has moved since is still to be told to the other side.
create table commerce_stock (
  org_id        uuid not null,
  variant_id    uuid not null,
  location_id   uuid not null,
  agreed        integer not null,
  -- Counts up with every write, so that what was read before one is not applied after it.
  revision      integer not null default 1,
  -- When the count was last known to change, on the other side's clock. An older one is out of date.
  seen_at       timestamptz,
  -- Sales up to then were in the first count.
  sales_after   timestamptz not null,
  -- A change on its way to the other side. It is sent again under the same key until there is an answer.
  sending       integer check (sending <> 0),
  sending_as    text check (sending_as in ('sold', 'returned', 'corrected')),
  sending_key   uuid,
  sending_since timestamptz,
  primary key (org_id, variant_id, location_id),
  foreign key (org_id, variant_id) references commerce_variants (org_id, variant_id) on delete cascade,
  foreign key (org_id, location_id) references commerce_locations (org_id, location_id) on delete cascade,
  check (num_nulls(sending, sending_as, sending_key, sending_since) in (0, 4))
);

-- What the sync did, and what it needs a person for.
create table commerce_log (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references commerce_connections (org_id) on delete cascade,
  scope               text not null check (scope in ('connection', 'catalogue', 'stock')),
  message             text not null,
  -- The product or item a problem is about, by name.
  subject             text,
  product_id          uuid,
  external_id         text,
  -- Set for a problem: the same one is not written down twice while it lasts.
  problem_key         text,
  actions             text[] not null default '{}',
  -- What it could be linked with: [{ "id", "name" }].
  candidates          jsonb not null default '[]',
  created_at          timestamptz not null default now(),
  resolved_at         timestamptz,
  -- Null when it went away by itself.
  resolved_by_user_id uuid references users (id) on delete set null,
  unique (org_id, id),
  foreign key (org_id, product_id) references products (org_id, id) on delete cascade
);
create index commerce_log_idx on commerce_log (org_id, created_at desc);
create unique index commerce_log_problem_key on commerce_log (org_id, problem_key) where problem_key is not null and resolved_at is null;

-- What another system's till did to the stock: which system, and its own id for it.
alter table stock_movements
  add column source text,
  add column external_id text,
  add check (external_id is null or source is not null);
create unique index stock_movements_external_key on stock_movements (org_id, source, external_id) where external_id is not null;

do $$
declare t text;
begin
  foreach t in array array['commerce_connections', 'commerce_locations', 'commerce_links', 'commerce_variants', 'commerce_stock', 'commerce_log'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to openjim_app', t);
  end loop;
end $$;
