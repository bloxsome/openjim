-- A charge is asked for exactly once, and exactly what was asked is kept.

-- What was sent to the provider. An interrupted charge is replayed from this alone: by then the membership may be
-- gone, or on another card, and a provider refuses a repeated key that comes with different details.
alter table payments
  add column provider_customer_id text,
  add column provider_method_id text,
  add column off_session boolean not null default true;

update payments p
  set provider_customer_id = c.provider_customer_id,
      provider_method_id = m.provider_method_id,
      off_session = not (i.period_start = s.started_at and p.idempotency_key like '%\_a1')
  from invoices i
  join subscriptions s on s.id = i.subscription_id
  join payment_methods m on m.id = s.payment_method_id
  join provider_customers c on c.org_id = m.org_id and c.person_id = m.person_id and c.provider = m.provider
  where i.id = p.invoice_id and p.provider = m.provider and p.status = 'pending' and p.provider_payment_id is null;

-- Made by the client, so that a repeated request does not sell a plan twice. Null on sales made before this.
alter table subscriptions add column request_id uuid;
alter table subscriptions add unique (org_id, request_id);

-- The same for a refund of part of a payment. Null on refunds made before this, or outside OpenJim.
alter table refunds add column request_id uuid;
alter table refunds add unique (org_id, request_id);
