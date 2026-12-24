-- Families: who acts for a child without an account, and whose payment method pays for the others.

create table families (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  -- Whose stored payment methods may pay for everyone in the family. Null: everyone pays for themselves.
  payer_id   uuid,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);

create table family_members (
  org_id     uuid not null references orgs (id) on delete cascade,
  family_id  uuid not null,
  person_id  uuid not null,
  -- A guardian acts for every child of the family. Being an adult in it gives no rights over anyone.
  role       text not null check (role in ('guardian', 'adult', 'child')),
  created_at timestamptz not null default now(),
  -- One family at a time.
  primary key (org_id, person_id),
  unique (org_id, family_id, person_id),
  foreign key (org_id, family_id) references families (org_id, id) on delete cascade,
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);

-- The payer is one of the family.
alter table families add foreign key (org_id, id, payer_id)
  references family_members (org_id, family_id, person_id) on delete set null (payer_id);

alter table families enable row level security;
create policy tenant on families to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id());
alter table family_members enable row level security;
create policy tenant on family_members to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on families, family_members to openjim_app;

-- person_id stays whom an invoice is for. payer_id is who is asked for the money, when that is someone else.
alter table invoices
  add column payer_id uuid check (payer_id <> person_id),
  add foreign key (org_id, payer_id) references people (org_id, id) on delete set null (payer_id);
create index invoices_payer_idx on invoices (org_id, payer_id, created_at desc) where payer_id is not null;

-- Who signed for the child in person_id. What a guardian signed stops counting once the child is of age, who then
-- signs the same text again: hence one signature of each kind.
alter table signatures
  add column guardian_id uuid,
  add foreign key (org_id, guardian_id) references people (org_id, id) on delete set null (guardian_id),
  add column by_guardian boolean not null default false,
  drop constraint signatures_document_id_version_person_id_key,
  add unique (document_id, version, person_id, by_guardian);

-- One sign-in shows the codes of the member and of each child they act for.
alter table checkin_credentials
  drop constraint checkin_credentials_org_id_session_id_key,
  add unique (org_id, session_id, person_id);
-- The code a guardian showed for a child ends with their being its guardian.
grant delete on checkin_credentials to openjim_app;
