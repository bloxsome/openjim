-- Keys an organization enters to connect its own account at a payment provider.
-- Stored encrypted (see lib/secrets.ts). Row-level security is on with no
-- policy and no grant for openjim_app, so request code confined to a tenant
-- cannot read this table at all; only the server's system access can.
create table payment_provider_credentials (
  org_id     uuid not null references orgs (id) on delete cascade,
  provider   text not null,
  sealed     text not null,
  updated_at timestamptz not null default now(),
  primary key (org_id, provider)
);
alter table payment_provider_credentials enable row level security;
