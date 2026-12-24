-- Someone who leaves the staff loses their org_members row, and with it every way in. What they
-- did stays: a coach's profile, rates and hours no longer hang on that row, or pay for classes
-- already taught would go with it.

do $$
declare c text;
begin
  select conname into strict c from pg_constraint
    where conrelid = 'coach_profiles'::regclass and contype = 'f' and confrelid = 'org_members'::regclass;
  execute format('alter table coach_profiles drop constraint %I', c);
end $$;
alter table coach_profiles add foreign key (user_id) references users (id) on delete cascade;

-- Their name still belongs on the classes they taught.
drop policy tenant_members on users;
create policy tenant_members on users for select to openjim_app
  using (
    exists (select 1 from org_members m where m.user_id = users.id)
    or exists (select 1 from people p where p.user_id = users.id)
    or exists (select 1 from coach_profiles c where c.user_id = users.id)
  );
