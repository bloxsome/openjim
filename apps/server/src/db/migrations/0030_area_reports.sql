-- Reports on leads, the shop, appointments, coaches and messages. These columns
-- keep facts the reports need and that were nowhere to be found afterwards.

-- When this person last became a lead: created_at for one added as a lead, later for
-- a former member put back to it. Null for someone who never was one.
-- They have been won since then if lead_converted_at is not earlier.
alter table people add column lead_since timestamptz;
update people p set lead_since = p.created_at
  where p.status = 'lead' or p.lead_converted_at is not null
    or exists (select 1 from person_activities a where a.org_id = p.org_id and a.person_id = p.id and a.kind = 'stage');
update people p set lead_since = greatest(e.at, p.created_at)
  from (select org_id, payload ->> 'personId' as person_id, max(occurred_at) as at from outbox_events where type = 'lead.created' group by 1, 2) e
  where e.org_id = p.org_id and e.person_id = p.id::text;

-- Set here because people become leads in several places (staff, enquiry form, sign-up page).
create function stamp_lead_since() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.lead_since := coalesce(new.lead_since, new.created_at);
  elsif old.status <> 'lead' then
    new.lead_since := now();
  end if;
  return new;
end $$;
create trigger person_lead_since before insert or update of status on people
  for each row when (new.status = 'lead') execute function stamp_lead_since();
create index people_lead_since_idx on people (org_id, lead_since) where lead_since is not null;
create index people_converted_idx on people (org_id, lead_converted_at) where lead_converted_at is not null;

-- What one costs the gym, without sales tax. Null: not known.
alter table product_variants add column cost_amount integer check (cost_amount >= 0);
-- Copied at the sale, so that a new cost price changes no margin of the past.
alter table invoice_lines add column cost_amount integer check (cost_amount >= 0);
alter table invoice_lines add check (cost_amount is null or kind = 'product');
comment on column invoice_lines.cost_amount is 'The cost price of one at the time of the sale, without sales tax.';

-- The message whose link someone used to unsubscribe.
alter table messages add constraint messages_tenant_key unique (org_id, id);
alter table message_consents add column message_id uuid;
alter table message_consents add foreign key (org_id, message_id) references messages (org_id, id) on delete set null (message_id);
-- It was not written down until now. The last marketing message before the click is the likeliest.
update message_consents c set message_id = (
    select m.id from messages m
    where m.org_id = c.org_id and m.person_id = c.person_id and m.channel = c.channel and m.category = 'marketing' and m.sent_at <= c.created_at
    order by m.sent_at desc limit 1
  )
  where c.source = 'unsubscribe_link';
create index message_consents_message_idx on message_consents (org_id, message_id) where message_id is not null;
create index messages_sent_idx on messages (org_id, sent_at) where sent_at is not null;

-- Reports count a year of visits from the index alone, without reading the table.
drop index checkins_time_idx;
create index checkins_time_idx on checkins (org_id, checked_in_at) include (location_id, person_id, session_id, method);
