-- A stored payment method belongs to one person. Keying uniqueness on the
-- person (not the whole organization) lets two members of a household each
-- save the same card, and lets development test methods be shared.
alter table payment_methods drop constraint payment_methods_org_id_provider_provider_method_id_key;
alter table payment_methods add constraint payment_methods_person_method_key unique (org_id, person_id, provider, provider_method_id);
