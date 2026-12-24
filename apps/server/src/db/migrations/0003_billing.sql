-- Refunds. One row per refund of a payment, so a provider's refund webhook can
-- be applied exactly once and the reason given by staff is kept.
-- payments.refunded_amount is the total of this payment's refunds that are
-- pending or succeeded; a refund the provider rejects gives its amount back.

create table refunds (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references orgs (id) on delete cascade,
  payment_id         uuid not null,
  -- Copied from the payment: 'manual' or the provider's name.
  provider           text not null,
  provider_refund_id text,
  status             text not null check (status in ('pending', 'succeeded', 'failed')),
  amount             integer not null check (amount > 0),
  currency           char(3) not null,
  reason             text,
  -- Sent to the provider so a retried request can never refund twice.
  idempotency_key    text not null unique,
  created_at         timestamptz not null default now(),
  foreign key (org_id, payment_id) references payments (org_id, id) on delete cascade
);
create index refunds_payment_idx on refunds (org_id, payment_id);
create unique index refunds_provider_ref_key on refunds (provider, provider_refund_id) where provider_refund_id is not null;

alter table refunds enable row level security;
create policy tenant on refunds to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update on refunds to openjim_app;
