-- Reports read what became of a year of bookings from the index alone, like the check-ins.
drop index reservations_session_idx;
create index reservations_session_idx on reservations (org_id, session_id, status, created_at) include (person_id, booked_at, canceled_at);
