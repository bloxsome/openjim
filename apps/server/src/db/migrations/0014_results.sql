-- What members did: results, lifts done elsewhere, and how each person wants to appear.

create table results (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs (id) on delete cascade,
  part_id      uuid not null,
  person_id    uuid not null,
  -- Made by the client, so that a repeated request does not log twice.
  request_id   uuid not null,
  scoring      text not null,
  level_id     uuid,
  session_id   uuid,
  -- Null on a timed part means the cap ran out.
  time_ms      integer check (time_ms > 0),
  reps_left    integer check (reps_left > 0),
  rounds       integer check (rounds >= 0),
  reps         integer check (reps >= 0),
  distance_mm  bigint check (distance_mm > 0),
  distance_unit text check (distance_unit in ('m', 'km', 'mi', 'ft', 'in', 'cm')),
  calories     integer check (calories >= 0),
  passed       boolean,
  note         text,
  -- Seen only by the member and by coaches who may log results.
  private      boolean not null default false,
  logged_by    uuid references users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  unique (org_id, part_id, person_id),
  foreign key (org_id, part_id, scoring) references workout_parts (org_id, id, scoring),
  foreign key (org_id, part_id, level_id) references workout_part_levels (org_id, part_id, level_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, session_id) references class_sessions (org_id, id) on delete set null (session_id),
  check (scoring <> 'none'),
  check (scoring = 'time' or time_ms is null),
  check (reps_left is null or (scoring = 'time' and time_ms is null)),
  check ((scoring = 'rounds_reps') = (rounds is not null)),
  check ((scoring in ('rounds_reps', 'reps')) = (reps is not null)),
  check ((scoring = 'distance') = (distance_mm is not null)),
  check ((distance_mm is null) = (distance_unit is null)),
  check ((scoring = 'calories') = (calories is not null)),
  check ((scoring = 'pass_fail') = (passed is not null))
);
create index results_person_idx on results (org_id, person_id);

-- The sets of a load result.
create table result_sets (
  org_id    uuid not null references orgs (id) on delete cascade,
  result_id uuid not null,
  position  integer not null,
  reps      integer not null check (reps > 0),
  grams     integer not null check (grams > 0),
  unit      text not null check (unit in ('lb', 'kg')),
  primary key (result_id, position),
  foreign key (org_id, result_id) references results (org_id, id) on delete cascade
);

-- Lifts a member adds by hand: done elsewhere, or before the gym used OpenJim.
create table manual_lifts (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs (id) on delete cascade,
  person_id    uuid not null,
  request_id   uuid not null,
  movement_id  uuid not null,
  reps         integer not null check (reps > 0),
  grams        integer not null check (grams > 0),
  unit         text not null check (unit in ('lb', 'kg')),
  performed_on date not null,
  created_at   timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, request_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, movement_id) references movements (org_id, id)
);
create index manual_lifts_person_idx on manual_lifts (org_id, person_id, movement_id);

-- Null = as the gym has set it.
create table training_preferences (
  org_id               uuid not null references orgs (id) on delete cascade,
  person_id            uuid not null,
  load_unit            text check (load_unit in ('lb', 'kg')),
  show_on_leaderboards boolean,
  primary key (org_id, person_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);

-- Groups a gym filters its leaderboards by, such as age groups. Only members put
-- themselves in one, which is also how they agree to be listed under it.
create table divisions (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  position   integer not null,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);
create table person_divisions (
  org_id      uuid not null references orgs (id) on delete cascade,
  person_id   uuid not null,
  division_id uuid not null,
  primary key (org_id, person_id, division_id),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, division_id) references divisions (org_id, id) on delete cascade
);
create index person_divisions_division_idx on person_divisions (org_id, division_id);

do $$
declare t text;
begin
  foreach t in array array['results', 'result_sets', 'manual_lifts', 'training_preferences', 'divisions', 'person_divisions'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to openjim_app', t);
  end loop;
end $$;

-- Existing gyms: the default Admin and Coach roles program workouts and log results.
update roles set permissions = permissions || array['workout.manage', 'result.manage']
  where not is_owner
    and ((name = 'Admin' and 'org.update' = any (permissions)) or (name = 'Coach' and 'attendance.manage' = any (permissions)));
