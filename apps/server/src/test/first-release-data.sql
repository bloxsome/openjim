-- Fills a database at the schema of the first release (migrations up to 0009) with gyms that have been
-- running for years, to try later migrations and queries on. Needs an otherwise empty database.
--
--   for f in src/db/migrations/000*.sql; do psql "$DATABASE_URL" -1qf "$f"; done
--   psql "$DATABASE_URL" -1qf src/test/first-release-data.sql
--   psql "$DATABASE_URL" -c 'create table schema_migrations (name text primary key, applied_at timestamptz not null default now())' \
--     -c "insert into schema_migrations select f from pg_ls_dir('…/src/db/migrations') f where f < '0010'"
--   DATABASE_URL=… pnpm db:migrate
--
-- The size is set before it with `set fill.gyms = 50` and so on. As it stands it takes about two minutes,
-- and gives 750,000 bookings, 640,000 check-ins and 110,000 invoices in 1.6 GB. The first gym is the big one.

create temp table fill as
  select coalesce(current_setting('fill.gyms', true), '50')::int as gyms,
         coalesce(current_setting('fill.big_gym_people', true), '5000')::int as big_gym_people,
         coalesce(current_setting('fill.gym_people', true), '150')::int as gym_people,
         coalesce(current_setting('fill.days', true), '1095')::int as days,
         coalesce(current_setting('fill.visits_per_week', true), '1.75')::float8 as visits_per_week,
         date_trunc('second', now()) as now;
select setseed(0.42);

-- One of several, at random. Volatile, so that each row gets its own.
create function pg_temp.pick(variadic choices text[]) returns text language sql volatile
  as $$ select choices[1 + floor(random() * cardinality(choices))::int] $$;
-- Billing periods as the first release counted them: from the day of the sale, in UTC.
create function pg_temp.period(anchor timestamptz, unit text, n int) returns timestamptz language sql immutable
  as $$ select (anchor at time zone 'UTC' + make_interval(years => case unit when 'year' then n else 0 end,
    months => case unit when 'month' then n else 0 end, days => case unit when 'week' then 7 * n else 0 end)) at time zone 'UTC' $$;

-- Gyms, staff and plans ----------------------------------------------------------

create temp table gyms as
  select gen_random_uuid() as id, n, f.now - make_interval(days => f.days) as opened_at,
         case when n = 1 then f.big_gym_people else f.gym_people end as people, case when n = 1 then 2 else 1 end as sites, case when n = 1 then 12 else 3 end as classes,
         (array['America/New_York', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Australia/Sydney', 'Asia/Kolkata'])[1 + (n - 1) % 6] as zone,
         (array['USD', 'USD', 'GBP', 'EUR', 'AUD', 'USD'])[1 + (n - 1) % 6] as currency
  from fill f, generate_series(1, f.gyms) n;
insert into orgs (id, name, slug, default_currency, payment_provider, created_at)
  select id, 'Gym ' || n, 'gym-' || n, currency, 'fake', opened_at from gyms;
insert into locations (org_id, name, timezone, created_at)
  select id, 'Site ' || s, zone, opened_at + make_interval(secs => s) from gyms, generate_series(1, sites) s;
insert into roles (org_id, name, is_owner, permissions)
  select g.id, r.name, r.name = 'Owner', r.permissions from gyms g, (values
    ('Owner', '{}'::text[]),
    ('Admin', '{org.update,location.manage,role.manage,member.read,member.manage,people.read,people.manage,plan.manage,billing.read,billing.manage,schedule.manage,attendance.manage,document.manage,message.read,message.send,message.manage}'),
    ('Coach', '{member.read,people.read,attendance.manage}'),
    ('Front desk', '{member.read,people.read,people.manage,billing.read,billing.manage,attendance.manage,message.read,message.send}')) r (name, permissions);
create temp table staff as
  select gen_random_uuid() as user_id, g.id as org_id, r.id as role_id, r.name as role, r.name || c || '@gym-' || g.n || '.example.com' as email, c as n, g.opened_at
  from gyms g join roles r on r.org_id = g.id, generate_series(1, case when r.name = 'Coach' then g.classes else 1 end) c;
insert into users (id, email, name, created_at) select user_id, lower(email), role || ' ' || n, opened_at from staff;
insert into org_members (org_id, user_id, role_id, created_at) select org_id, user_id, role_id, opened_at from staff;

insert into plans (org_id, name, kind, price_amount, currency, interval_unit, interval_count, class_credits, expires_after_days, active, created_at)
  select g.id, p.*, g.opened_at from gyms g, lateral (values
    ('Unlimited', 'recurring', 14900, g.currency, 'month', 1, null::int, null::int, true),
    ('Twelve a month', 'recurring', 9900, g.currency, 'month', 1, 12, null, true),
    ('Weekly', 'recurring', 3900, g.currency, 'week', 1, 3, null, true),
    ('Quarterly', 'recurring', 39900, g.currency, 'month', 3, null, null, true),
    ('Yearly', 'recurring', 149000, g.currency, 'year', 1, null, null, true),
    ('Founders', 'recurring', 0, g.currency, 'month', 1, null, null, false),
    ('Ten classes', 'pack', 17000, g.currency, null, null, 10, 180, true),
    ('Twenty classes', 'pack', 30000, g.currency, null, null, 20, null, true),
    ('Drop-in', 'drop_in', 2000, g.currency, null, null, 1, 30, true)) p;

-- People ---------------------------------------------------------------------------

create temp table members as
  select gen_random_uuid() as id, g.id as org_id, g.n as gym, i as n, g.currency, g.zone, g.sites, g.classes, joined_at,
         -- How they pay and what they buy, decided once. Most cards work.
         case when kind < 0.1 then 'lead' when kind < 0.78 then 'recurring' else 'pack' end as buys,
         case when card < 0.25 then null when card < 0.94 then 'pm_fake_ok' when card < 0.96 then 'pm_fake_pending' when card < 0.99 then 'pm_fake_insufficient_funds' else 'pm_fake_decline' end as method,
         -- How long people stay: most leave within a year or two, some never.
         joined_at + make_interval(secs => -ln(1 - random()) * 450 * 86400) as leaves_at,
         random() < 0.4 as has_account
  from fill f, gyms g, generate_series(1, g.people) i,
    -- The condition only ties the random numbers to the row; without one they would be drawn once.
    lateral (select g.opened_at + (f.now - g.opened_at) * random() as joined_at, random() as kind, random() as card where i > 0) r;
insert into users (id, email, name, created_at)
  select id, 'person-' || gym || '-' || n || '@example.com', 'Person ' || n, joined_at from members where has_account;
insert into people (id, org_id, user_id, first_name, last_name, email, phone, status, notes, created_at)
  select m.id, m.org_id, case when has_account then m.id end,
         pg_temp.pick('Ana', 'Ben', 'Chloe', 'Dan', 'Eva', 'Finn', 'Grace', 'Hugo', 'Ivy', 'Jack', 'Kira', 'Liam', 'Mia', 'Noah', 'Olga', 'Paul'),
         pg_temp.pick('Adams', 'Brown', 'Clark', 'Diaz', 'Evans', 'Fischer', 'Garcia', 'Hughes', 'Ito', 'Jones', 'Khan', 'Lopez', 'Meyer', 'Novak', 'Olsen', 'Patel') || '-' || n % 97,
         case when has_account or random() < 0.85 then 'person-' || gym || '-' || n || '@example.com' end,
         case when random() < 0.8 then '+1 555 ' || lpad((n * 7919 % 10000000)::text, 7, '0') end,
         case when buys = 'lead' then 'lead' when leaves_at < f.now then 'inactive' else 'active' end,
         case when random() < 0.1 then 'Old knee injury' end, joined_at
  from members m, fill f;
insert into provider_customers (org_id, person_id, provider, provider_customer_id, created_at)
  select org_id, id, 'fake', 'cus_' || id, joined_at from members where method is not null;
insert into payment_methods (org_id, person_id, provider, provider_method_id, kind, brand, last4, is_default, created_at)
  select org_id, id, 'fake', method, case method when 'pm_fake_pending' then 'bank_debit' else 'card' end, 'Test card', '4242', true, joined_at
  from members where method is not null;

-- Memberships and what was billed for them --------------------------------------------

create temp table sold as
  select gen_random_uuid() as id, m.id as person_id, m.org_id, m.method, p.id as plan_id, p.name as plan, p.kind, p.interval_unit as unit, p.interval_count as count, p.class_credits,
         p.expires_after_days, m.currency, s.started_at,
         -- Some still pay what the plan cost when they joined.
         case when random() < 0.2 then p.price_amount * 9 / 10 else p.price_amount end as price,
         case when m.leaves_at < f.now then m.leaves_at end as leaves_at,
         -- failed: the first payment did not go through. unpaid: a renewal did not. leaving: canceled as of the end of the period.
         case when r < 0.02 then 'failed' when r < 0.05 then 'unpaid' when r < 0.09 then 'leaving' else 'paid' end as fate
  from fill f, members m,
    lateral (select m.joined_at + k * interval '80 days' as started_at, pg_temp.pick('Ten classes', 'Ten classes', 'Twenty classes', 'Drop-in') as pack,
               pg_temp.pick('Unlimited', 'Unlimited', 'Unlimited', 'Twelve a month', 'Twelve a month', 'Weekly', 'Quarterly', 'Yearly', 'Founders') as membership, random() as r
             from generate_series(0, case m.buys when 'pack' then 20 else 0 end) k) s,
    plans p
  where p.org_id = m.org_id and m.buys <> 'lead' and s.started_at < least(m.leaves_at, f.now) and p.name = case m.buys when 'pack' then s.pack else s.membership end;

create temp table bills as
  select gen_random_uuid() as id, s.id as subscription_id, k, b.period_start, b.period_end, (row_number() over (partition by s.id order by k desc)) = 1 as latest
  from sold s, fill f, generate_series(0, case when s.fate = 'failed' or s.unit is null then 0 when s.unit = 'week' then f.days / 7 + 1 else f.days / 28 + 1 end) k,
    lateral (select pg_temp.period(s.started_at, s.unit, k * s.count) as period_start,
                    pg_temp.period(s.started_at, s.unit, (k + 1) * s.count) as period_end) p,
    lateral (select case when s.unit is null then s.started_at else p.period_start end as period_start,
                    case when s.unit is null then s.started_at + make_interval(days => s.expires_after_days) else p.period_end end as period_end) b
  where b.period_start <= least(f.now, s.leaves_at) or k = 0;

create temp table states as
  select s.id, b.id as latest_bill, b.k, b.period_start, b.period_end,
         case when s.fate = 'failed' and s.method is not null then 'canceled'
              when s.fate = 'unpaid' and s.unit is not null and b.k > 0 and s.price > 0 and s.method is not null then case when s.leaves_at is null then 'past_due' else 'canceled' end
              when s.unit is null then case when b.period_end <= f.now then 'expired' else 'active' end
              when s.leaves_at is not null then 'canceled' else 'active' end as status
  from sold s join bills b on b.subscription_id = s.id and b.latest, fill f;

insert into subscriptions (id, org_id, person_id, plan_id, status, price_amount, currency, payment_method_id, started_at, current_period_start, current_period_end,
                           cancel_at_period_end, credits_remaining, ended_at, created_at)
  select s.id, s.org_id, s.person_id, s.plan_id, t.status, s.price, s.currency, m.id, s.started_at, t.period_start, t.period_end,
         t.status = 'active' and s.unit is not null and s.fate = 'leaving', case when s.class_credits is not null then floor(random() * (s.class_credits + 1))::int end,
         case when t.status in ('canceled', 'expired') then case when s.fate = 'failed' and s.method is not null then s.started_at when s.unit is null then t.period_end else least(s.leaves_at, f.now) end end, s.started_at
  from sold s join states t on t.id = s.id left join payment_methods m on m.person_id = s.person_id, fill f;

insert into invoices (id, org_id, person_id, subscription_id, status, description, amount, currency, period_start, period_end, attempt_count, next_attempt_at, paid_at, created_at)
  select b.id, s.org_id, s.person_id, s.id, v.status, s.plan || case when b.k > 0 then ' (renewal)' else '' end, s.price, s.currency, b.period_start, b.period_end,
         case when s.method is null or s.price = 0 then 0 when v.status = 'uncollectible' then 4 when v.unpaid then 2 when random() < 0.03 and b.k > 0 then 2 else 1 end,
         case when v.unpaid and v.status = 'open' then b.period_start + interval '4 days' end, case when v.status = 'paid' then b.period_start end, b.period_start
  from bills b join sold s on s.id = b.subscription_id join states t on t.id = s.id,
    lateral (select s.fate = 'unpaid' and b.latest and b.k > 0 and s.price > 0 and s.method is not null as unpaid) u,
    lateral (select u.unpaid, case when s.fate = 'failed' and s.method is not null and s.price > 0 then 'void' when u.unpaid then case t.status when 'past_due' then 'open' else 'uncollectible' end
                         -- Paid at the desk, or by a bank debit that is still on its way.
                         when b.latest and b.k > 0 and s.price > 0 and (s.method = 'pm_fake_pending' or s.method is null and random() < 0.3) then 'open' else 'paid' end as status) v;
-- A payment that needed a second attempt arrived three days late.
update invoices set paid_at = paid_at + interval '3 days' where status = 'paid' and attempt_count = 2;

insert into payments (org_id, invoice_id, provider, provider_payment_id, status, amount, currency, failure_reason, idempotency_key, created_at)
  select i.org_id, i.id, 'fake', case when v.status <> 'failed' and not lost then 'pay_' || i.id || a end, v.status, i.amount, i.currency,
         case when v.status = 'failed' then 'insufficient_funds' end, 'inv_' || i.id || '_a' || a, i.created_at + (a - 1) * interval '3 days'
  from invoices i, generate_series(1, i.attempt_count) a,
    lateral (select case when i.status in ('void', 'uncollectible') or i.next_attempt_at is not null or a < i.attempt_count then 'failed' when i.status = 'open' then 'pending' else 'succeeded' end as status) v,
    -- The server stopped before it heard whether the charge went through.
    lateral (select v.status = 'pending' and random() < 0.1 as lost) l;
insert into payments (org_id, invoice_id, provider, status, amount, currency, note, idempotency_key, created_at)
  select org_id, id, 'manual', 'succeeded', amount, currency, 'Cash', 'inv_' || id || '_manual', paid_at from invoices where status = 'paid' and attempt_count = 0 and amount > 0;

insert into refunds (org_id, payment_id, provider, provider_refund_id, status, amount, currency, reason, idempotency_key, created_at)
  select p.org_id, p.id, p.provider, case when p.provider = 'fake' then 'ref_' || p.id || n end, pg_temp.pick('succeeded', 'succeeded', 'succeeded', 'succeeded', 'succeeded', 'failed', 'pending'),
         case when kind < 0.25 then p.amount when kind < 0.5 then p.amount / 2 else p.amount / 3 end, p.currency, 'Asked at the desk', 'ref_' || p.id || '_' || n, p.created_at + n * interval '2 days'
  from payments p, lateral (select random() as kind, random() as lucky where p.id is not null) r, generate_series(1, case when kind between 0.5 and 0.7 then 2 else 1 end) n
  where p.status = 'succeeded' and lucky < 0.03 and p.created_at + n * interval '2 days' < now();
update payments p set refunded_amount = r.amount
  from (select payment_id, sum(amount) as amount from refunds where status <> 'failed' group by 1) r where r.payment_id = p.id;

-- Classes, bookings and check-ins -------------------------------------------------------

insert into class_series (org_id, location_id, name, coach_user_id, weekdays, start_time, duration_minutes, capacity, starts_on, generated_through, created_at)
  select g.id, l.id, pg_temp.pick('Strength', 'Conditioning', 'Yoga', 'Mobility'), c.user_id, '{0,1,2,3,4,5,6}', lpad((5 + c.n)::text, 2, '0') || ':30', 60, 16,
         (g.opened_at at time zone g.zone)::date, (f.now at time zone g.zone)::date + 28, g.opened_at
  from fill f, gyms g join locations l on l.org_id = g.id join staff c on c.org_id = g.id and c.role = 'Coach';
insert into class_sessions (org_id, location_id, series_id, name, coach_user_id, starts_at, ends_at, capacity, status, canceled_at, created_at)
  select s.org_id, s.location_id, s.id, s.name, s.coach_user_id, t.at, t.at + interval '1 hour', s.capacity, case when gone then 'canceled' else 'scheduled' end,
         case when gone then least(t.at, f.now) - interval '3 hours' end, greatest(s.created_at, least(f.now, t.at - interval '28 days'))
  from fill f, class_series s join locations l on l.id = s.location_id, generate_series(s.starts_on + 1, s.generated_through, interval '1 day') d,
    lateral (select (d::date + s.start_time::time) at time zone l.timezone as at, random() < 0.01 as gone) t;

create temp table slots as
  select id, org_id, starts_at, (starts_at at time zone l.timezone)::date as day, row_number() over (partition by s.org_id, (starts_at at time zone l.timezone)::date order by s.id) as slot, capacity
  from (select s.*, l.timezone from class_sessions s join locations l on l.id = s.location_id where s.status = 'scheduled') s, lateral (select s.timezone) l;
create temp table visits as
  select m.id as person_id, m.org_id, d::date as day, 1 + floor(random() * m.sites * m.classes)::int as slot
  from fill f, members m, generate_series((m.joined_at at time zone m.zone)::date + 1, (least(m.leaves_at, f.now + interval '5 days') at time zone m.zone)::date, interval '1 day') d,
    -- Tied to the day like the numbers above.
    lateral (select random() as luck where d is not null) r
  where m.buys <> 'lead' and luck < f.visits_per_week / 7;
analyze slots; analyze visits; analyze subscriptions;
create temp table booked as
  select gen_random_uuid() as id, v.org_id, v.person_id, t.id as session_id, t.starts_at, r.at as created_at, r.canceled,
         row_number() over (partition by t.id, r.canceled order by r.at) > t.capacity as waits, r.came, c.id as subscription_id, c.class_credits is not null as credit_held
  from fill f, visits v join slots t on t.org_id = v.org_id and t.day = v.day and t.slot = v.slot,
    lateral (select least(f.now, t.starts_at) - random() * interval '6 days' as at, random() < 0.08 as canceled, random() < 0.9 as came) r,
    lateral (select s.id, p.class_credits from subscriptions s join plans p on p.id = s.plan_id
             where s.org_id = v.org_id and s.person_id = v.person_id and s.started_at < t.starts_at and coalesce(s.ended_at, 'infinity') > t.starts_at
             order by s.started_at desc limit 1) c;
insert into reservations (id, org_id, session_id, person_id, status, subscription_id, credit_held, created_at, canceled_at)
  select id, org_id, session_id, person_id, case when canceled then 'canceled' when waits then 'waitlisted' else 'booked' end, case when not waits then subscription_id end,
         credit_held and not waits and not canceled, created_at, case when canceled then created_at + (least(starts_at, now()) - created_at) * random() end
  from booked;
insert into checkins (org_id, person_id, session_id, location_id, method, checked_in_at)
  select b.org_id, b.person_id, b.session_id, s.location_id, pg_temp.pick('staff', 'app', 'kiosk'), b.starts_at - random() * interval '15 minutes'
  from booked b join class_sessions s on s.id = b.session_id, fill f where b.came and not b.waits and not b.canceled and b.starts_at < f.now;
-- Visits outside classes.
insert into checkins (org_id, person_id, location_id, method, checked_in_at)
  select org_id, person_id, location_id, 'staff', checked_in_at - interval '1 day' from checkins where random() < 0.05;

-- Waivers and messages -------------------------------------------------------------------

insert into documents (org_id, name, version, created_at) select id, 'Liability waiver', 2, opened_at from gyms;
insert into document_versions (org_id, document_id, version, body, published_at)
  select d.org_id, d.id, v, repeat('I know that training has risks. ', 40), d.created_at + (v - 1) * interval '1 hour' from documents d, generate_series(1, 2) v;
insert into signatures (org_id, document_id, version, person_id, signed_name, ip, signed_at)
  select m.org_id, d.id, 2, m.id, 'Person ' || m.n, '203.0.113.7', m.joined_at from members m join documents d on d.org_id = m.org_id where random() < 0.85;

create temp table letters as
  select m.org_id, m.id as person_id, 'billing.receipt' as key, 'transactional' as category, 'receipt:' || i.id as idempotency_key, i.paid_at as at, m.gym, m.n
    from invoices i join members m on m.id = i.person_id where i.status = 'paid' and i.amount > 0
  union all
  select m.org_id, m.id, 'booking.reminder', 'transactional', 'reminder:' || r.id, s.starts_at - interval '1 day', m.gym, m.n
    from reservations r join members m on m.id = r.person_id join class_sessions s on s.id = r.session_id where r.status = 'booked' and random() < 0.1
  union all
  select m.org_id, m.id, null, 'marketing', 'news:' || q || ':' || m.id, f.now - q * interval '91 days' + interval '30 days', m.gym, m.n
    from fill f, generate_series(1, f.days / 91) q, members m where m.joined_at < f.now - q * interval '91 days';
insert into messages (org_id, person_id, channel, category, template_key, recipient, recipient_name, subject, body_text, status, detail, idempotency_key, attempts, send_after,
                      provider, provider_message_id, created_at, sent_at, finished_at)
  select org_id, person_id, 'email', category, key, 'person-' || gym || '-' || n || '@example.com', 'Person ' || n, coalesce(key, 'News from the gym'), repeat('Something to read. ', 15),
         outcome, case outcome when 'skipped' then 'No email address' end, idempotency_key, 1, at, 'fake-email', 'msg_' || md5(idempotency_key), at,
         case when outcome <> 'skipped' then at + interval '5 seconds' end, at + interval '9 seconds'
  from fill f, letters l,
    lateral (select pg_temp.pick('delivered', 'delivered', 'delivered', 'delivered', 'delivered', 'delivered', 'sent', 'bounced', 'skipped') as outcome where l.at is not null) o
  where l.at < f.now;
insert into message_consents (org_id, person_id, channel, category, granted, source, created_at)
  select org_id, id, 'email', 'marketing', true, 'signup', joined_at from members;
insert into message_consents (org_id, person_id, channel, category, granted, source, created_at)
  select org_id, person_id, channel, category, false, 'unsubscribe_link', sent_at + interval '2 hours' from messages where category = 'marketing' and sent_at is not null and random() < 0.005;

insert into message_templates (org_id, name, channel, category, subject, body, created_at)
  select id, 'We miss you', 'email', 'marketing', 'We miss you, {{person.firstName}}', 'See you soon at {{gym.name}}?', opened_at from gyms;
insert into automations (org_id, name, status, trigger, conditions, steps, activated_at, created_at)
  select t.org_id, 'We miss you', 'active', '{"type": "no_checkin", "days": 14}', '{"personStatus": ["active"]}',
         jsonb_build_array(jsonb_build_object('delayHours', 0, 'templateId', t.id)), t.created_at, t.created_at from message_templates t;

-- What the server announced along the way. It keeps these for good. ------------------------

insert into outbox_events (org_id, type, payload, occurred_at, dispatched_at)
  select org_id, type, payload, at, at + interval '1 second' from (
    select org_id, 'person.created' as type, jsonb_build_object('personId', id, 'status', 'lead') as payload, joined_at as at from members
    union all
    select s.org_id, 'person.updated', jsonb_build_object('personId', s.person_id, 'status', 'active'), min(s.started_at) from subscriptions s group by s.org_id, s.person_id
    union all
    select org_id, 'subscription.started', jsonb_build_object('subscriptionId', id, 'personId', person_id, 'planId', plan_id), started_at from subscriptions
    union all
    select org_id, 'subscription.ended', jsonb_build_object('subscriptionId', id, 'personId', person_id, 'reason', status), ended_at from subscriptions where ended_at is not null
    union all
    select org_id, 'invoice.paid', jsonb_build_object('invoiceId', id, 'personId', person_id, 'amount', amount, 'currency', currency), paid_at from invoices where status = 'paid'
    union all
    select org_id, 'class_session.created', jsonb_build_object('sessionId', id, 'name', name, 'startsAt', starts_at), created_at from class_sessions
    union all
    select org_id, 'reservation.' || e.type, jsonb_build_object('reservationId', b.id, 'sessionId', session_id, 'personId', person_id), e.at
      from booked b, lateral (values
        (case when waits then 'waitlisted' else 'booked' end, created_at),
        (case when canceled then 'canceled' end, starts_at - interval '1 hour')) e (type, at) where e.type is not null
    union all
    select org_id, 'checkin.created', jsonb_build_object('checkinId', id, 'personId', person_id, 'sessionId', session_id, 'method', method), checked_in_at from checkins) e
  where at <= now();
-- Some of those who hold a place now were let in from the waitlist.
with promoted as (select org_id, id, session_id, person_id, created_at from reservations where status = 'booked' and random() < 0.03),
     changed as (update outbox_events e set type = 'reservation.waitlisted' from promoted p where e.type = 'reservation.booked' and e.payload ->> 'reservationId' = p.id::text)
insert into outbox_events (org_id, type, payload, occurred_at, dispatched_at)
  select org_id, 'reservation.promoted', jsonb_build_object('reservationId', id, 'sessionId', session_id, 'personId', person_id), created_at + interval '20 minutes', now() from promoted;

drop table fill, gyms, staff, members, sold, bills, states, slots, visits, booked, letters;
analyze;
