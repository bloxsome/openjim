-- Free trials. A trial is held as a drop-in that costs nothing, so booking,
-- credits, coverage, cancellation and check-in treat it like anything else.

-- The gym's trial, set in the lead settings. Never listed or sold as a plan: it would be a free class for everyone, every day.
alter table plans add column trial boolean not null default false;
create unique index plans_trial_key on plans (org_id) where trial;

-- Who has had their one trial. The two keys are what stops a second, also when two requests arrive at once.
create table trials (
  org_id     uuid not null references orgs (id) on delete cascade,
  person_id  uuid not null,
  -- The mailbox: lower case, without a "+tag", which delivers to the same person.
  email_key  text,
  created_at timestamptz not null default now(),
  primary key (org_id, person_id),
  unique (org_id, email_key),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);

-- Links with which a lead books and signs without an account.
create table trial_links (
  token_hash text primary key,
  org_id     uuid not null references orgs (id) on delete cascade,
  person_id  uuid not null,
  -- Whoever reads this address holds the link, so it ends when the profile gets another one.
  email      text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
create index trial_links_person_idx on trial_links (org_id, person_id);

do $$
declare t text;
begin
  foreach t in array array['trials', 'trial_links'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert on trials to openjim_app;
grant select, insert, delete on trial_links to openjim_app;
