-- An appointment is shown, changed and canceled with everyone in it. Without this, finding them reads every booking the gym ever took.
create index appointment_bookings_appointment_idx on appointment_bookings (org_id, appointment_id);
-- Staff look for the messages that did not arrive. Those are few among all there ever were.
create index messages_problem_idx on messages (org_id, status, created_at desc) where status in ('bounced', 'complained', 'failed', 'skipped', 'canceled');
