-- Each organization has its own account at the provider, so the provider's
-- payment and refund ids are only meaningful within that organization.
drop index payments_provider_ref_key;
create unique index payments_provider_ref_key on payments (org_id, provider, provider_payment_id) where provider_payment_id is not null;
drop index refunds_provider_ref_key;
create unique index refunds_provider_ref_key on refunds (org_id, provider, provider_refund_id) where provider_refund_id is not null;
