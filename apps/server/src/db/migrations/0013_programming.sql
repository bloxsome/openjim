-- Workout programming: movements, programs, and the workout of a program on a
-- date, made of ordered parts that each say how they are scored.

create table org_training_settings (
  org_id               uuid primary key references orgs (id) on delete cascade,
  -- Unit offered first to members who have not chosen their own.
  load_unit            text not null check (load_unit in ('lb', 'kg')),
  -- For members who have not decided for themselves.
  show_on_leaderboards boolean not null default true,
  -- Whether any result as prescribed ranks above every scaled one.
  levels_first         boolean not null default true,
  updated_at           timestamptz not null default now()
);

create table movements (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references orgs (id) on delete cascade,
  name        text not null,
  category    text not null check (category in ('barbell', 'dumbbell_kettlebell', 'gymnastics', 'cardio', 'accessory')),
  measure     text not null check (measure in ('load', 'reps', 'distance', 'time', 'calories')),
  description text,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  unique (org_id, id)
);
create unique index movements_name_idx on movements (org_id, lower(name));

-- How a part can be done, hardest first. The first is as prescribed.
create table scaling_levels (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  position   integer not null,
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  unique (org_id, id)
);
create index scaling_levels_org_idx on scaling_levels (org_id, position);

create table programs (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references orgs (id) on delete cascade,
  name                text not null,
  description         text,
  -- Whose clock the publish time follows. Null = the gym's first location.
  location_id         uuid,
  -- Members first see a published workout this many days before its date, at this local time.
  publish_days_before integer not null default 1 check (publish_days_before between 0 and 14),
  publish_time        text not null default '20:00' check (publish_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  active              boolean not null default true,
  created_at          timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, location_id) references locations (org_id, id) on delete set null (location_id)
);

-- A named workout that comes back, so that its results can be compared over time.
create table benchmarks (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references orgs (id) on delete cascade,
  name       text not null,
  scoring    text not null check (scoring in ('time', 'rounds_reps', 'load', 'reps', 'distance', 'calories', 'pass_fail')),
  created_at timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, id, scoring)
);
create unique index benchmarks_name_idx on benchmarks (org_id, lower(name));

create table workouts (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references orgs (id) on delete cascade,
  program_id   uuid not null,
  date         date not null,
  title        text not null,
  description  text,
  -- For staff. No member-facing query selects it.
  coach_notes  text,
  status       text not null default 'draft' check (status in ('draft', 'published')),
  -- When members can see it. Theirs to read only once this has passed.
  publish_at   timestamptz,
  -- When workout.published went out, which happens once.
  announced_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, program_id, date),
  foreign key (org_id, program_id) references programs (org_id, id),
  check ((status = 'published') = (publish_at is not null))
);
create index workouts_date_idx on workouts (org_id, date);
create index workouts_unannounced_idx on workouts (publish_at) where status = 'published' and announced_at is null;

create table workout_parts (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references orgs (id) on delete cascade,
  workout_id     uuid not null,
  position       integer not null,
  kind           text not null check (kind in ('warm_up', 'strength', 'skill', 'conditioning', 'cool_down', 'other')),
  title          text not null,
  description    text,
  scoring        text not null check (scoring in ('time', 'rounds_reps', 'load', 'reps', 'distance', 'calories', 'pass_fail', 'none')),
  time_cap_s     integer check (time_cap_s > 0),
  reps_per_round integer check (reps_per_round > 0),
  -- The movement a load result counts as a lift of.
  movement_id    uuid,
  benchmark_id   uuid,
  -- Prescribed sets: [{sets, reps, percent}], percent being of the member's one-rep max.
  prescription   jsonb not null default '[]',
  unique (org_id, id),
  -- What results point at, so that a part cannot change its scoring once somebody has logged one.
  unique (org_id, id, scoring),
  foreign key (org_id, workout_id) references workouts (org_id, id) on delete cascade,
  foreign key (org_id, movement_id) references movements (org_id, id),
  foreign key (org_id, benchmark_id, scoring) references benchmarks (org_id, id, scoring),
  check (time_cap_s is null or scoring = 'time'),
  check (reps_per_round is null or scoring = 'rounds_reps')
);
create index workout_parts_workout_idx on workout_parts (org_id, workout_id, position);
create index workout_parts_movement_idx on workout_parts (org_id, movement_id) where movement_id is not null;
create index workout_parts_benchmark_idx on workout_parts (org_id, benchmark_id) where benchmark_id is not null;

-- The levels a part offers and what each asks for, such as its weights.
create table workout_part_levels (
  org_id      uuid not null references orgs (id) on delete cascade,
  part_id     uuid not null,
  level_id    uuid not null,
  description text,
  primary key (part_id, level_id),
  unique (org_id, part_id, level_id),
  foreign key (org_id, part_id) references workout_parts (org_id, id) on delete cascade,
  foreign key (org_id, level_id) references scaling_levels (org_id, id)
);

-- A recurring class shows the workout of this program on its date.
alter table class_series add column program_id uuid;
alter table class_series add foreign key (org_id, program_id) references programs (org_id, id);

do $$
declare t text;
begin
  foreach t in array array['org_training_settings', 'movements', 'scaling_levels', 'programs', 'benchmarks', 'workouts', 'workout_parts', 'workout_part_levels'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
    execute format('grant select, insert, update, delete on %I to openjim_app', t);
  end loop;
end $$;

-- What every gym starts with. Copied rather than shared, so that a gym can rename
-- or retire any of it. Called here for existing gyms and when one signs up.
create function seed_training(gym uuid) returns void language sql as $$
  insert into org_training_settings (org_id, load_unit)
    select id, case when default_currency = 'USD' then 'lb' else 'kg' end from orgs where id = gym;
  insert into scaling_levels (org_id, name, position) values (gym, 'Rx', 0), (gym, 'Scaled', 1);
  insert into programs (org_id, name) values (gym, 'Group classes');
  insert into movements (org_id, category, measure, name)
    select gym, category, measure, unnest(names) from (values
      ('barbell', 'load', array[
        'Back squat', 'Front squat', 'Overhead squat', 'Box squat', 'Deadlift', 'Sumo deadlift', 'Romanian deadlift', 'Bench press', 'Incline bench press',
        'Shoulder press', 'Push press', 'Push jerk', 'Split jerk', 'Clean', 'Power clean', 'Hang clean', 'Hang power clean', 'Clean and jerk', 'Clean pull',
        'Snatch', 'Power snatch', 'Hang snatch', 'Hang power snatch', 'Snatch balance', 'Snatch pull', 'Thruster', 'Barbell row', 'Barbell lunge', 'Hip thrust',
        'Good morning', 'Sumo deadlift high pull']),
      ('dumbbell_kettlebell', 'load', array[
        'Dumbbell bench press', 'Dumbbell shoulder press', 'Dumbbell row', 'Dumbbell snatch', 'Dumbbell clean and jerk', 'Dumbbell thruster', 'Dumbbell lunge',
        'Goblet squat', 'Kettlebell swing', 'Kettlebell snatch', 'Kettlebell clean', 'Turkish get-up', 'Farmer carry']),
      ('gymnastics', 'load', array['Weighted pull-up', 'Weighted dip']),
      ('gymnastics', 'reps', array[
        'Pull-up', 'Strict pull-up', 'Chest-to-bar pull-up', 'Chin-up', 'Ring row', 'Push-up', 'Handstand push-up', 'Ring dip', 'Bar dip', 'Muscle-up',
        'Bar muscle-up', 'Toes-to-bar', 'Knees-to-elbows', 'Sit-up', 'V-up', 'Air squat', 'Pistol squat', 'Lunge', 'Burpee', 'Box jump', 'Box step-up',
        'Rope climb', 'Wall walk', 'Double-under', 'Single-under']),
      ('gymnastics', 'time', array['Plank hold', 'L-sit', 'Hollow hold', 'Handstand hold', 'Dead hang']),
      ('gymnastics', 'distance', array['Handstand walk', 'Broad jump']),
      ('cardio', 'time', array['Run', 'Row', 'Ski erg', 'Swim']),
      ('cardio', 'calories', array['Bike erg', 'Air bike']),
      ('accessory', 'load', array['Biceps curl', 'Triceps extension', 'Lateral raise', 'Lat pulldown', 'Leg press', 'Calf raise', 'Bulgarian split squat', 'Sled push', 'Sled pull']),
      ('accessory', 'reps', array['Wall ball', 'Medicine ball slam', 'GHD sit-up', 'Back extension', 'Face pull'])
    ) as library (category, measure, names);
$$;

select seed_training(id) from orgs;
