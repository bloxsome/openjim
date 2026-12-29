-- Someone who deletes their account. The row in people stays, because payments, visits and signatures hang on it, but
-- nothing in it says who they were.

alter table people add column deleted_at timestamptz;

-- What a deleted profile must never get again. A sale, a booking or a message can be under way while the profile is being
-- erased. Reading the row with a lock makes the later of the two wait and then see what the other one did. The lock is
-- the one that the foreign key takes anyway.
create function refuse_deleted_person() returns trigger language plpgsql as $$
declare gone timestamptz;
begin
  if new.person_id is null then return new; end if;
  select deleted_at into gone from people where org_id = new.org_id and id = new.person_id for key share;
  if gone is not null then
    raise exception 'person % has deleted their account', new.person_id using errcode = 'OJ001';
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array[
    'subscriptions', 'payment_methods', 'provider_customers', 'reservations', 'appointment_bookings', 'appointment_series', 'family_members',
    'checkin_credentials', 'kiosk_visits', 'trials', 'trial_links', 'person_activities', 'client_notes', 'signatures',
    'results', 'manual_lifts', 'training_preferences', 'person_divisions', 'messages', 'message_consents', 'automation_runs'
  ] loop
    execute format('create trigger refuse_deleted_person before insert on %I for each row execute function refuse_deleted_person()', t);
  end loop;
end $$;

-- Nor does anybody fill it in again.
create function keep_person_deleted() returns trigger language plpgsql as $$
begin
  raise exception 'person % has deleted their account', old.id using errcode = 'OJ001';
end $$;
create trigger keep_person_deleted
  before update of first_name, last_name, email, phone, status, notes, user_id, invite_code_hash, deleted_at on people for each row
  when (old.deleted_at is not null)
  execute function keep_person_deleted();
