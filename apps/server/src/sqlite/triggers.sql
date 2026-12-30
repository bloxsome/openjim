-- The triggers of the migrations, by hand. SQLite cannot change a row on its way in, so what fills a column runs
-- afterwards, and "returning" does not show it.
create trigger payment_settled_insert after insert on payments when new.status = 'succeeded' and new.settled_at is null
begin update payments set settled_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') where id = new.id; end;
create trigger payment_settled_update after update of status on payments when new.status = 'succeeded' and new.settled_at is null
begin update payments set settled_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') where id = new.id; end;

create trigger reservation_booked_insert after insert on reservations when new.status = 'booked' and new.booked_at is null
begin update reservations set booked_at = new.created_at where id = new.id; end;
create trigger reservation_booked_update after update of status on reservations when new.status = 'booked' and new.booked_at is null
begin update reservations set booked_at = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') where id = new.id; end;

create trigger person_lead_since_insert after insert on people when new.status = 'lead' and new.lead_since is null
begin update people set lead_since = new.created_at where id = new.id; end;
create trigger person_lead_since_update after update of status on people when new.status = 'lead' and old.status <> 'lead'
begin update people set lead_since = strftime('%Y-%m-%dT%H:%M:%f000Z', 'now') where id = new.id; end;

create trigger keep_person_deleted before update of first_name, last_name, email, phone, status, notes, user_id, invite_code_hash, deleted_at on people
when old.deleted_at is not null
begin select raise(abort, 'OJ001'); end;

-- One appointment at a time for each coach.
create trigger appointments_overlap_insert before insert on appointments when new.status = 'scheduled' and exists (
  select 1 from appointments a where a.org_id = new.org_id and a.coach_user_id = new.coach_user_id and a.status = 'scheduled'
    and a.blocked_from < new.blocked_to and new.blocked_from < a.blocked_to)
begin select raise(abort, '23P01'); end;
create trigger appointments_overlap_update before update on appointments when new.status = 'scheduled' and exists (
  select 1 from appointments a where a.id <> new.id and a.org_id = new.org_id and a.coach_user_id = new.coach_user_id and a.status = 'scheduled'
    and a.blocked_from < new.blocked_to and new.blocked_from < a.blocked_to)
begin select raise(abort, '23P01'); end;

-- An invoice adds up when its transaction ends. SQLite has no deferred triggers: these note which to look at, and client.ts looks before it commits.
create table invoices_to_check (id text primary key) strict;
create trigger invoice_total_insert after insert on invoices begin insert or ignore into invoices_to_check values (new.id); end;
create trigger invoice_total_update after update of amount, tax_amount on invoices begin insert or ignore into invoices_to_check values (new.id); end;
create trigger invoice_line_insert after insert on invoice_lines begin insert or ignore into invoices_to_check values (new.invoice_id); end;
create trigger invoice_line_update after update on invoice_lines begin insert or ignore into invoices_to_check values (new.invoice_id); end;
create trigger invoice_line_delete after delete on invoice_lines begin insert or ignore into invoices_to_check values (old.invoice_id); end;
create trigger refuse_deleted_subscriptions before insert on subscriptions when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_payment_methods before insert on payment_methods when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_provider_customers before insert on provider_customers when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_reservations before insert on reservations when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_appointment_bookings before insert on appointment_bookings when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_appointment_series before insert on appointment_series when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_family_members before insert on family_members when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_checkin_credentials before insert on checkin_credentials when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_kiosk_visits before insert on kiosk_visits when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_trials before insert on trials when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_trial_links before insert on trial_links when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_person_activities before insert on person_activities when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_client_notes before insert on client_notes when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_signatures before insert on signatures when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_results before insert on results when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_manual_lifts before insert on manual_lifts when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_training_preferences before insert on training_preferences when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_person_divisions before insert on person_divisions when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_messages before insert on messages when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_message_consents before insert on message_consents when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_automation_runs before insert on automation_runs when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_conversations before insert on conversations when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
create trigger refuse_deleted_conversation_numbers before insert on conversation_numbers when exists (select 1 from people p where p.org_id = new.org_id and p.id = new.person_id and p.deleted_at is not null) begin select raise(abort, 'OJ001'); end;
