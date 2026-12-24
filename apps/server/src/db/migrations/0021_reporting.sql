-- Reporting reads the tables themselves. These columns keep facts that were
-- lost when a row changed, and the indexes serve reports over a range of dates.

-- When the money arrived. created_at is when the charge was sent, which for a
-- bank debit can be days earlier, in another month.
alter table payments add column settled_at timestamptz;
update payments p set settled_at = coalesce(case when i.status = 'paid' then i.paid_at end, p.created_at)
  from invoices i where i.id = p.invoice_id and p.status = 'succeeded';

-- Set here because payments succeed in several places (charge, webhook, by hand, at the till).
create function stamp_payment_settled() returns trigger language plpgsql as $$
begin
  if new.status = 'succeeded' and new.settled_at is null then
    new.settled_at := now();
  end if;
  return new;
end $$;
create trigger payment_settled before insert or update of status on payments
  for each row execute function stamp_payment_settled();
alter table payments add check (status <> 'succeeded' or settled_at is not null);

-- When the person got a spot: created_at for a booking, later for someone who
-- came off the waitlist, null for someone who never did. A canceled row does
-- not otherwise tell a canceled booking from someone who left the waitlist.
alter table reservations add column booked_at timestamptz;
-- Written this way the table is built anew once. Updating every row and its index entries takes several times as long,
-- and all that time nobody can book.
alter table reservations alter column booked_at type timestamptz using created_at;
update reservations r
  set booked_at = case when e.promoted_at is not null then greatest(e.promoted_at, r.created_at + interval '1 microsecond') end
  from (
    select org_id, payload ->> 'reservationId' as reservation_id, max(occurred_at) filter (where type = 'reservation.promoted') as promoted_at
    from outbox_events where type in ('reservation.waitlisted', 'reservation.promoted')
    group by 1, 2 having bool_or(type = 'reservation.waitlisted')
  ) e
  where e.org_id = r.org_id and e.reservation_id = r.id::text;

create function stamp_reservation_booked() returns trigger language plpgsql as $$
begin
  if new.status = 'booked' and new.booked_at is null then
    new.booked_at := case when tg_op = 'INSERT' then new.created_at else clock_timestamp() end;
  end if;
  return new;
end $$;
create trigger reservation_booked before insert or update of status on reservations
  for each row execute function stamp_reservation_booked();

-- Why the member canceled, as they or staff said. Null when nobody said.
alter table subscriptions add column cancel_reason text
  check (cancel_reason in ('moving', 'cost', 'time', 'health', 'other_gym', 'plan_change', 'other'));

create index payments_settled_idx on payments (org_id, settled_at) where status = 'succeeded';
create index payments_failed_idx on payments (org_id, created_at) where status = 'failed';
create index refunds_time_idx on refunds (org_id, created_at);
create index invoices_time_idx on invoices (org_id, created_at);

-- Existing gyms: Admin sees every report; Coach and Front desk all but the money.
update roles set permissions = permissions || array['report.read', 'report.money']
  where name = 'Admin' and not is_owner and 'org.update' = any (permissions);
update roles set permissions = permissions || array['report.read']
  where not is_owner and name in ('Coach', 'Front desk') and 'attendance.manage' = any (permissions);
