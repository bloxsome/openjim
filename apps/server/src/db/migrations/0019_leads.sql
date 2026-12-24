-- Lead capture. A lead is a person with status 'lead'; these columns say where
-- they came from and how far along they are.

alter table people
  -- Means something only while status is 'lead'. There is no "won": that is a person with
  -- lead_converted_at who is not a lead any more, so that stage and status cannot disagree.
  add column lead_stage         text not null default 'new' check (lead_stage in ('new', 'contacted', 'trial_booked', 'lost')),
  add column lead_source        text,
  add column lead_campaign      jsonb,
  add column lead_owner_user_id uuid references users (id) on delete set null,
  add column lead_lost_reason   text,
  -- For anyone, not only leads: a former member who writes in needs an answer too.
  add column follow_up_on       date,
  add column lead_converted_at  timestamptz;
create index people_leads_idx on people (org_id, lead_stage, created_at desc) where status = 'lead';
create index people_follow_up_idx on people (org_id, follow_up_on) where follow_up_on is not null;
-- "Who else has this number", however it was typed. Nine digits leave out country codes and trunk zeros.
create index people_phone_idx on people (org_id, right(regexp_replace(phone, '\D', '', 'g'), 9)) where phone is not null;

-- What has no table of its own on a person's timeline. Messages, bookings and
-- check-ins are read from theirs. Entries are never changed.
create table person_activities (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  person_id  uuid not null,
  kind       text not null check (kind in ('note', 'call', 'enquiry', 'stage', 'converted')),
  body       text,
  data       jsonb,
  by_user_id uuid references users (id) on delete set null,
  -- Made by the client, or for an enquiry the id of the form it was typed into: a repeat finds the first.
  request_id uuid,
  created_at timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, kind, request_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
create index person_activities_person_idx on person_activities (org_id, person_id, created_at desc);
-- "How many enquiries in the last hour" is asked for each one.
create index person_activities_enquiries_idx on person_activities (org_id, created_at) where kind = 'enquiry';

-- A gym without a row has no public form.
create table lead_settings (
  org_id          uuid primary key references orgs (id) on delete cascade,
  form_enabled    boolean not null,
  phone_field     text not null check (phone_field in ('off', 'optional', 'required')),
  message_field   text not null check (message_field in ('off', 'optional', 'required')),
  -- Exact origins (https://www.example.com) that may frame the form or post to it.
  embed_origins   text[] not null,
  notify_user_ids uuid[] not null,
  -- Signs the token in every form handed out.
  form_secret     text not null
);

do $$
declare t text;
begin
  foreach t in array array['person_activities', 'lead_settings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert on person_activities to openjim_app;
grant select, insert, update on lead_settings to openjim_app;

alter table message_consents drop constraint message_consents_source_check;
alter table message_consents add constraint message_consents_source_check
  check (source in ('signup', 'member', 'staff', 'unsubscribe_link', 'complaint', 'enquiry'));
