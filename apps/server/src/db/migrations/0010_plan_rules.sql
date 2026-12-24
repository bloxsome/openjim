-- What a plan admits to. A class has a type ("Yoga", "Kids"), and a plan covers
-- every class or only chosen types. Existing plans keep covering everything.

create table class_types (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  -- An inactive type stays on the classes and plans that have it but can no longer be chosen.
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);
create unique index class_types_name_key on class_types (org_id, lower(name)) where active;

-- Null = a class without a type: only plans that cover every class admit to it.
alter table class_series add column class_type_id uuid;
alter table class_series add foreign key (org_id, class_type_id) references class_types (org_id, id);
alter table class_sessions add column class_type_id uuid;
alter table class_sessions add foreign key (org_id, class_type_id) references class_types (org_id, id);

alter table plans add column all_classes boolean not null default true;
-- A visit without a class. It has no type, so each plan says whether it is included.
alter table plans add column open_gym boolean not null default true;

-- The class types a plan covers when all_classes is false.
create table plan_class_types (
  org_id        uuid not null references orgs (id) on delete cascade,
  plan_id       uuid not null,
  class_type_id uuid not null,
  primary key (plan_id, class_type_id),
  foreign key (org_id, plan_id) references plans (org_id, id) on delete cascade,
  foreign key (org_id, class_type_id) references class_types (org_id, id)
);

do $$
declare t text;
begin
  foreach t in array array['class_types', 'plan_class_types'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;

grant select, insert, update on class_types to openjim_app;
grant select, insert, delete on plan_class_types to openjim_app;
