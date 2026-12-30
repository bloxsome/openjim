-- Written by generate.ts.
create table "users" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "email" text not null,
  "name" text not null,
  "password_hash" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "email_verified_at" text,
  constraint "users_pkey" primary key (id)
) strict;
create table "sessions" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "user_id" text not null,
  "token_hash" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "expires_at" text not null,
  constraint "sessions_token_hash_key" unique (token_hash),
  constraint "sessions_pkey" primary key (id),
  constraint "sessions_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) strict;
create table "orgs" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "name" text not null,
  "default_currency" text not null default 'USD',
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "slug" text not null,
  "payment_provider" text,
  "brand_color" text,
  constraint "orgs_pkey" primary key (id)
) strict;
create table "locations" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "timezone" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "locations_tenant_key" unique (org_id, id),
  constraint "locations_pkey" primary key (id),
  constraint "locations_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "roles" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "is_owner" integer not null default false,
  "permissions" text not null default '[]',
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "roles_org_id_id_key" unique (org_id, id),
  constraint "roles_org_id_name_key" unique (org_id, name),
  constraint "roles_pkey" primary key (id),
  constraint "roles_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "org_members" (
  "org_id" text not null,
  "user_id" text not null,
  "role_id" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "org_members_pkey" primary key (org_id, user_id),
  constraint "org_members_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "org_members_org_id_role_id_fkey" FOREIGN KEY (org_id, role_id) REFERENCES roles(org_id, id),
  constraint "org_members_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) strict;
create table "outbox_events" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "type" text not null,
  "payload" text not null,
  "occurred_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "dispatched_at" text,
  constraint "outbox_events_pkey" primary key (id),
  constraint "outbox_events_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "people" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "user_id" text,
  "first_name" text not null,
  "last_name" text not null,
  "email" text,
  "phone" text,
  "status" text not null default 'lead',
  "notes" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "invite_code_hash" text,
  "invite_expires_at" text,
  "lead_stage" text not null default 'new',
  "lead_source" text,
  "lead_campaign" text,
  "lead_owner_user_id" text,
  "lead_lost_reason" text,
  "follow_up_on" text,
  "lead_converted_at" text,
  "lead_since" text,
  "deleted_at" text,
  constraint "people_org_id_id_key" unique (org_id, id),
  constraint "people_org_id_user_id_key" unique (org_id, user_id),
  constraint "people_pkey" primary key (id),
  constraint "people_lead_owner_user_id_fkey" FOREIGN KEY (lead_owner_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "people_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "people_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "people_lead_stage_check" CHECK ((lead_stage IN ('new', 'contacted', 'trial_booked', 'lost'))),
  constraint "people_status_check" CHECK ((status IN ('lead', 'active', 'inactive')))
) strict;
create table "plans" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "description" text,
  "kind" text not null,
  "price_amount" integer not null,
  "currency" text not null,
  "interval_unit" text,
  "interval_count" integer,
  "class_credits" integer,
  "expires_after_days" integer,
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "all_classes" integer not null default true,
  "open_gym" integer not null default true,
  "tax_rate_id" text,
  "trial" integer not null default false,
  "appointment_type_ids" text not null default '[]',
  "hold_fee_amount" integer not null default 0,
  "members_may_choose" integer not null default false,
  constraint "plans_org_id_id_key" unique (org_id, id),
  constraint "plans_pkey" primary key (id),
  constraint "plans_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "plans_org_id_tax_rate_id_fkey" FOREIGN KEY (org_id, tax_rate_id) REFERENCES tax_rates(org_id, id),
  constraint "plans_check" CHECK (((kind <> 'recurring') OR ((interval_unit IS NOT NULL) AND (interval_count IS NOT NULL)))),
  constraint "plans_check1" CHECK (((kind = 'recurring') OR (class_credits IS NOT NULL))),
  constraint "plans_class_credits_check" CHECK ((class_credits >= 1)),
  constraint "plans_expires_after_days_check" CHECK ((expires_after_days >= 1)),
  constraint "plans_hold_fee_amount_check" CHECK ((hold_fee_amount >= 0)),
  constraint "plans_interval_count_check" CHECK ((interval_count >= 1)),
  constraint "plans_interval_unit_check" CHECK ((interval_unit IN ('week', 'month', 'year'))),
  constraint "plans_kind_check" CHECK ((kind IN ('recurring', 'pack', 'drop_in'))),
  constraint "plans_price_amount_check" CHECK ((price_amount >= 0))
) strict;
create table "provider_customers" (
  "org_id" text not null,
  "person_id" text not null,
  "provider" text not null,
  "provider_customer_id" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "provider_customers_pkey" primary key (org_id, person_id, provider),
  constraint "provider_customers_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "provider_customers_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE
) strict;
create table "payment_methods" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text not null,
  "provider" text not null,
  "provider_method_id" text not null,
  "kind" text not null,
  "brand" text,
  "last4" text,
  "is_default" integer not null default false,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "payment_methods_org_id_id_key" unique (org_id, id),
  constraint "payment_methods_person_method_key" unique (org_id, person_id, provider, provider_method_id),
  constraint "payment_methods_pkey" primary key (id),
  constraint "payment_methods_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "payment_methods_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE
) strict;
create table "subscriptions" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text not null,
  "plan_id" text not null,
  "status" text not null,
  "price_amount" integer not null,
  "currency" text not null,
  "payment_method_id" text,
  "started_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "current_period_start" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "current_period_end" text,
  "cancel_at_period_end" integer not null default false,
  "credits_remaining" integer,
  "ended_at" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "billing_timezone" text not null default 'UTC',
  "request_id" text,
  "cancel_reason" text,
  "billing_anchor" text,
  "billing_day" integer,
  constraint "subscriptions_org_id_id_key" unique (org_id, id),
  constraint "subscriptions_org_id_request_id_key" unique (org_id, request_id),
  constraint "subscriptions_pkey" primary key (id),
  constraint "subscriptions_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "subscriptions_org_id_payment_method_id_fkey" FOREIGN KEY (org_id, payment_method_id) REFERENCES payment_methods(org_id, id),
  constraint "subscriptions_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "subscriptions_org_id_plan_id_fkey" FOREIGN KEY (org_id, plan_id) REFERENCES plans(org_id, id),
  constraint "subscriptions_billing_day_check" CHECK (((billing_day >= 1) AND (billing_day <= 28))),
  constraint "subscriptions_cancel_reason_check" CHECK ((cancel_reason IN ('moving', 'cost', 'time', 'health', 'other_gym', 'plan_change', 'other'))),
  constraint "subscriptions_credits_remaining_check" CHECK ((credits_remaining >= 0)),
  constraint "subscriptions_price_amount_check" CHECK ((price_amount >= 0)),
  constraint "subscriptions_status_check" CHECK ((status IN ('active', 'past_due', 'canceled', 'expired')))
) strict;
create table "invoices" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text,
  "subscription_id" text,
  "status" text not null,
  "description" text not null,
  "amount" integer not null,
  "currency" text not null,
  "period_start" text,
  "period_end" text,
  "attempt_count" integer not null default 0,
  "next_attempt_at" text,
  "paid_at" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "tax_amount" integer not null default 0,
  "collect_on_renewal" integer not null default false,
  "payer_id" text,
  constraint "invoices_org_id_id_key" unique (org_id, id),
  constraint "invoices_subscription_id_period_start_key" unique (subscription_id, period_start),
  constraint "invoices_pkey" primary key (id),
  constraint "invoices_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "invoices_org_id_payer_id_fkey" FOREIGN KEY (org_id, payer_id) REFERENCES people(org_id, id),
  constraint "invoices_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "invoices_org_id_subscription_id_fkey" FOREIGN KEY (org_id, subscription_id) REFERENCES subscriptions(org_id, id),
  constraint "invoices_amount_check" CHECK ((amount >= 0)),
  constraint "invoices_check" CHECK (((person_id IS NOT NULL) OR ((subscription_id IS NULL) AND (NOT collect_on_renewal)))),
  constraint "invoices_check1" CHECK ((payer_id <> person_id)),
  constraint "invoices_status_check" CHECK ((status IN ('open', 'paid', 'void', 'uncollectible')))
) strict;
create table "payments" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "invoice_id" text not null,
  "provider" text not null,
  "provider_payment_id" text,
  "status" text not null,
  "amount" integer not null,
  "refunded_amount" integer not null default 0,
  "currency" text not null,
  "failure_reason" text,
  "note" text,
  "idempotency_key" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "provider_customer_id" text,
  "provider_method_id" text,
  "off_session" integer not null default true,
  "tender" text,
  "provider_reader_id" text,
  "settled_at" text,
  "method_changed_by" text,
  constraint "payments_idempotency_key_key" unique (idempotency_key),
  constraint "payments_org_id_id_key" unique (org_id, id),
  constraint "payments_pkey" primary key (id),
  constraint "payments_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "payments_org_id_invoice_id_fkey" FOREIGN KEY (org_id, invoice_id) REFERENCES invoices(org_id, id) ON DELETE CASCADE,
  constraint "payments_amount_check" CHECK ((amount >= 0)),
  constraint "payments_check" CHECK (((refunded_amount >= 0) AND (refunded_amount <= amount))),
  constraint "payments_check1" CHECK (((NOT (tender IS DISTINCT FROM 'reader')) = (provider_reader_id IS NOT NULL))),
  constraint "payments_method_changed_by_check" CHECK ((method_changed_by IN ('member', 'staff'))),
  constraint "payments_status_check" CHECK ((status IN ('succeeded', 'pending', 'failed'))),
  constraint "payments_tender_check" CHECK ((tender IN ('cash', 'terminal', 'reader')))
) strict;
create table "class_series" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "location_id" text not null,
  "name" text not null,
  "description" text,
  "coach_user_id" text,
  "weekdays" text not null,
  "start_time" text not null,
  "duration_minutes" integer not null,
  "capacity" integer not null,
  "starts_on" text not null,
  "ends_on" text,
  "active" integer not null default true,
  "generated_through" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "class_type_id" text,
  "program_id" text,
  constraint "class_series_org_id_id_key" unique (org_id, id),
  constraint "class_series_pkey" primary key (id),
  constraint "class_series_coach_user_id_fkey" FOREIGN KEY (coach_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "class_series_location_id_fkey" FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
  constraint "class_series_org_id_class_type_id_fkey" FOREIGN KEY (org_id, class_type_id) REFERENCES class_types(org_id, id),
  constraint "class_series_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "class_series_org_id_program_id_fkey" FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id),
  constraint "class_series_capacity_check" CHECK ((capacity > 0)),
  constraint "class_series_duration_minutes_check" CHECK ((duration_minutes > 0))
) strict;
create table "class_sessions" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "location_id" text not null,
  "series_id" text,
  "name" text not null,
  "coach_user_id" text,
  "starts_at" text not null,
  "ends_at" text not null,
  "capacity" integer not null,
  "status" text not null default 'scheduled',
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "canceled_at" text,
  "class_type_id" text,
  "own_coaches" integer not null default false,
  constraint "class_sessions_org_id_id_key" unique (org_id, id),
  constraint "class_sessions_series_id_starts_at_key" unique (series_id, starts_at),
  constraint "class_sessions_pkey" primary key (id),
  constraint "class_sessions_coach_user_id_fkey" FOREIGN KEY (coach_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "class_sessions_location_id_fkey" FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
  constraint "class_sessions_org_id_class_type_id_fkey" FOREIGN KEY (org_id, class_type_id) REFERENCES class_types(org_id, id),
  constraint "class_sessions_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "class_sessions_org_id_series_id_fkey" FOREIGN KEY (org_id, series_id) REFERENCES class_series(org_id, id),
  constraint "class_sessions_capacity_check" CHECK ((capacity > 0)),
  constraint "class_sessions_status_check" CHECK ((status IN ('scheduled', 'canceled')))
) strict;
create table "reservations" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "session_id" text not null,
  "person_id" text not null,
  "status" text not null,
  "subscription_id" text,
  "credit_held" integer not null default false,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "canceled_at" text,
  "booked_at" text,
  constraint "reservations_org_id_id_key" unique (org_id, id),
  constraint "reservations_pkey" primary key (id),
  constraint "reservations_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "reservations_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "reservations_org_id_session_id_fkey" FOREIGN KEY (org_id, session_id) REFERENCES class_sessions(org_id, id) ON DELETE CASCADE,
  constraint "reservations_org_id_subscription_id_fkey" FOREIGN KEY (org_id, subscription_id) REFERENCES subscriptions(org_id, id),
  constraint "reservations_status_check" CHECK ((status IN ('booked', 'waitlisted', 'canceled')))
) strict;
create table "checkins" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text not null,
  "session_id" text,
  "location_id" text not null,
  "method" text not null,
  "checked_in_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "problems" text not null default '[]',
  "override_reason" text,
  "overridden_by_user_id" text,
  "appointment_id" text,
  constraint "checkins_pkey" primary key (id),
  constraint "checkins_location_id_fkey" FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
  constraint "checkins_org_id_appointment_id_fkey" FOREIGN KEY (org_id, appointment_id) REFERENCES appointments(org_id, id) ON DELETE CASCADE,
  constraint "checkins_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "checkins_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "checkins_org_id_session_id_fkey" FOREIGN KEY (org_id, session_id) REFERENCES class_sessions(org_id, id) ON DELETE CASCADE,
  constraint "checkins_overridden_by_user_id_fkey" FOREIGN KEY (overridden_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "checkins_check" CHECK (((session_id IS NULL) OR (appointment_id IS NULL))),
  constraint "checkins_method_check" CHECK ((method IN ('staff', 'app', 'kiosk')))
) strict;
create table "documents" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "required" integer not null default true,
  "active" integer not null default true,
  "version" integer not null default 1,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "documents_org_id_id_key" unique (org_id, id),
  constraint "documents_pkey" primary key (id),
  constraint "documents_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "document_versions" (
  "org_id" text not null,
  "document_id" text not null,
  "version" integer not null,
  "body" text not null,
  "published_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "document_versions_pkey" primary key (document_id, version),
  constraint "document_versions_org_id_document_id_fkey" FOREIGN KEY (org_id, document_id) REFERENCES documents(org_id, id) ON DELETE CASCADE,
  constraint "document_versions_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "signatures" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "document_id" text not null,
  "version" integer not null,
  "person_id" text not null,
  "signed_name" text not null,
  "signed_by_user_id" text,
  "ip" text,
  "user_agent" text,
  "signed_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "guardian_id" text,
  "by_guardian" integer not null default false,
  constraint "signatures_document_id_version_person_id_by_guardian_key" unique (document_id, version, person_id, by_guardian),
  constraint "signatures_pkey" primary key (id),
  constraint "signatures_document_id_version_fkey" FOREIGN KEY (document_id, version) REFERENCES document_versions(document_id, version),
  constraint "signatures_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "signatures_org_id_guardian_id_fkey" FOREIGN KEY (org_id, guardian_id) REFERENCES people(org_id, id),
  constraint "signatures_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "signatures_signed_by_user_id_fkey" FOREIGN KEY (signed_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) strict;
create table "refunds" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "payment_id" text not null,
  "provider" text not null,
  "provider_refund_id" text,
  "status" text not null,
  "amount" integer not null,
  "currency" text not null,
  "reason" text,
  "idempotency_key" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "tax_amount" integer not null default 0,
  "request_id" text,
  "plan_switch_id" text,
  constraint "refunds_idempotency_key_key" unique (idempotency_key),
  constraint "refunds_org_id_request_id_key" unique (org_id, request_id),
  constraint "refunds_tenant_key" unique (org_id, id),
  constraint "refunds_pkey" primary key (id),
  constraint "refunds_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "refunds_org_id_payment_id_fkey" FOREIGN KEY (org_id, payment_id) REFERENCES payments(org_id, id) ON DELETE CASCADE,
  constraint "refunds_org_id_plan_switch_id_fkey" FOREIGN KEY (org_id, plan_switch_id) REFERENCES plan_switches(org_id, id),
  constraint "refunds_amount_check" CHECK ((amount > 0)),
  constraint "refunds_check" CHECK (((tax_amount >= 0) AND (tax_amount <= amount))),
  constraint "refunds_status_check" CHECK ((status IN ('pending', 'succeeded', 'failed')))
) strict;
create table "payment_provider_credentials" (
  "org_id" text not null,
  "provider" text not null,
  "sealed" text not null,
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "payment_provider_credentials_pkey" primary key (org_id, provider),
  constraint "payment_provider_credentials_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "org_messaging_settings" (
  "org_id" text not null,
  "email_provider" text,
  "sms_provider" text,
  "email_from" text,
  "sender_name" text,
  "reply_to" text,
  "postal_address" text,
  "quiet_start" text not null default '21:00',
  "quiet_end" text not null default '08:00',
  "country_code" text not null default '1',
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "member_messages" integer not null default false,
  "email_reply_domain" text,
  constraint "org_messaging_settings_pkey" primary key (org_id),
  constraint "org_messaging_settings_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "message_templates" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "key" text,
  "name" text not null,
  "channel" text not null,
  "category" text not null,
  "subject" text,
  "body" text not null,
  "enabled" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "message_templates_org_id_id_key" unique (org_id, id),
  constraint "message_templates_org_id_key_key" unique (org_id, key),
  constraint "message_templates_pkey" primary key (id),
  constraint "message_templates_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "message_templates_category_check" CHECK ((category IN ('transactional', 'marketing'))),
  constraint "message_templates_channel_check" CHECK ((channel IN ('email', 'sms', 'push'))),
  constraint "message_templates_check" CHECK (((channel = 'sms') = (subject IS NULL)))
) strict;
create table "messages" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text,
  "person_id" text,
  "user_id" text,
  "channel" text not null,
  "category" text not null,
  "template_key" text,
  "template_id" text,
  "recipient" text not null,
  "recipient_name" text,
  "subject" text,
  "body_text" text not null,
  "body_html" text,
  "sensitive" integer not null default false,
  "urgent" integer not null default false,
  "status" text not null default 'queued',
  "detail" text,
  "idempotency_key" text not null,
  "attempts" integer not null default 0,
  "send_after" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "claimed_at" text,
  "provider" text,
  "sender_org_id" text,
  "provider_message_id" text,
  "sent_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "sent_at" text,
  "finished_at" text,
  "broadcast_id" text,
  "automation_id" text,
  "automation_run_id" text,
  "request_hash" text,
  "about_person_id" text,
  "push_kind" text,
  "push_link" text,
  "relevant_until" text,
  "spared_by" text,
  constraint "messages_tenant_key" unique (org_id, id),
  constraint "messages_pkey" primary key (id),
  constraint "messages_org_id_about_person_id_fkey" FOREIGN KEY (org_id, about_person_id) REFERENCES people(org_id, id),
  constraint "messages_org_id_automation_id_fkey" FOREIGN KEY (org_id, automation_id) REFERENCES automations(org_id, id),
  constraint "messages_org_id_automation_run_id_fkey" FOREIGN KEY (org_id, automation_run_id) REFERENCES automation_runs(org_id, id),
  constraint "messages_org_id_broadcast_id_fkey" FOREIGN KEY (org_id, broadcast_id) REFERENCES broadcasts(org_id, id),
  constraint "messages_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "messages_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "messages_sender_org_id_fkey" FOREIGN KEY (sender_org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "messages_sent_by_user_id_fkey" FOREIGN KEY (sent_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "messages_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  constraint "messages_category_check" CHECK ((category IN ('transactional', 'marketing'))),
  constraint "messages_channel_check" CHECK ((channel IN ('email', 'sms', 'push'))),
  constraint "messages_push_check" CHECK ((((channel = 'push') = (push_link IS NOT NULL)) AND ((channel = 'push') = (push_kind IS NOT NULL)) AND ((channel <> 'push') OR (user_id IS NOT NULL)))),
  constraint "messages_status_check" CHECK ((status IN ('queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped', 'canceled')))
) strict;
create table "message_suppressions" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text,
  "channel" text not null,
  "address" text not null,
  "reason" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "message_suppressions_pkey" primary key (id),
  constraint "message_suppressions_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "message_suppressions_channel_check" CHECK ((channel IN ('email', 'sms'))),
  constraint "message_suppressions_reason_check" CHECK ((reason IN ('bounce', 'complaint', 'stop', 'manual')))
) strict;
create table "message_consents" (
  "id" integer primary key autoincrement,
  "org_id" text not null,
  "person_id" text not null,
  "channel" text not null,
  "category" text not null,
  "granted" integer not null,
  "source" text not null,
  "by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "message_id" text,
  constraint "message_consents_by_user_id_fkey" FOREIGN KEY (by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "message_consents_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "message_consents_org_id_message_id_fkey" FOREIGN KEY (org_id, message_id) REFERENCES messages(org_id, id),
  constraint "message_consents_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "message_consents_category_check" CHECK ((category IN ('transactional', 'marketing'))),
  constraint "message_consents_channel_check" CHECK ((channel IN ('email', 'sms'))),
  constraint "message_consents_source_check" CHECK ((source IN ('signup', 'member', 'staff', 'unsubscribe_link', 'complaint', 'enquiry')))
) strict;
create table "user_tokens" (
  "user_id" text not null,
  "purpose" text not null,
  "token_hash" text not null,
  "via_org_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "expires_at" text not null,
  "used_at" text,
  constraint "user_tokens_token_hash_key" unique (token_hash),
  constraint "user_tokens_pkey" primary key (user_id, purpose),
  constraint "user_tokens_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  constraint "user_tokens_via_org_id_fkey" FOREIGN KEY (via_org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "user_tokens_purpose_check" CHECK ((purpose IN ('reset', 'verify')))
) strict;
create table "staff_invites" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "email" text not null,
  "name" text not null,
  "role_id" text not null,
  "token_hash" text not null,
  "invited_by" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "expires_at" text not null,
  "accepted_at" text,
  constraint "staff_invites_token_hash_key" unique (token_hash),
  constraint "staff_invites_pkey" primary key (id),
  constraint "staff_invites_invited_by_fkey" FOREIGN KEY (invited_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "staff_invites_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "staff_invites_org_id_role_id_fkey" FOREIGN KEY (org_id, role_id) REFERENCES roles(org_id, id) ON DELETE CASCADE,
  constraint "staff_invites_email_check" CHECK ((email = lower(email)))
) strict;
create table "broadcasts" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "request_id" text not null,
  "name" text not null,
  "channel" text not null,
  "subject" text,
  "body" text not null,
  "filter" text not null,
  "status" text not null default 'preparing',
  "cursor_person_id" text,
  "created_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "request_hash" text,
  constraint "broadcasts_org_id_id_key" unique (org_id, id),
  constraint "broadcasts_org_id_request_id_key" unique (org_id, request_id),
  constraint "broadcasts_pkey" primary key (id),
  constraint "broadcasts_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "broadcasts_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "broadcasts_channel_check" CHECK ((channel IN ('email', 'sms'))),
  constraint "broadcasts_status_check" CHECK ((status IN ('preparing', 'sending', 'canceled')))
) strict;
create table "automations" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "status" text not null default 'paused',
  "trigger" text not null,
  "conditions" text not null,
  "steps" text not null,
  "activated_at" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "automations_org_id_id_key" unique (org_id, id),
  constraint "automations_pkey" primary key (id),
  constraint "automations_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "automations_status_check" CHECK ((status IN ('active', 'paused')))
) strict;
create table "automation_runs" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "automation_id" text not null,
  "person_id" text not null,
  "trigger_type" text not null,
  "subscription_id" text,
  "occurrence_key" text not null,
  "status" text not null default 'active',
  "detail" text,
  "steps_done" integer not null default 0,
  "next_step_at" text,
  "started_at" text not null,
  "ended_at" text,
  constraint "automation_runs_automation_id_person_id_occurrence_key_key" unique (automation_id, person_id, occurrence_key),
  constraint "automation_runs_org_id_id_key" unique (org_id, id),
  constraint "automation_runs_pkey" primary key (id),
  constraint "automation_runs_org_id_automation_id_fkey" FOREIGN KEY (org_id, automation_id) REFERENCES automations(org_id, id) ON DELETE CASCADE,
  constraint "automation_runs_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "automation_runs_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "automation_runs_org_id_subscription_id_fkey" FOREIGN KEY (org_id, subscription_id) REFERENCES subscriptions(org_id, id) ON DELETE CASCADE,
  constraint "automation_runs_check" CHECK (((status = 'active') = (next_step_at IS NOT NULL))),
  constraint "automation_runs_status_check" CHECK ((status IN ('active', 'finished', 'stopped')))
) strict;
create table "class_types" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "class_types_org_id_id_key" unique (org_id, id),
  constraint "class_types_pkey" primary key (id),
  constraint "class_types_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "plan_class_types" (
  "org_id" text not null,
  "plan_id" text not null,
  "class_type_id" text not null,
  constraint "plan_class_types_pkey" primary key (plan_id, class_type_id),
  constraint "plan_class_types_org_id_class_type_id_fkey" FOREIGN KEY (org_id, class_type_id) REFERENCES class_types(org_id, id),
  constraint "plan_class_types_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "plan_class_types_org_id_plan_id_fkey" FOREIGN KEY (org_id, plan_id) REFERENCES plans(org_id, id) ON DELETE CASCADE
) strict;
create table "tax_rates" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "rate_ppm" integer not null,
  "inclusive" integer not null,
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "tax_rates_org_id_id_key" unique (org_id, id),
  constraint "tax_rates_pkey" primary key (id),
  constraint "tax_rates_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "tax_rates_rate_ppm_check" CHECK (((rate_ppm >= 0) AND (rate_ppm <= 1000000)))
) strict;
create table "invoice_lines" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "invoice_id" text not null,
  "position" integer not null,
  "kind" text not null,
  "plan_id" text,
  "description" text not null,
  "quantity" integer not null,
  "unit_amount" integer not null,
  "tax_rate_id" text,
  "tax_name" text,
  "tax_rate_ppm" integer,
  "tax_inclusive" integer not null default false,
  "tax_amount" integer not null default 0,
  "amount" integer not null,
  "variant_id" text,
  "discount_amount" integer not null default 0,
  "discount_reason" text,
  "cost_amount" integer,
  "whole_amount" integer,
  constraint "invoice_lines_invoice_id_position_key" unique (invoice_id, "position"),
  constraint "invoice_lines_org_id_id_key" unique (org_id, id),
  constraint "invoice_lines_pkey" primary key (id),
  constraint "invoice_lines_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "invoice_lines_org_id_invoice_id_fkey" FOREIGN KEY (org_id, invoice_id) REFERENCES invoices(org_id, id) ON DELETE CASCADE,
  constraint "invoice_lines_org_id_plan_id_fkey" FOREIGN KEY (org_id, plan_id) REFERENCES plans(org_id, id),
  constraint "invoice_lines_org_id_tax_rate_id_fkey" FOREIGN KEY (org_id, tax_rate_id) REFERENCES tax_rates(org_id, id),
  constraint "invoice_lines_org_id_variant_id_fkey" FOREIGN KEY (org_id, variant_id) REFERENCES product_variants(org_id, id),
  constraint "invoice_lines_amount_check" CHECK ((amount = (((quantity * unit_amount) - discount_amount) +
CASE
    WHEN tax_inclusive THEN 0
    ELSE tax_amount
END))),
  constraint "invoice_lines_check" CHECK (((kind = 'plan') = (plan_id IS NOT NULL))),
  constraint "invoice_lines_check1" CHECK ((((tax_rate_id is null) + (tax_name is null) + (tax_rate_ppm is null)) IN (0, 3))),
  constraint "invoice_lines_check2" CHECK (((tax_rate_id IS NOT NULL) OR ((tax_amount = 0) AND (NOT tax_inclusive)))),
  constraint "invoice_lines_check3" CHECK (((variant_id IS NULL) OR (kind = 'product'))),
  constraint "invoice_lines_check4" CHECK (((discount_amount = 0) OR (((discount_amount >= 0) AND (discount_amount <= (quantity * unit_amount))) AND (discount_reason IS NOT NULL)))),
  constraint "invoice_lines_check5" CHECK (((cost_amount IS NULL) OR (kind = 'product'))),
  constraint "invoice_lines_cost_amount_check" CHECK ((cost_amount >= 0)),
  constraint "invoice_lines_kind_check" CHECK ((kind IN ('plan', 'product', 'appointment', 'fee'))),
  constraint "invoice_lines_quantity_check" CHECK ((quantity > 0)),
  constraint "invoice_lines_whole_amount_check" CHECK ((whole_amount >= 0))
) strict;
create table "checkin_settings" (
  "org_id" text not null,
  "opens_minutes_before" integer not null,
  "waiver_policy" text not null,
  "membership_policy" text not null,
  "past_due_policy" text not null,
  "app_checkin" text not null,
  "kiosk_lookup" integer not null,
  "kiosk_open_gym" integer not null,
  "repeat_minutes" integer not null,
  constraint "checkin_settings_pkey" primary key (org_id),
  constraint "checkin_settings_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "checkin_settings_app_checkin_check" CHECK ((app_checkin IN ('off', 'anywhere', 'gym_code', 'kiosk_code'))),
  constraint "checkin_settings_membership_policy_check" CHECK ((membership_policy IN ('block', 'warn', 'allow'))),
  constraint "checkin_settings_opens_minutes_before_check" CHECK (((opens_minutes_before >= 5) AND (opens_minutes_before <= 240))),
  constraint "checkin_settings_past_due_policy_check" CHECK ((past_due_policy IN ('block', 'warn', 'allow'))),
  constraint "checkin_settings_repeat_minutes_check" CHECK (((repeat_minutes >= 1) AND (repeat_minutes <= 1440))),
  constraint "checkin_settings_waiver_policy_check" CHECK ((waiver_policy IN ('block', 'warn', 'allow')))
) strict;
create table "location_checkin_secrets" (
  "location_id" text not null,
  "org_id" text not null,
  "secret" text not null,
  constraint "location_checkin_secrets_pkey" primary key (location_id),
  constraint "location_checkin_secrets_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "location_checkin_secrets_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id) ON DELETE CASCADE
) strict;
create table "checkin_credentials" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text not null,
  "kind" text not null,
  "label" text,
  "secret" text,
  "session_id" text,
  "expires_at" text,
  "last_step" integer,
  "value_hash" text,
  "created_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "last_used_at" text,
  "revoked_at" text,
  constraint "checkin_credentials_org_id_id_key" unique (org_id, id),
  constraint "checkin_credentials_org_id_session_id_person_id_key" unique (org_id, session_id, person_id),
  constraint "checkin_credentials_pkey" primary key (id),
  constraint "checkin_credentials_created_by_user_id_fkey" FOREIGN KEY (created_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "checkin_credentials_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "checkin_credentials_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "checkin_credentials_session_id_fkey" FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  constraint "checkin_credentials_check" CHECK (((kind = 'qr') = ((secret IS NOT NULL) AND (session_id IS NOT NULL) AND (expires_at IS NOT NULL)))),
  constraint "checkin_credentials_check1" CHECK (((kind = 'qr') = (value_hash IS NULL))),
  constraint "checkin_credentials_kind_check" CHECK ((kind IN ('qr', 'card_code', 'nfc')))
) strict;
create table "kiosks" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "location_id" text not null,
  "name" text not null,
  "token_hash" text,
  "pairing_code_hash" text,
  "pairing_expires_at" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "last_seen_at" text,
  "revoked_at" text,
  constraint "kiosks_org_id_id_key" unique (org_id, id),
  constraint "kiosks_pairing_code_hash_key" unique (pairing_code_hash),
  constraint "kiosks_token_hash_key" unique (token_hash),
  constraint "kiosks_pkey" primary key (id),
  constraint "kiosks_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "kiosks_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id) ON DELETE CASCADE
) strict;
create table "kiosk_visits" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "kiosk_id" text not null,
  "person_id" text not null,
  "request_id" text not null,
  "expires_at" text not null,
  "request_hash" text,
  constraint "kiosk_visits_kiosk_id_request_id_key" unique (kiosk_id, request_id),
  constraint "kiosk_visits_pkey" primary key (id),
  constraint "kiosk_visits_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "kiosk_visits_org_id_kiosk_id_fkey" FOREIGN KEY (org_id, kiosk_id) REFERENCES kiosks(org_id, id) ON DELETE CASCADE,
  constraint "kiosk_visits_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE
) strict;
create table "org_training_settings" (
  "org_id" text not null,
  "load_unit" text not null,
  "show_on_leaderboards" integer not null default true,
  "levels_first" integer not null default true,
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "org_training_settings_pkey" primary key (org_id),
  constraint "org_training_settings_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "org_training_settings_load_unit_check" CHECK ((load_unit IN ('lb', 'kg')))
) strict;
create table "movements" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "category" text not null,
  "measure" text not null,
  "description" text,
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "movements_org_id_id_key" unique (org_id, id),
  constraint "movements_pkey" primary key (id),
  constraint "movements_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "movements_category_check" CHECK ((category IN ('barbell', 'dumbbell_kettlebell', 'gymnastics', 'cardio', 'accessory'))),
  constraint "movements_measure_check" CHECK ((measure IN ('load', 'reps', 'distance', 'time', 'calories')))
) strict;
create table "scaling_levels" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "position" integer not null,
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "scaling_levels_org_id_id_key" unique (org_id, id),
  constraint "scaling_levels_pkey" primary key (id),
  constraint "scaling_levels_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "programs" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "description" text,
  "location_id" text,
  "publish_days_before" integer not null default 1,
  "publish_time" text not null default '20:00',
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "programs_org_id_id_key" unique (org_id, id),
  constraint "programs_pkey" primary key (id),
  constraint "programs_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "programs_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id),
  constraint "programs_publish_days_before_check" CHECK (((publish_days_before >= 0) AND (publish_days_before <= 14)))
) strict;
create table "benchmarks" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "scoring" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "benchmarks_org_id_id_key" unique (org_id, id),
  constraint "benchmarks_org_id_id_scoring_key" unique (org_id, id, scoring),
  constraint "benchmarks_pkey" primary key (id),
  constraint "benchmarks_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "benchmarks_scoring_check" CHECK ((scoring IN ('time', 'rounds_reps', 'load', 'reps', 'distance', 'calories', 'pass_fail')))
) strict;
create table "workouts" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "program_id" text not null,
  "date" text not null,
  "title" text not null,
  "description" text,
  "coach_notes" text,
  "status" text not null default 'draft',
  "publish_at" text,
  "announced_at" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "workouts_org_id_id_key" unique (org_id, id),
  constraint "workouts_org_id_program_id_date_key" unique (org_id, program_id, date),
  constraint "workouts_pkey" primary key (id),
  constraint "workouts_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "workouts_org_id_program_id_fkey" FOREIGN KEY (org_id, program_id) REFERENCES programs(org_id, id),
  constraint "workouts_check" CHECK (((status = 'published') = (publish_at IS NOT NULL))),
  constraint "workouts_status_check" CHECK ((status IN ('draft', 'published')))
) strict;
create table "workout_parts" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "workout_id" text not null,
  "position" integer not null,
  "kind" text not null,
  "title" text not null,
  "description" text,
  "scoring" text not null,
  "time_cap_s" integer,
  "reps_per_round" integer,
  "movement_id" text,
  "benchmark_id" text,
  "prescription" text not null default '[]',
  constraint "workout_parts_org_id_id_key" unique (org_id, id),
  constraint "workout_parts_org_id_id_scoring_key" unique (org_id, id, scoring),
  constraint "workout_parts_pkey" primary key (id),
  constraint "workout_parts_org_id_benchmark_id_scoring_fkey" FOREIGN KEY (org_id, benchmark_id, scoring) REFERENCES benchmarks(org_id, id, scoring),
  constraint "workout_parts_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "workout_parts_org_id_movement_id_fkey" FOREIGN KEY (org_id, movement_id) REFERENCES movements(org_id, id),
  constraint "workout_parts_org_id_workout_id_fkey" FOREIGN KEY (org_id, workout_id) REFERENCES workouts(org_id, id) ON DELETE CASCADE,
  constraint "workout_parts_check" CHECK (((time_cap_s IS NULL) OR (scoring = 'time'))),
  constraint "workout_parts_check1" CHECK (((reps_per_round IS NULL) OR (scoring = 'rounds_reps'))),
  constraint "workout_parts_kind_check" CHECK ((kind IN ('warm_up', 'strength', 'skill', 'conditioning', 'cool_down', 'other'))),
  constraint "workout_parts_reps_per_round_check" CHECK ((reps_per_round > 0)),
  constraint "workout_parts_scoring_check" CHECK ((scoring IN ('time', 'rounds_reps', 'load', 'reps', 'distance', 'calories', 'pass_fail', 'none'))),
  constraint "workout_parts_time_cap_s_check" CHECK ((time_cap_s > 0))
) strict;
create table "workout_part_levels" (
  "org_id" text not null,
  "part_id" text not null,
  "level_id" text not null,
  "description" text,
  constraint "workout_part_levels_org_id_part_id_level_id_key" unique (org_id, part_id, level_id),
  constraint "workout_part_levels_pkey" primary key (part_id, level_id),
  constraint "workout_part_levels_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "workout_part_levels_org_id_level_id_fkey" FOREIGN KEY (org_id, level_id) REFERENCES scaling_levels(org_id, id),
  constraint "workout_part_levels_org_id_part_id_fkey" FOREIGN KEY (org_id, part_id) REFERENCES workout_parts(org_id, id) ON DELETE CASCADE
) strict;
create table "results" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "part_id" text not null,
  "person_id" text not null,
  "request_id" text not null,
  "scoring" text not null,
  "level_id" text,
  "session_id" text,
  "time_ms" integer,
  "reps_left" integer,
  "rounds" integer,
  "reps" integer,
  "distance_mm" integer,
  "distance_unit" text,
  "calories" integer,
  "passed" integer,
  "note" text,
  "private" integer not null default false,
  "logged_by" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "results_org_id_id_key" unique (org_id, id),
  constraint "results_org_id_part_id_person_id_key" unique (org_id, part_id, person_id),
  constraint "results_org_id_request_id_key" unique (org_id, request_id),
  constraint "results_pkey" primary key (id),
  constraint "results_logged_by_fkey" FOREIGN KEY (logged_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "results_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "results_org_id_part_id_level_id_fkey" FOREIGN KEY (org_id, part_id, level_id) REFERENCES workout_part_levels(org_id, part_id, level_id),
  constraint "results_org_id_part_id_scoring_fkey" FOREIGN KEY (org_id, part_id, scoring) REFERENCES workout_parts(org_id, id, scoring),
  constraint "results_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "results_org_id_session_id_fkey" FOREIGN KEY (org_id, session_id) REFERENCES class_sessions(org_id, id),
  constraint "results_calories_check" CHECK ((calories >= 0)),
  constraint "results_check" CHECK (((scoring = 'time') OR (time_ms IS NULL))),
  constraint "results_check1" CHECK (((reps_left IS NULL) OR ((scoring = 'time') AND (time_ms IS NULL)))),
  constraint "results_check2" CHECK (((scoring = 'rounds_reps') = (rounds IS NOT NULL))),
  constraint "results_check3" CHECK (((scoring IN ('rounds_reps', 'reps')) = (reps IS NOT NULL))),
  constraint "results_check4" CHECK (((scoring = 'distance') = (distance_mm IS NOT NULL))),
  constraint "results_check5" CHECK (((distance_mm IS NULL) = (distance_unit IS NULL))),
  constraint "results_check6" CHECK (((scoring = 'calories') = (calories IS NOT NULL))),
  constraint "results_check7" CHECK (((scoring = 'pass_fail') = (passed IS NOT NULL))),
  constraint "results_distance_mm_check" CHECK ((distance_mm > 0)),
  constraint "results_distance_unit_check" CHECK ((distance_unit IN ('m', 'km', 'mi', 'ft', 'in', 'cm'))),
  constraint "results_reps_check" CHECK ((reps >= 0)),
  constraint "results_reps_left_check" CHECK ((reps_left > 0)),
  constraint "results_rounds_check" CHECK ((rounds >= 0)),
  constraint "results_scoring_check" CHECK ((scoring <> 'none')),
  constraint "results_time_ms_check" CHECK ((time_ms > 0))
) strict;
create table "result_sets" (
  "org_id" text not null,
  "result_id" text not null,
  "position" integer not null,
  "reps" integer not null,
  "grams" integer not null,
  "unit" text not null,
  constraint "result_sets_pkey" primary key (result_id, "position"),
  constraint "result_sets_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "result_sets_org_id_result_id_fkey" FOREIGN KEY (org_id, result_id) REFERENCES results(org_id, id) ON DELETE CASCADE,
  constraint "result_sets_grams_check" CHECK ((grams > 0)),
  constraint "result_sets_reps_check" CHECK ((reps > 0)),
  constraint "result_sets_unit_check" CHECK ((unit IN ('lb', 'kg')))
) strict;
create table "manual_lifts" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text not null,
  "request_id" text not null,
  "movement_id" text not null,
  "reps" integer not null,
  "grams" integer not null,
  "unit" text not null,
  "performed_on" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "manual_lifts_org_id_id_key" unique (org_id, id),
  constraint "manual_lifts_org_id_request_id_key" unique (org_id, request_id),
  constraint "manual_lifts_pkey" primary key (id),
  constraint "manual_lifts_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "manual_lifts_org_id_movement_id_fkey" FOREIGN KEY (org_id, movement_id) REFERENCES movements(org_id, id),
  constraint "manual_lifts_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "manual_lifts_grams_check" CHECK ((grams > 0)),
  constraint "manual_lifts_reps_check" CHECK ((reps > 0)),
  constraint "manual_lifts_unit_check" CHECK ((unit IN ('lb', 'kg')))
) strict;
create table "training_preferences" (
  "org_id" text not null,
  "person_id" text not null,
  "load_unit" text,
  "show_on_leaderboards" integer,
  constraint "training_preferences_pkey" primary key (org_id, person_id),
  constraint "training_preferences_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "training_preferences_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "training_preferences_load_unit_check" CHECK ((load_unit IN ('lb', 'kg')))
) strict;
create table "divisions" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "position" integer not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "divisions_org_id_id_key" unique (org_id, id),
  constraint "divisions_pkey" primary key (id),
  constraint "divisions_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "person_divisions" (
  "org_id" text not null,
  "person_id" text not null,
  "division_id" text not null,
  constraint "person_divisions_pkey" primary key (org_id, person_id, division_id),
  constraint "person_divisions_org_id_division_id_fkey" FOREIGN KEY (org_id, division_id) REFERENCES divisions(org_id, id) ON DELETE CASCADE,
  constraint "person_divisions_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "person_divisions_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE
) strict;
create table "coach_profiles" (
  "org_id" text not null,
  "user_id" text not null,
  "name" text not null,
  "photo_url" text,
  "bio" text,
  "active" integer not null default true,
  "all_class_types" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "coach_profiles_pkey" primary key (org_id, user_id),
  constraint "coach_profiles_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_profiles_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) strict;
create table "coach_class_types" (
  "org_id" text not null,
  "user_id" text not null,
  "class_type_id" text not null,
  constraint "coach_class_types_pkey" primary key (org_id, user_id, class_type_id),
  constraint "coach_class_types_org_id_class_type_id_fkey" FOREIGN KEY (org_id, class_type_id) REFERENCES class_types(org_id, id),
  constraint "coach_class_types_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_class_types_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE
) strict;
create table "coach_qualifications" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "user_id" text not null,
  "name" text not null,
  "class_type_id" text,
  "expires_on" text,
  constraint "coach_qualifications_pkey" primary key (id),
  constraint "coach_qualifications_org_id_class_type_id_fkey" FOREIGN KEY (org_id, class_type_id) REFERENCES class_types(org_id, id),
  constraint "coach_qualifications_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_qualifications_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE
) strict;
create table "coach_notes" (
  "org_id" text not null,
  "user_id" text not null,
  "notes" text not null,
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "coach_notes_pkey" primary key (org_id, user_id),
  constraint "coach_notes_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_notes_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE
) strict;
create table "coach_weekly_hours" (
  "org_id" text not null,
  "user_id" text not null,
  "location_id" text not null,
  "weekday" integer not null,
  "start_time" text not null,
  "end_time" text not null,
  constraint "coach_weekly_hours_pkey" primary key (org_id, user_id, location_id, weekday, start_time),
  constraint "coach_weekly_hours_location_id_fkey" FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
  constraint "coach_weekly_hours_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_weekly_hours_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE,
  constraint "coach_weekly_hours_check" CHECK ((end_time > start_time)),
  constraint "coach_weekly_hours_weekday_check" CHECK (((weekday >= 0) AND (weekday <= 6)))
) strict;
create table "coach_date_hours" (
  "org_id" text not null,
  "user_id" text not null,
  "location_id" text not null,
  "date" text not null,
  "ranges" text not null,
  constraint "coach_date_hours_pkey" primary key (org_id, user_id, location_id, date),
  constraint "coach_date_hours_location_id_fkey" FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
  constraint "coach_date_hours_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_date_hours_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE
) strict;
create table "coach_time_off" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "user_id" text not null,
  "starts_on" text not null,
  "ends_on" text not null,
  "start_time" text,
  "end_time" text,
  "reason" text,
  "status" text not null default 'requested',
  "decision_note" text,
  "decided_by" text,
  "decided_at" text,
  "request_id" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "coach_time_off_org_id_id_key" unique (org_id, id),
  constraint "coach_time_off_org_id_request_id_key" unique (org_id, request_id),
  constraint "coach_time_off_pkey" primary key (id),
  constraint "coach_time_off_decided_by_fkey" FOREIGN KEY (decided_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "coach_time_off_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_time_off_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE,
  constraint "coach_time_off_check" CHECK (((ends_on > starts_on) OR ((ends_on = starts_on) AND (COALESCE(end_time, '24:00') > COALESCE(start_time, '00:00'))))),
  constraint "coach_time_off_status_check" CHECK ((status IN ('requested', 'approved', 'declined', 'canceled')))
) strict;
create table "class_series_assistants" (
  "org_id" text not null,
  "series_id" text not null,
  "user_id" text not null,
  constraint "class_series_assistants_pkey" primary key (series_id, user_id),
  constraint "class_series_assistants_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "class_series_assistants_org_id_series_id_fkey" FOREIGN KEY (org_id, series_id) REFERENCES class_series(org_id, id) ON DELETE CASCADE,
  constraint "class_series_assistants_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE
) strict;
create table "class_session_assistants" (
  "org_id" text not null,
  "session_id" text not null,
  "user_id" text not null,
  constraint "class_session_assistants_pkey" primary key (session_id, user_id),
  constraint "class_session_assistants_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "class_session_assistants_org_id_session_id_fkey" FOREIGN KEY (org_id, session_id) REFERENCES class_sessions(org_id, id) ON DELETE CASCADE,
  constraint "class_session_assistants_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE
) strict;
create table "cover_requests" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "session_id" text not null,
  "user_id" text not null,
  "role" text not null,
  "requested_by" text,
  "note" text,
  "status" text not null default 'open',
  "respond_by" text not null,
  "escalated_at" text,
  "accepted_by" text,
  "closed_at" text,
  "request_id" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "request_hash" text,
  constraint "cover_requests_org_id_id_key" unique (org_id, id),
  constraint "cover_requests_org_id_request_id_key" unique (org_id, request_id),
  constraint "cover_requests_pkey" primary key (id),
  constraint "cover_requests_accepted_by_fkey" FOREIGN KEY (accepted_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "cover_requests_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "cover_requests_org_id_session_id_fkey" FOREIGN KEY (org_id, session_id) REFERENCES class_sessions(org_id, id) ON DELETE CASCADE,
  constraint "cover_requests_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE,
  constraint "cover_requests_requested_by_fkey" FOREIGN KEY (requested_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "cover_requests_role_check" CHECK ((role IN ('lead', 'assistant'))),
  constraint "cover_requests_status_check" CHECK ((status IN ('open', 'filled', 'canceled', 'expired')))
) strict;
create table "cover_invitations" (
  "org_id" text not null,
  "cover_id" text not null,
  "user_id" text not null,
  "answer" text,
  "answered_at" text,
  constraint "cover_invitations_pkey" primary key (cover_id, user_id),
  constraint "cover_invitations_org_id_cover_id_fkey" FOREIGN KEY (org_id, cover_id) REFERENCES cover_requests(org_id, id) ON DELETE CASCADE,
  constraint "cover_invitations_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "cover_invitations_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE,
  constraint "cover_invitations_answer_check" CHECK ((answer IN ('accepted', 'declined')))
) strict;
create table "coach_calendar_feeds" (
  "org_id" text not null,
  "user_id" text not null,
  "token_hash" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "coach_calendar_feeds_token_hash_key" unique (token_hash),
  constraint "coach_calendar_feeds_pkey" primary key (org_id, user_id),
  constraint "coach_calendar_feeds_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_calendar_feeds_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES org_members(org_id, user_id) ON DELETE CASCADE
) strict;
create table "coach_pay_rates" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "user_id" text not null,
  "role" text not null,
  "basis" text not null,
  "amount" integer not null,
  "effective_from" text not null,
  "created_by" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "coach_pay_rates_org_id_user_id_role_effective_from_key" unique (org_id, user_id, role, effective_from),
  constraint "coach_pay_rates_pkey" primary key (id),
  constraint "coach_pay_rates_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "coach_pay_rates_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "coach_pay_rates_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES coach_profiles(org_id, user_id) ON DELETE CASCADE,
  constraint "coach_pay_rates_amount_check" CHECK ((amount >= 0)),
  constraint "coach_pay_rates_basis_check" CHECK ((basis IN ('class', 'hour', 'head'))),
  constraint "coach_pay_rates_role_check" CHECK ((role IN ('lead', 'assistant', 'appointment')))
) strict;
create table "pay_periods" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "starts_on" text not null,
  "ends_on" text not null,
  "currency" text not null,
  "closed_at" text,
  "closed_by" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "pay_periods_org_id_id_key" unique (org_id, id),
  constraint "pay_periods_pkey" primary key (id),
  constraint "pay_periods_closed_by_fkey" FOREIGN KEY (closed_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "pay_periods_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "pay_periods_check" CHECK ((ends_on >= starts_on))
) strict;
create table "pay_lines" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "period_id" text not null,
  "user_id" text not null,
  "coach_name" text not null,
  "session_id" text not null,
  "class_name" text not null,
  "location" text not null,
  "timezone" text not null,
  "starts_at" text not null,
  "role" text not null,
  "minutes" integer not null,
  "attended" integer not null,
  "basis" text,
  "rate" integer,
  "amount" integer,
  constraint "pay_lines_period_id_session_id_user_id_key" unique (period_id, session_id, user_id),
  constraint "pay_lines_pkey" primary key (id),
  constraint "pay_lines_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "pay_lines_org_id_period_id_fkey" FOREIGN KEY (org_id, period_id) REFERENCES pay_periods(org_id, id) ON DELETE CASCADE,
  constraint "pay_lines_basis_check" CHECK ((basis IN ('class', 'hour', 'head'))),
  constraint "pay_lines_role_check" CHECK ((role IN ('lead', 'assistant', 'appointment')))
) strict;
create table "pay_corrections" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "period_id" text not null,
  "user_id" text not null,
  "coach_name" text not null,
  "minutes" integer not null default 0,
  "amount" integer not null default 0,
  "reason" text not null,
  "created_by" text,
  "request_id" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "pay_corrections_org_id_request_id_key" unique (org_id, request_id),
  constraint "pay_corrections_pkey" primary key (id),
  constraint "pay_corrections_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "pay_corrections_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "pay_corrections_org_id_period_id_fkey" FOREIGN KEY (org_id, period_id) REFERENCES pay_periods(org_id, id) ON DELETE CASCADE,
  constraint "pay_corrections_check" CHECK (((minutes <> 0) OR (amount <> 0)))
) strict;
create table "product_categories" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "product_categories_org_id_id_key" unique (org_id, id),
  constraint "product_categories_pkey" primary key (id),
  constraint "product_categories_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "products" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "category_id" text,
  "name" text not null,
  "description" text,
  "currency" text not null,
  "track_stock" integer not null default true,
  "allow_oversell" integer not null default false,
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "products_org_id_id_key" unique (org_id, id),
  constraint "products_pkey" primary key (id),
  constraint "products_org_id_category_id_fkey" FOREIGN KEY (org_id, category_id) REFERENCES product_categories(org_id, id),
  constraint "products_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "product_variants" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "product_id" text not null,
  "position" integer not null,
  "size" text,
  "color" text,
  "sku" text,
  "barcode" text,
  "price_amount" integer not null,
  "tax_rate_id" text,
  "low_stock_threshold" integer,
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "cost_amount" integer,
  constraint "product_variants_org_id_id_key" unique (org_id, id),
  constraint "product_variants_pkey" primary key (id),
  constraint "product_variants_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "product_variants_org_id_product_id_fkey" FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id) ON DELETE CASCADE,
  constraint "product_variants_org_id_tax_rate_id_fkey" FOREIGN KEY (org_id, tax_rate_id) REFERENCES tax_rates(org_id, id),
  constraint "product_variants_cost_amount_check" CHECK ((cost_amount >= 0)),
  constraint "product_variants_low_stock_threshold_check" CHECK ((low_stock_threshold >= 0)),
  constraint "product_variants_price_amount_check" CHECK ((price_amount >= 0))
) strict;
create table "card_readers" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "location_id" text not null,
  "provider" text not null,
  "provider_reader_id" text not null,
  "label" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "card_readers_org_id_id_key" unique (org_id, id),
  constraint "card_readers_org_id_provider_provider_reader_id_key" unique (org_id, provider, provider_reader_id),
  constraint "card_readers_pkey" primary key (id),
  constraint "card_readers_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "card_readers_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id) ON DELETE CASCADE
) strict;
create table "sales" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "location_id" text not null,
  "invoice_id" text not null,
  "request_id" text not null,
  "sold_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "request_hash" text,
  constraint "sales_org_id_id_key" unique (org_id, id),
  constraint "sales_org_id_invoice_id_key" unique (org_id, invoice_id),
  constraint "sales_org_id_request_id_key" unique (org_id, request_id),
  constraint "sales_pkey" primary key (id),
  constraint "sales_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "sales_org_id_invoice_id_fkey" FOREIGN KEY (org_id, invoice_id) REFERENCES invoices(org_id, id) ON DELETE CASCADE,
  constraint "sales_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id),
  constraint "sales_sold_by_user_id_fkey" FOREIGN KEY (sold_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) strict;
create table "sale_returns" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "sale_id" text not null,
  "request_id" text not null,
  "refund_id" text,
  "reason" text,
  "returned_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "sale_returns_org_id_id_key" unique (org_id, id),
  constraint "sale_returns_org_id_request_id_key" unique (org_id, request_id),
  constraint "sale_returns_pkey" primary key (id),
  constraint "sale_returns_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "sale_returns_org_id_refund_id_fkey" FOREIGN KEY (org_id, refund_id) REFERENCES refunds(org_id, id) ON DELETE CASCADE,
  constraint "sale_returns_org_id_sale_id_fkey" FOREIGN KEY (org_id, sale_id) REFERENCES sales(org_id, id) ON DELETE CASCADE,
  constraint "sale_returns_returned_by_user_id_fkey" FOREIGN KEY (returned_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) strict;
create table "sale_return_lines" (
  "org_id" text not null,
  "return_id" text not null,
  "invoice_line_id" text not null,
  "quantity" integer not null,
  "restocked" integer not null,
  constraint "sale_return_lines_pkey" primary key (return_id, invoice_line_id),
  constraint "sale_return_lines_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "sale_return_lines_org_id_invoice_line_id_fkey" FOREIGN KEY (org_id, invoice_line_id) REFERENCES invoice_lines(org_id, id) ON DELETE CASCADE,
  constraint "sale_return_lines_org_id_return_id_fkey" FOREIGN KEY (org_id, return_id) REFERENCES sale_returns(org_id, id) ON DELETE CASCADE,
  constraint "sale_return_lines_quantity_check" CHECK ((quantity > 0))
) strict;
create table "stocktakes" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "location_id" text not null,
  "status" text not null default 'open',
  "started_by_user_id" text,
  "finished_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "finished_at" text,
  constraint "stocktakes_org_id_id_key" unique (org_id, id),
  constraint "stocktakes_pkey" primary key (id),
  constraint "stocktakes_finished_by_user_id_fkey" FOREIGN KEY (finished_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "stocktakes_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "stocktakes_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id) ON DELETE CASCADE,
  constraint "stocktakes_started_by_user_id_fkey" FOREIGN KEY (started_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "stocktakes_check" CHECK (((status = 'open') = (finished_at IS NULL))),
  constraint "stocktakes_status_check" CHECK ((status IN ('open', 'finished', 'canceled')))
) strict;
create table "stocktake_counts" (
  "org_id" text not null,
  "stocktake_id" text not null,
  "variant_id" text not null,
  "counted" integer not null,
  "expected" integer not null,
  "counted_by_user_id" text,
  "counted_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "stocktake_counts_pkey" primary key (stocktake_id, variant_id),
  constraint "stocktake_counts_counted_by_user_id_fkey" FOREIGN KEY (counted_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "stocktake_counts_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "stocktake_counts_org_id_stocktake_id_fkey" FOREIGN KEY (org_id, stocktake_id) REFERENCES stocktakes(org_id, id) ON DELETE CASCADE,
  constraint "stocktake_counts_org_id_variant_id_fkey" FOREIGN KEY (org_id, variant_id) REFERENCES product_variants(org_id, id) ON DELETE CASCADE,
  constraint "stocktake_counts_counted_check" CHECK ((counted >= 0))
) strict;
create table "stock_movements" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "variant_id" text not null,
  "location_id" text not null,
  "kind" text not null,
  "quantity" integer not null,
  "reason" text,
  "sale_id" text,
  "stocktake_id" text,
  "request_id" text,
  "by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "source" text,
  "external_id" text,
  constraint "stock_movements_org_id_request_id_variant_id_location_id_key" unique (org_id, request_id, variant_id, location_id),
  constraint "stock_movements_pkey" primary key (id),
  constraint "stock_movements_by_user_id_fkey" FOREIGN KEY (by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "stock_movements_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "stock_movements_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id),
  constraint "stock_movements_org_id_sale_id_fkey" FOREIGN KEY (org_id, sale_id) REFERENCES sales(org_id, id),
  constraint "stock_movements_org_id_stocktake_id_fkey" FOREIGN KEY (org_id, stocktake_id) REFERENCES stocktakes(org_id, id),
  constraint "stock_movements_org_id_variant_id_fkey" FOREIGN KEY (org_id, variant_id) REFERENCES product_variants(org_id, id),
  constraint "stock_movements_check" CHECK (
CASE kind
    WHEN 'received' THEN (quantity > 0)
    WHEN 'returned' THEN (quantity > 0)
    WHEN 'sold' THEN (quantity < 0)
    ELSE true
END),
  constraint "stock_movements_check1" CHECK (((kind <> 'adjusted') OR (reason IS NOT NULL))),
  constraint "stock_movements_check2" CHECK (((external_id IS NULL) OR (source IS NOT NULL))),
  constraint "stock_movements_kind_check" CHECK ((kind IN ('received', 'sold', 'returned', 'adjusted', 'transferred'))),
  constraint "stock_movements_quantity_check" CHECK ((quantity <> 0))
) strict;
create table "person_activities" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text not null,
  "kind" text not null,
  "body" text,
  "data" text,
  "by_user_id" text,
  "request_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "request_hash" text,
  constraint "person_activities_org_id_id_key" unique (org_id, id),
  constraint "person_activities_org_id_kind_request_id_key" unique (org_id, kind, request_id),
  constraint "person_activities_pkey" primary key (id),
  constraint "person_activities_by_user_id_fkey" FOREIGN KEY (by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "person_activities_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "person_activities_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "person_activities_kind_check" CHECK ((kind IN ('note', 'call', 'enquiry', 'stage', 'converted')))
) strict;
create table "lead_settings" (
  "org_id" text not null,
  "form_enabled" integer not null,
  "phone_field" text not null,
  "message_field" text not null,
  "embed_origins" text not null,
  "notify_user_ids" text not null,
  "form_secret" text not null,
  constraint "lead_settings_pkey" primary key (org_id),
  constraint "lead_settings_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "lead_settings_message_field_check" CHECK ((message_field IN ('off', 'optional', 'required'))),
  constraint "lead_settings_phone_field_check" CHECK ((phone_field IN ('off', 'optional', 'required')))
) strict;
create table "trials" (
  "org_id" text not null,
  "person_id" text not null,
  "email_key" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "trials_org_id_email_key_key" unique (org_id, email_key),
  constraint "trials_pkey" primary key (org_id, person_id),
  constraint "trials_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "trials_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE
) strict;
create table "trial_links" (
  "token_hash" text not null,
  "org_id" text not null,
  "person_id" text not null,
  "email" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "expires_at" text not null,
  constraint "trial_links_pkey" primary key (token_hash),
  constraint "trial_links_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "trial_links_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE
) strict;
create table "report_summaries" (
  "org_id" text not null,
  "user_id" text not null,
  "frequency" text not null,
  "covered_to" text not null,
  constraint "report_summaries_pkey" primary key (org_id, user_id),
  constraint "report_summaries_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "report_summaries_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES org_members(org_id, user_id) ON DELETE CASCADE,
  constraint "report_summaries_frequency_check" CHECK ((frequency IN ('weekly', 'monthly')))
) strict;
create table "appointment_types" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "name" text not null,
  "description" text,
  "duration_minutes" integer not null,
  "capacity" integer not null,
  "buffer_before_minutes" integer not null,
  "buffer_after_minutes" integer not null,
  "start_every_minutes" integer not null,
  "price_amount" integer,
  "currency" text not null,
  "tax_rate_id" text,
  "coach_user_ids" text,
  "location_ids" text,
  "public" integer not null,
  "min_notice_minutes" integer not null,
  "booking_horizon_days" integer not null,
  "cancel_cutoff_minutes" integer not null,
  "late_cancel_forfeits" integer not null,
  "late_cancel_fee_amount" integer not null,
  "no_show_forfeits" integer not null,
  "no_show_fee_amount" integer not null,
  "active" integer not null default true,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "appointment_types_org_id_id_key" unique (org_id, id),
  constraint "appointment_types_pkey" primary key (id),
  constraint "appointment_types_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "appointment_types_org_id_tax_rate_id_fkey" FOREIGN KEY (org_id, tax_rate_id) REFERENCES tax_rates(org_id, id),
  constraint "appointment_types_booking_horizon_days_check" CHECK (((booking_horizon_days >= 1) AND (booking_horizon_days <= 180))),
  constraint "appointment_types_buffer_after_minutes_check" CHECK (((buffer_after_minutes >= 0) AND (buffer_after_minutes <= 120))),
  constraint "appointment_types_buffer_before_minutes_check" CHECK (((buffer_before_minutes >= 0) AND (buffer_before_minutes <= 120))),
  constraint "appointment_types_cancel_cutoff_minutes_check" CHECK (((cancel_cutoff_minutes >= 0) AND (cancel_cutoff_minutes <= 20160))),
  constraint "appointment_types_capacity_check" CHECK (((capacity >= 1) AND (capacity <= 20))),
  constraint "appointment_types_coach_user_ids_check" CHECK ((json_array_length(coach_user_ids) > 0)),
  constraint "appointment_types_duration_minutes_check" CHECK (((duration_minutes >= 5) AND (duration_minutes <= 480))),
  constraint "appointment_types_late_cancel_fee_amount_check" CHECK ((late_cancel_fee_amount >= 0)),
  constraint "appointment_types_location_ids_check" CHECK ((json_array_length(location_ids) > 0)),
  constraint "appointment_types_min_notice_minutes_check" CHECK (((min_notice_minutes >= 0) AND (min_notice_minutes <= 20160))),
  constraint "appointment_types_no_show_fee_amount_check" CHECK ((no_show_fee_amount >= 0)),
  constraint "appointment_types_price_amount_check" CHECK ((price_amount >= 0)),
  constraint "appointment_types_start_every_minutes_check" CHECK ((start_every_minutes IN (15, 30, 60)))
) strict;
create table "appointments" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "type_id" text not null,
  "location_id" text not null,
  "coach_user_id" text not null,
  "starts_at" text not null,
  "ends_at" text not null,
  "blocked_from" text not null,
  "blocked_to" text not null,
  "capacity" integer not null,
  "status" text not null default 'scheduled',
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "appointments_org_id_id_key" unique (org_id, id),
  constraint "appointments_pkey" primary key (id),
  constraint "appointments_org_id_coach_user_id_fkey" FOREIGN KEY (org_id, coach_user_id) REFERENCES coach_profiles(org_id, user_id),
  constraint "appointments_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "appointments_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id),
  constraint "appointments_org_id_type_id_fkey" FOREIGN KEY (org_id, type_id) REFERENCES appointment_types(org_id, id),
  constraint "appointments_capacity_check" CHECK ((capacity >= 1)),
  constraint "appointments_check" CHECK (((blocked_from <= starts_at) AND (starts_at < ends_at) AND (ends_at <= blocked_to))),
  constraint "appointments_status_check" CHECK ((status IN ('scheduled', 'canceled')))
) strict;
create table "appointment_bookings" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "appointment_id" text not null,
  "person_id" text not null,
  "status" text not null default 'booked',
  "late" integer not null default false,
  "subscription_id" text,
  "credit_held" integer not null default false,
  "invoice_id" text,
  "fee_invoice_id" text,
  "payment_method_id" text,
  "awaiting_payment" integer not null default false,
  "refund_due" integer not null default false,
  "guest_token" text,
  "request_id" text not null,
  "booked_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "canceled_at" text,
  "series_id" text,
  "pay_with" text,
  "request_hash" text,
  constraint "appointment_bookings_org_id_id_key" unique (org_id, id),
  constraint "appointment_bookings_org_id_request_id_key" unique (org_id, request_id),
  constraint "appointment_bookings_pkey" primary key (id),
  constraint "appointment_bookings_booked_by_user_id_fkey" FOREIGN KEY (booked_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "appointment_bookings_org_id_appointment_id_fkey" FOREIGN KEY (org_id, appointment_id) REFERENCES appointments(org_id, id) ON DELETE CASCADE,
  constraint "appointment_bookings_org_id_fee_invoice_id_fkey" FOREIGN KEY (org_id, fee_invoice_id) REFERENCES invoices(org_id, id),
  constraint "appointment_bookings_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "appointment_bookings_org_id_invoice_id_fkey" FOREIGN KEY (org_id, invoice_id) REFERENCES invoices(org_id, id),
  constraint "appointment_bookings_org_id_payment_method_id_fkey" FOREIGN KEY (org_id, payment_method_id) REFERENCES payment_methods(org_id, id),
  constraint "appointment_bookings_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "appointment_bookings_org_id_series_id_fkey" FOREIGN KEY (org_id, series_id) REFERENCES appointment_series(org_id, id),
  constraint "appointment_bookings_org_id_subscription_id_fkey" FOREIGN KEY (org_id, subscription_id) REFERENCES subscriptions(org_id, id),
  constraint "appointment_bookings_check" CHECK (((NOT credit_held) OR (subscription_id IS NOT NULL))),
  constraint "appointment_bookings_check1" CHECK (((subscription_id IS NULL) OR (invoice_id IS NULL))),
  constraint "appointment_bookings_check2" CHECK (((NOT awaiting_payment) OR (status = 'booked'))),
  constraint "appointment_bookings_check3" CHECK (((status = 'canceled') = (canceled_at IS NOT NULL))),
  constraint "appointment_bookings_check4" CHECK (((pay_with IS NULL) OR ((series_id IS NOT NULL) AND (subscription_id IS NULL) AND (invoice_id IS NULL)))),
  constraint "appointment_bookings_pay_with_check" CHECK ((pay_with IN ('plan', 'method', 'later'))),
  constraint "appointment_bookings_status_check" CHECK ((status IN ('booked', 'completed', 'canceled', 'no_show')))
) strict;
create table "client_notes" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text not null,
  "author_user_id" text not null,
  "body" text not null,
  "request_id" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "request_hash" text,
  constraint "client_notes_org_id_request_id_key" unique (org_id, request_id),
  constraint "client_notes_pkey" primary key (id),
  constraint "client_notes_author_user_id_fkey" FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE CASCADE,
  constraint "client_notes_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "client_notes_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE
) strict;
create table "inbound_texts" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text,
  "provider" text not null,
  "provider_message_id" text not null,
  "received_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "inbound_texts_pkey" primary key (id),
  constraint "inbound_texts_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE
) strict;
create table "billing_settings" (
  "org_id" text not null,
  "billing_day" integer,
  "member_holds" text not null,
  "member_hold_max_days" integer not null,
  "member_holds_per_year" integer not null,
  "member_plan_changes" text not null default 'off',
  constraint "billing_settings_pkey" primary key (org_id),
  constraint "billing_settings_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "billing_settings_billing_day_check" CHECK (((billing_day >= 1) AND (billing_day <= 28))),
  constraint "billing_settings_member_hold_max_days_check" CHECK (((member_hold_max_days >= 1) AND (member_hold_max_days <= 365))),
  constraint "billing_settings_member_holds_check" CHECK ((member_holds IN ('off', 'request', 'start'))),
  constraint "billing_settings_member_holds_per_year_check" CHECK (((member_holds_per_year >= 1) AND (member_holds_per_year <= 12))),
  constraint "billing_settings_member_plan_changes_check" CHECK ((member_plan_changes IN ('off', 'renewal', 'now')))
) strict;
create table "membership_holds" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "subscription_id" text not null,
  "status" text not null,
  "starts_at" text not null,
  "ends_at" text,
  "timezone" text not null,
  "reason" text not null,
  "note" text,
  "by_member" integer not null,
  "fee_amount" integer not null,
  "next_fee_at" text,
  "bookings" text,
  "bookings_canceled_at" text,
  "time_returned" integer not null default false,
  "request_id" text not null,
  "created_by" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "membership_holds_org_id_id_key" unique (org_id, id),
  constraint "membership_holds_org_id_request_id_key" unique (org_id, request_id),
  constraint "membership_holds_pkey" primary key (id),
  constraint "membership_holds_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "membership_holds_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "membership_holds_org_id_subscription_id_fkey" FOREIGN KEY (org_id, subscription_id) REFERENCES subscriptions(org_id, id) ON DELETE CASCADE,
  constraint "membership_holds_bookings_check" CHECK ((bookings IN ('cancel', 'keep'))),
  constraint "membership_holds_check" CHECK ((ends_at >= starts_at)),
  constraint "membership_holds_fee_amount_check" CHECK ((fee_amount >= 0)),
  constraint "membership_holds_reason_check" CHECK ((reason IN ('injury', 'travel', 'family', 'work', 'money', 'other'))),
  constraint "membership_holds_status_check" CHECK ((status IN ('requested', 'declined', 'scheduled', 'active', 'ended', 'canceled')))
) strict;
create table "plan_switches" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "subscription_id" text not null,
  "status" text not null,
  "from_plan_id" text not null,
  "to_plan_id" text not null,
  "price_amount" integer not null,
  "invoice_id" text,
  "credits" integer,
  "billing_anchor" text,
  "billing_day" integer,
  "pay_back_amount" integer not null default 0,
  "applied_at" text,
  "request_id" text not null,
  "created_by" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "by_member" integer not null default false,
  constraint "plan_switches_org_id_id_key" unique (org_id, id),
  constraint "plan_switches_org_id_request_id_key" unique (org_id, request_id),
  constraint "plan_switches_pkey" primary key (id),
  constraint "plan_switches_created_by_fkey" FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL,
  constraint "plan_switches_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "plan_switches_org_id_from_plan_id_fkey" FOREIGN KEY (org_id, from_plan_id) REFERENCES plans(org_id, id),
  constraint "plan_switches_org_id_invoice_id_fkey" FOREIGN KEY (org_id, invoice_id) REFERENCES invoices(org_id, id) ON DELETE CASCADE,
  constraint "plan_switches_org_id_subscription_id_fkey" FOREIGN KEY (org_id, subscription_id) REFERENCES subscriptions(org_id, id) ON DELETE CASCADE,
  constraint "plan_switches_org_id_to_plan_id_fkey" FOREIGN KEY (org_id, to_plan_id) REFERENCES plans(org_id, id),
  constraint "plan_switches_check" CHECK (((status = 'applied') = (applied_at IS NOT NULL))),
  constraint "plan_switches_credits_check" CHECK (((credits >= 0) OR by_member)),
  constraint "plan_switches_pay_back_amount_check" CHECK ((pay_back_amount >= 0)),
  constraint "plan_switches_price_amount_check" CHECK ((price_amount >= 0)),
  constraint "plan_switches_status_check" CHECK ((status IN ('scheduled', 'charging', 'applied', 'failed', 'canceled')))
) strict;
create table "families" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "payer_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "families_org_id_id_key" unique (org_id, id),
  constraint "families_pkey" primary key (id),
  constraint "families_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "families_org_id_id_payer_id_fkey" FOREIGN KEY (org_id, id, payer_id) REFERENCES family_members(org_id, family_id, person_id)
) strict;
create table "family_members" (
  "org_id" text not null,
  "family_id" text not null,
  "person_id" text not null,
  "role" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "family_members_org_id_family_id_person_id_key" unique (org_id, family_id, person_id),
  constraint "family_members_pkey" primary key (org_id, person_id),
  constraint "family_members_org_id_family_id_fkey" FOREIGN KEY (org_id, family_id) REFERENCES families(org_id, id) ON DELETE CASCADE,
  constraint "family_members_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "family_members_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "family_members_role_check" CHECK ((role IN ('guardian', 'adult', 'child')))
) strict;
create table "commerce_connections" (
  "org_id" text not null,
  "provider" text not null,
  "owner" text not null,
  "account_id" text not null,
  "settings_id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "catalogue_due_at" text default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "stock_due_at" text default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "syncing_until" text,
  "failed_attempts" integer not null default 0,
  "catalogue_checked_at" text,
  "last_synced_at" text,
  "sales_seen_until" text,
  "connected_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "commerce_connections_pkey" primary key (org_id),
  constraint "commerce_connections_connected_by_user_id_fkey" FOREIGN KEY (connected_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "commerce_connections_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "commerce_connections_owner_check" CHECK ((owner IN ('openjim', 'outside')))
) strict;
create table "commerce_locations" (
  "org_id" text not null,
  "location_id" text not null,
  "external_id" text not null,
  "external_name" text not null,
  constraint "commerce_locations_org_id_external_id_key" unique (org_id, external_id),
  constraint "commerce_locations_pkey" primary key (org_id, location_id),
  constraint "commerce_locations_org_id_fkey" FOREIGN KEY (org_id) REFERENCES commerce_connections(org_id) ON DELETE CASCADE,
  constraint "commerce_locations_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES locations(org_id, id) ON DELETE CASCADE
) strict;
create table "commerce_links" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "state" text not null,
  "product_id" text,
  "external_id" text,
  "name" text not null,
  "agreed" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "commerce_links_org_id_external_id_key" unique (org_id, external_id),
  constraint "commerce_links_org_id_id_key" unique (org_id, id),
  constraint "commerce_links_org_id_product_id_key" unique (org_id, product_id),
  constraint "commerce_links_pkey" primary key (id),
  constraint "commerce_links_org_id_fkey" FOREIGN KEY (org_id) REFERENCES commerce_connections(org_id) ON DELETE CASCADE,
  constraint "commerce_links_org_id_product_id_fkey" FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id) ON DELETE CASCADE,
  constraint "commerce_links_check" CHECK (((product_id IS NOT NULL) OR (external_id IS NOT NULL))),
  constraint "commerce_links_check1" CHECK (((state <> 'linked') OR ((product_id IS NOT NULL) AND (external_id IS NOT NULL)))),
  constraint "commerce_links_state_check" CHECK ((state IN ('linked', 'create', 'excluded')))
) strict;
create table "commerce_variants" (
  "org_id" text not null,
  "link_id" text not null,
  "variant_id" text not null,
  "external_id" text not null,
  constraint "commerce_variants_org_id_external_id_key" unique (org_id, external_id),
  constraint "commerce_variants_pkey" primary key (org_id, variant_id),
  constraint "commerce_variants_org_id_link_id_fkey" FOREIGN KEY (org_id, link_id) REFERENCES commerce_links(org_id, id) ON DELETE CASCADE,
  constraint "commerce_variants_org_id_variant_id_fkey" FOREIGN KEY (org_id, variant_id) REFERENCES product_variants(org_id, id) ON DELETE CASCADE
) strict;
create table "commerce_stock" (
  "org_id" text not null,
  "variant_id" text not null,
  "location_id" text not null,
  "agreed" integer not null,
  "revision" integer not null default 1,
  "seen_at" text,
  "sales_after" text not null,
  "sending" integer,
  "sending_as" text,
  "sending_key" text,
  "sending_since" text,
  constraint "commerce_stock_pkey" primary key (org_id, variant_id, location_id),
  constraint "commerce_stock_org_id_location_id_fkey" FOREIGN KEY (org_id, location_id) REFERENCES commerce_locations(org_id, location_id) ON DELETE CASCADE,
  constraint "commerce_stock_org_id_variant_id_fkey" FOREIGN KEY (org_id, variant_id) REFERENCES commerce_variants(org_id, variant_id) ON DELETE CASCADE,
  constraint "commerce_stock_check" CHECK ((((sending is null) + (sending_as is null) + (sending_key is null) + (sending_since is null)) IN (0, 4))),
  constraint "commerce_stock_sending_as_check" CHECK ((sending_as IN ('sold', 'returned', 'corrected'))),
  constraint "commerce_stock_sending_check" CHECK ((sending <> 0))
) strict;
create table "commerce_log" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "scope" text not null,
  "message" text not null,
  "subject" text,
  "product_id" text,
  "external_id" text,
  "problem_key" text,
  "actions" text not null default '[]',
  "candidates" text not null default '[]',
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "resolved_at" text,
  "resolved_by_user_id" text,
  constraint "commerce_log_org_id_id_key" unique (org_id, id),
  constraint "commerce_log_pkey" primary key (id),
  constraint "commerce_log_org_id_fkey" FOREIGN KEY (org_id) REFERENCES commerce_connections(org_id) ON DELETE CASCADE,
  constraint "commerce_log_org_id_product_id_fkey" FOREIGN KEY (org_id, product_id) REFERENCES products(org_id, id) ON DELETE CASCADE,
  constraint "commerce_log_resolved_by_user_id_fkey" FOREIGN KEY (resolved_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "commerce_log_scope_check" CHECK ((scope IN ('connection', 'catalogue', 'stock')))
) strict;
create table "appointment_series" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text not null,
  "every_weeks" integer not null,
  "price_amount" integer,
  "request_id" text not null,
  "booked_by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "request_hash" text,
  constraint "appointment_series_org_id_id_key" unique (org_id, id),
  constraint "appointment_series_org_id_request_id_key" unique (org_id, request_id),
  constraint "appointment_series_pkey" primary key (id),
  constraint "appointment_series_booked_by_user_id_fkey" FOREIGN KEY (booked_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "appointment_series_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "appointment_series_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "appointment_series_every_weeks_check" CHECK (((every_weeks >= 1) AND (every_weeks <= 4))),
  constraint "appointment_series_price_amount_check" CHECK ((price_amount >= 0))
) strict;
create table "conversations" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "person_id" text,
  "phone" text,
  "status" text not null default 'done',
  "assigned_user_id" text,
  "last_message_at" text,
  "unread_since" text,
  "member_unread_since" text,
  "dropped" integer not null default 0,
  "reply_token" text not null default (replace(((lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))))), '-', '')),
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "conversations_org_id_id_key" unique (org_id, id),
  constraint "conversations_org_id_person_id_key" unique (org_id, person_id),
  constraint "conversations_org_id_phone_key" unique (org_id, phone),
  constraint "conversations_reply_token_key" unique (reply_token),
  constraint "conversations_pkey" primary key (id),
  constraint "conversations_org_id_assigned_user_id_fkey" FOREIGN KEY (org_id, assigned_user_id) REFERENCES org_members(org_id, user_id),
  constraint "conversations_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "conversations_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE,
  constraint "conversations_check" CHECK (((person_id IS NULL) <> (phone IS NULL))),
  constraint "conversations_status_check" CHECK ((status IN ('open', 'done')))
) strict;
create table "conversation_messages" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "org_id" text not null,
  "conversation_id" text not null,
  "from_gym" integer not null,
  "channel" text not null,
  "subject" text,
  "body" text not null,
  "address" text,
  "message_id" text,
  "author_user_id" text,
  "author_person_id" text,
  "for_guardians" integer not null default false,
  "attachments" integer not null default 0,
  "note" text,
  "request_id" text,
  "request_hash" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "conversation_messages_conversation_id_request_id_key" unique (conversation_id, request_id),
  constraint "conversation_messages_message_id_key" unique (message_id),
  constraint "conversation_messages_pkey" primary key (id),
  constraint "conversation_messages_author_user_id_fkey" FOREIGN KEY (author_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "conversation_messages_message_id_fkey" FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
  constraint "conversation_messages_org_id_author_person_id_fkey" FOREIGN KEY (org_id, author_person_id) REFERENCES people(org_id, id),
  constraint "conversation_messages_org_id_conversation_id_fkey" FOREIGN KEY (org_id, conversation_id) REFERENCES conversations(org_id, id) ON DELETE CASCADE,
  constraint "conversation_messages_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "conversation_messages_channel_check" CHECK ((channel IN ('email', 'sms', 'app')))
) strict;
create table "conversation_numbers" (
  "org_id" text not null,
  "phone" text not null,
  "person_id" text not null,
  "by_user_id" text,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "conversation_numbers_pkey" primary key (org_id, phone),
  constraint "conversation_numbers_by_user_id_fkey" FOREIGN KEY (by_user_id) REFERENCES users(id) ON DELETE SET NULL,
  constraint "conversation_numbers_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "conversation_numbers_org_id_person_id_fkey" FOREIGN KEY (org_id, person_id) REFERENCES people(org_id, id) ON DELETE CASCADE
) strict;
create table "inbox_notices" (
  "org_id" text not null,
  "user_id" text not null,
  constraint "inbox_notices_pkey" primary key (org_id, user_id),
  constraint "inbox_notices_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "inbox_notices_org_id_user_id_fkey" FOREIGN KEY (org_id, user_id) REFERENCES org_members(org_id, user_id) ON DELETE CASCADE
) strict;
create table "push_devices" (
  "id" text not null default (lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6)))),
  "user_id" text not null,
  "session_id" text not null,
  "service" text not null,
  "token" text not null,
  "platform" text not null,
  "created_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  "refreshed_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "push_devices_service_token_key" unique (service, token),
  constraint "push_devices_session_id_key" unique (session_id),
  constraint "push_devices_pkey" primary key (id),
  constraint "push_devices_session_id_fkey" FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
  constraint "push_devices_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  constraint "push_devices_platform_check" CHECK ((platform IN ('ios', 'android', 'web')))
) strict;
create table "push_receipts" (
  "service" text not null,
  "receipt_id" text not null,
  "message_id" text not null,
  "device_id" text,
  "sent_at" text not null,
  "checks" integer not null default 0,
  "check_at" text not null,
  constraint "push_receipts_pkey" primary key (service, receipt_id),
  constraint "push_receipts_device_id_fkey" FOREIGN KEY (device_id) REFERENCES push_devices(id) ON DELETE SET NULL,
  constraint "push_receipts_message_id_fkey" FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
) strict;
create table "push_preferences" (
  "org_id" text not null,
  "user_id" text not null,
  "kind" text not null,
  "enabled" integer not null,
  "updated_at" text not null default (strftime('%Y-%m-%dT%H:%M:%f000Z', 'now')),
  constraint "push_preferences_pkey" primary key (org_id, user_id, kind),
  constraint "push_preferences_org_id_fkey" FOREIGN KEY (org_id) REFERENCES orgs(id) ON DELETE CASCADE,
  constraint "push_preferences_user_id_fkey" FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) strict;
CREATE INDEX appointment_bookings_fee_idx ON appointment_bookings (org_id, fee_invoice_id) WHERE (fee_invoice_id IS NOT NULL);
CREATE UNIQUE INDEX appointment_bookings_guest_key ON appointment_bookings (guest_token) WHERE (guest_token IS NOT NULL);
CREATE INDEX appointment_bookings_invoice_idx ON appointment_bookings (org_id, invoice_id) WHERE (invoice_id IS NOT NULL);
CREATE UNIQUE INDEX appointment_bookings_live_key ON appointment_bookings (appointment_id, person_id) WHERE (status <> 'canceled');
CREATE INDEX appointment_bookings_person_idx ON appointment_bookings (org_id, person_id);
CREATE INDEX appointment_bookings_series_idx ON appointment_bookings (org_id, series_id) WHERE (series_id IS NOT NULL);
CREATE INDEX appointment_bookings_to_pay_idx ON appointment_bookings (appointment_id) WHERE ((pay_with IS NOT NULL) AND (status = 'booked'));
CREATE INDEX appointment_bookings_unsettled_idx ON appointment_bookings (created_at) WHERE (awaiting_payment OR refund_due);
CREATE UNIQUE INDEX appointment_types_name_key ON appointment_types (org_id, lower(name));
CREATE INDEX appointments_time_idx ON appointments (org_id, starts_at);
CREATE UNIQUE INDEX automation_runs_active_key ON automation_runs (automation_id, person_id) WHERE (status = 'active');
CREATE INDEX automation_runs_due_idx ON automation_runs (next_step_at) WHERE (status = 'active');
CREATE INDEX automation_runs_list_idx ON automation_runs (automation_id, started_at DESC);
CREATE INDEX automations_org_idx ON automations (org_id, created_at);
CREATE UNIQUE INDEX benchmarks_name_idx ON benchmarks (org_id, lower(name));
CREATE INDEX broadcasts_org_idx ON broadcasts (org_id, created_at DESC);
CREATE INDEX broadcasts_preparing_idx ON broadcasts (created_at) WHERE (status = 'preparing');
CREATE INDEX checkin_credentials_person_idx ON checkin_credentials (org_id, person_id);
CREATE INDEX checkin_credentials_session_idx ON checkin_credentials (session_id) WHERE (session_id IS NOT NULL);
CREATE UNIQUE INDEX checkin_credentials_value_key ON checkin_credentials (org_id, value_hash) WHERE (revoked_at IS NULL);
CREATE UNIQUE INDEX checkins_appointment_person_key ON checkins (appointment_id, person_id) WHERE (appointment_id IS NOT NULL);
CREATE INDEX checkins_person_idx ON checkins (org_id, person_id, checked_in_at DESC);
CREATE UNIQUE INDEX checkins_session_person_key ON checkins (session_id, person_id) WHERE (session_id IS NOT NULL);
CREATE INDEX checkins_time_idx ON checkins (org_id, checked_in_at);
CREATE INDEX class_session_assistants_user_idx ON class_session_assistants (org_id, user_id);
CREATE INDEX class_sessions_coach_idx ON class_sessions (org_id, coach_user_id, starts_at);
CREATE INDEX class_sessions_time_idx ON class_sessions (org_id, starts_at);
CREATE UNIQUE INDEX class_types_name_key ON class_types (org_id, lower(name)) WHERE active;
CREATE INDEX client_notes_author_idx ON client_notes (org_id, author_user_id, person_id, created_at DESC);
CREATE INDEX coach_qualifications_coach_idx ON coach_qualifications (org_id, user_id);
CREATE INDEX coach_time_off_coach_idx ON coach_time_off (org_id, user_id, ends_on);
CREATE INDEX commerce_log_idx ON commerce_log (org_id, created_at DESC);
CREATE UNIQUE INDEX commerce_log_problem_key ON commerce_log (org_id, problem_key) WHERE ((problem_key IS NOT NULL) AND (resolved_at IS NULL));
CREATE INDEX commerce_variants_link_idx ON commerce_variants (org_id, link_id);
CREATE INDEX conversation_messages_thread_idx ON conversation_messages (conversation_id, created_at DESC, id DESC);
CREATE INDEX conversation_numbers_person_idx ON conversation_numbers (org_id, person_id);
CREATE INDEX conversations_list_idx ON conversations (org_id, status, last_message_at DESC);
CREATE INDEX cover_invitations_user_idx ON cover_invitations (org_id, user_id);
CREATE INDEX cover_requests_due_idx ON cover_requests (respond_by) WHERE (status = 'open');
CREATE UNIQUE INDEX cover_requests_open_key ON cover_requests (session_id, user_id) WHERE (status = 'open');
CREATE INDEX invoice_lines_variant_idx ON invoice_lines (org_id, variant_id) WHERE (variant_id IS NOT NULL);
CREATE INDEX invoices_on_account_idx ON invoices (org_id, person_id) WHERE ((status = 'open') AND collect_on_renewal);
CREATE INDEX invoices_payer_idx ON invoices (org_id, payer_id, created_at DESC) WHERE (payer_id IS NOT NULL);
CREATE INDEX invoices_person_idx ON invoices (org_id, person_id, created_at DESC);
CREATE INDEX invoices_retry_idx ON invoices (next_attempt_at) WHERE ((status = 'open') AND (next_attempt_at IS NOT NULL));
CREATE INDEX invoices_time_idx ON invoices (org_id, created_at);
CREATE INDEX kiosks_org_idx ON kiosks (org_id, created_at);
CREATE INDEX locations_org_id_idx ON locations (org_id);
CREATE INDEX manual_lifts_person_idx ON manual_lifts (org_id, person_id, movement_id);
CREATE UNIQUE INDEX membership_holds_live_key ON membership_holds (subscription_id) WHERE (status IN ('requested', 'scheduled', 'active'));
CREATE INDEX membership_holds_subscription_idx ON membership_holds (org_id, subscription_id, starts_at);
CREATE INDEX message_consents_latest_idx ON message_consents (org_id, person_id, channel, category, id DESC);
CREATE INDEX message_consents_message_idx ON message_consents (org_id, message_id) WHERE (message_id IS NOT NULL);
CREATE INDEX messages_about_person_idx ON messages (org_id, about_person_id) WHERE (about_person_id IS NOT NULL);
CREATE INDEX messages_automation_idx ON messages (automation_id, created_at DESC) WHERE (automation_id IS NOT NULL);
CREATE INDEX messages_automation_run_idx ON messages (automation_run_id) WHERE (automation_run_id IS NOT NULL);
CREATE INDEX messages_broadcast_idx ON messages (broadcast_id, recipient) WHERE (broadcast_id IS NOT NULL);
CREATE INDEX messages_due_idx ON messages (category DESC, send_after) WHERE (status = 'queued');
CREATE INDEX messages_org_idx ON messages (org_id, created_at DESC);
CREATE INDEX messages_person_idx ON messages (org_id, person_id, created_at DESC);
CREATE INDEX messages_provider_idx ON messages (provider, provider_message_id) WHERE (provider_message_id IS NOT NULL);
CREATE INDEX messages_sending_idx ON messages (claimed_at) WHERE (status = 'sending');
CREATE INDEX messages_sent_idx ON messages (org_id, sent_at) WHERE (sent_at IS NOT NULL);
CREATE INDEX messages_shared_sender_idx ON messages (org_id, channel, claimed_at) WHERE ((sender_org_id IS NULL) AND (provider IS NOT NULL));
CREATE INDEX messages_texts_to_idx ON messages (recipient, created_at DESC) WHERE (channel = 'sms');
CREATE UNIQUE INDEX movements_name_idx ON movements (org_id, lower(name));
CREATE INDEX org_members_user_id_idx ON org_members (user_id);
CREATE UNIQUE INDEX orgs_slug_key ON orgs (slug);
CREATE INDEX outbox_events_org_idx ON outbox_events (org_id, occurred_at);
CREATE INDEX outbox_events_pending_idx ON outbox_events (occurred_at) WHERE (dispatched_at IS NULL);
CREATE INDEX outbox_events_person_idx ON outbox_events (((payload ->> 'personId')), occurred_at) WHERE (type IN ('person.created', 'person.updated'));
CREATE INDEX pay_corrections_period_idx ON pay_corrections (org_id, period_id);
CREATE INDEX payment_methods_person_idx ON payment_methods (org_id, person_id);
CREATE INDEX payments_failed_idx ON payments (org_id, created_at) WHERE (status = 'failed');
CREATE INDEX payments_invoice_idx ON payments (org_id, invoice_id);
CREATE UNIQUE INDEX payments_provider_ref_key ON payments (org_id, provider, provider_payment_id) WHERE (provider_payment_id IS NOT NULL);
CREATE INDEX payments_settled_idx ON payments (org_id, settled_at) WHERE (status = 'succeeded');
CREATE INDEX people_converted_idx ON people (org_id, lead_converted_at) WHERE (lead_converted_at IS NOT NULL);
CREATE INDEX people_follow_up_idx ON people (org_id, follow_up_on) WHERE (follow_up_on IS NOT NULL);
CREATE INDEX people_lead_since_idx ON people (org_id, lead_since) WHERE (lead_since IS NOT NULL);
CREATE INDEX people_leads_idx ON people (org_id, lead_stage, created_at DESC) WHERE (status = 'lead');
CREATE UNIQUE INDEX people_org_email_key ON people (org_id, lower(email)) WHERE (email IS NOT NULL);
CREATE INDEX people_org_name_idx ON people (org_id, last_name, first_name);
CREATE INDEX person_activities_enquiries_idx ON person_activities (org_id, created_at) WHERE (kind = 'enquiry');
CREATE INDEX person_activities_person_idx ON person_activities (org_id, person_id, created_at DESC);
CREATE INDEX person_divisions_division_idx ON person_divisions (org_id, division_id);
CREATE INDEX plan_switches_invoice_idx ON plan_switches (invoice_id) WHERE (invoice_id IS NOT NULL);
CREATE UNIQUE INDEX plan_switches_live_key ON plan_switches (subscription_id) WHERE (status IN ('scheduled', 'charging'));
CREATE INDEX plan_switches_subscription_idx ON plan_switches (org_id, subscription_id);
CREATE UNIQUE INDEX plans_trial_key ON plans (org_id) WHERE trial;
CREATE UNIQUE INDEX product_categories_name_key ON product_categories (org_id, lower(name));
CREATE UNIQUE INDEX product_variants_barcode_key ON product_variants (org_id, barcode) WHERE ((barcode IS NOT NULL) AND active);
CREATE UNIQUE INDEX product_variants_options_key ON product_variants (product_id, lower(COALESCE(size, '')), lower(COALESCE(color, ''))) WHERE active;
CREATE INDEX product_variants_product_idx ON product_variants (org_id, product_id);
CREATE UNIQUE INDEX product_variants_sku_key ON product_variants (org_id, lower(sku)) WHERE ((sku IS NOT NULL) AND active);
CREATE INDEX products_category_idx ON products (org_id, category_id);
CREATE INDEX push_devices_user_idx ON push_devices (user_id);
CREATE INDEX push_receipts_due_idx ON push_receipts (check_at);
CREATE INDEX push_receipts_message_idx ON push_receipts (message_id);
CREATE INDEX refunds_payment_idx ON refunds (org_id, payment_id);
CREATE INDEX refunds_plan_switch_idx ON refunds (plan_switch_id) WHERE (plan_switch_id IS NOT NULL);
CREATE UNIQUE INDEX refunds_provider_ref_key ON refunds (org_id, provider, provider_refund_id) WHERE (provider_refund_id IS NOT NULL);
CREATE INDEX refunds_time_idx ON refunds (org_id, created_at);
CREATE UNIQUE INDEX reservations_live_key ON reservations (session_id, person_id) WHERE (status <> 'canceled');
CREATE INDEX reservations_person_idx ON reservations (org_id, person_id);
CREATE INDEX reservations_session_idx ON reservations (org_id, session_id, status, created_at);
CREATE INDEX results_person_idx ON results (org_id, person_id);
CREATE INDEX sale_return_lines_line_idx ON sale_return_lines (org_id, invoice_line_id);
CREATE INDEX sale_returns_sale_idx ON sale_returns (org_id, sale_id);
CREATE INDEX sales_location_idx ON sales (org_id, location_id, created_at DESC);
CREATE INDEX scaling_levels_org_idx ON scaling_levels (org_id, "position");
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX signatures_person_idx ON signatures (org_id, person_id);
CREATE UNIQUE INDEX staff_invites_open_key ON staff_invites (org_id, email) WHERE (accepted_at IS NULL);
CREATE UNIQUE INDEX stock_movements_external_key ON stock_movements (org_id, source, external_id) WHERE (external_id IS NOT NULL);
CREATE INDEX stock_movements_on_hand_idx ON stock_movements (org_id, variant_id, location_id);
CREATE INDEX stock_movements_sale_idx ON stock_movements (org_id, sale_id) WHERE (sale_id IS NOT NULL);
CREATE UNIQUE INDEX stocktakes_open_key ON stocktakes (org_id, location_id) WHERE (status = 'open');
CREATE INDEX subscriptions_due_idx ON subscriptions (current_period_end) WHERE (status IN ('active', 'past_due'));
CREATE INDEX subscriptions_person_idx ON subscriptions (org_id, person_id);
CREATE UNIQUE INDEX tax_rates_name_key ON tax_rates (org_id, lower(name)) WHERE active;
CREATE INDEX trial_links_person_idx ON trial_links (org_id, person_id);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE INDEX workout_parts_benchmark_idx ON workout_parts (org_id, benchmark_id) WHERE (benchmark_id IS NOT NULL);
CREATE INDEX workout_parts_movement_idx ON workout_parts (org_id, movement_id) WHERE (movement_id IS NOT NULL);
CREATE INDEX workout_parts_workout_idx ON workout_parts (org_id, workout_id, "position");
CREATE INDEX workouts_date_idx ON workouts (org_id, date);
CREATE INDEX workouts_unannounced_idx ON workouts (publish_at) WHERE ((status = 'published') AND (announced_at IS NULL));
create trigger "invoices_org_id_payer_id_fkey_clear" before delete on "people" begin update "invoices" set payer_id = null where org_id = old.org_id and payer_id = old.id; end;
create trigger "class_sessions_org_id_series_id_fkey_clear" before delete on "class_series" begin update "class_sessions" set series_id = null where org_id = old.org_id and series_id = old.id; end;
create trigger "signatures_org_id_guardian_id_fkey_clear" before delete on "people" begin update "signatures" set guardian_id = null where org_id = old.org_id and guardian_id = old.id; end;
create unique index "messages_org_id_idempotency_key_key" on "messages" (coalesce(org_id, ''), idempotency_key);
create trigger "messages_org_id_about_person_id_fkey_clear" before delete on "people" begin update "messages" set about_person_id = null where org_id = old.org_id and about_person_id = old.id; end;
create trigger "messages_org_id_automation_id_fkey_clear" before delete on "automations" begin update "messages" set automation_id = null where org_id = old.org_id and automation_id = old.id; end;
create trigger "messages_org_id_automation_run_id_fkey_clear" before delete on "automation_runs" begin update "messages" set automation_run_id = null where org_id = old.org_id and automation_run_id = old.id; end;
create trigger "messages_org_id_broadcast_id_fkey_clear" before delete on "broadcasts" begin update "messages" set broadcast_id = null where org_id = old.org_id and broadcast_id = old.id; end;
create unique index "message_suppressions_org_id_channel_address_key" on "message_suppressions" (coalesce(org_id, ''), channel, address);
create trigger "message_consents_org_id_message_id_fkey_clear" before delete on "messages" begin update "message_consents" set message_id = null where org_id = old.org_id and message_id = old.id; end;
create trigger "programs_org_id_location_id_fkey_clear" before delete on "locations" begin update "programs" set location_id = null where org_id = old.org_id and location_id = old.id; end;
create trigger "results_org_id_session_id_fkey_clear" before delete on "class_sessions" begin update "results" set session_id = null where org_id = old.org_id and session_id = old.id; end;
create trigger "products_org_id_category_id_fkey_clear" before delete on "product_categories" begin update "products" set category_id = null where org_id = old.org_id and category_id = old.id; end;
create trigger "stock_movements_org_id_sale_id_fkey_clear" before delete on "sales" begin update "stock_movements" set sale_id = null where org_id = old.org_id and sale_id = old.id; end;
create trigger "appointment_bookings_org_id_payment_method_id_fkey_clear" before delete on "payment_methods" begin update "appointment_bookings" set payment_method_id = null where org_id = old.org_id and payment_method_id = old.id; end;
create unique index "inbound_texts_org_id_provider_provider_message_id_key" on "inbound_texts" (coalesce(org_id, ''), provider, provider_message_id);
create trigger "families_org_id_id_payer_id_fkey_clear" before delete on "family_members" begin update "families" set payer_id = null where org_id = old.org_id and id = old.family_id and payer_id = old.person_id; end;
create trigger "conversations_org_id_assigned_user_id_fkey_clear" before delete on "org_members" begin update "conversations" set assigned_user_id = null where org_id = old.org_id and assigned_user_id = old.user_id; end;
create trigger "conversation_messages_org_id_author_person_id_fkey_clear" before delete on "people" begin update "conversation_messages" set author_person_id = null where org_id = old.org_id and author_person_id = old.id; end;

-- Left out:
-- orgs: CHECK ((brand_color ~ '^#([0-9a-f]{3}|[0-9a-f]{6})$'::text))
-- payments: CHECK (((status <> 'succeeded'::text) OR (settled_at IS NOT NULL))) (the trigger that fills it runs after the row is written)
-- org_messaging_settings: CHECK ((country_code ~ '^[1-9]\d{0,2}$'::text))
-- org_messaging_settings: CHECK ((quiet_end ~ '^([01]\d|2[0-3]):[0-5]\d$'::text))
-- org_messaging_settings: CHECK ((quiet_start ~ '^([01]\d|2[0-3]):[0-5]\d$'::text))
-- programs: CHECK ((publish_time ~ '^([01]\d|2[0-3]):[0-5]\d$'::text))
-- coach_weekly_hours: CHECK ((end_time ~ '^(([01]\d|2[0-3]):[0-5]\d|24:00)$'::text))
-- coach_weekly_hours: CHECK ((start_time ~ '^([01]\d|2[0-3]):[0-5]\d$'::text))
-- coach_time_off: CHECK ((end_time ~ '^([01]\d|2[0-3]):[0-5]\d$'::text))
-- coach_time_off: CHECK ((start_time ~ '^([01]\d|2[0-3]):[0-5]\d$'::text))
-- CREATE INDEX people_phone_idx ON public.people USING btree (org_id, "right"(regexp_replace(phone, '\D'::text, ''::text, 'g'::text), 9)) WHERE (phone IS NOT NULL)
