-- What a request asked for, as a hash, where the row it made cannot tell: it can be changed afterwards, or never held all
-- of it. A request id that comes back with something else in it is refused by this. Null: made before this, or not by a request.
alter table broadcasts add column request_hash text;
alter table messages add column request_hash text;
alter table cover_requests add column request_hash text;
alter table person_activities add column request_hash text;
alter table client_notes add column request_hash text;
alter table appointment_bookings add column request_hash text;
alter table appointment_series add column request_hash text;
alter table sales add column request_hash text;
alter table kiosk_visits add column request_hash text;
