-- Texts already received, so that one the provider reports twice counts once.
-- org_id is null for the server's shared number.
create table inbound_texts (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid references orgs (id) on delete cascade,
  provider            text not null,
  provider_message_id text not null,
  received_at         timestamptz not null default now(),
  unique nulls not distinct (org_id, provider, provider_message_id)
);

-- Written only while a verified report is taken in, before it is known to be a gym's.
alter table inbound_texts enable row level security;
