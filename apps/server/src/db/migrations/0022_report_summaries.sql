-- Staff who want the main figures by email, each for themselves. What it shows
-- depends on what their role may see when it is sent.
create table report_summaries (
  org_id       uuid not null references orgs (id) on delete cascade,
  user_id      uuid not null,
  frequency    text not null check (frequency in ('weekly', 'monthly')),
  -- The last day of the latest week or month that has been dealt with.
  covered_to   date not null,
  primary key (org_id, user_id),
  foreign key (org_id, user_id) references org_members (org_id, user_id) on delete cascade
);

alter table report_summaries enable row level security;
create policy tenant on report_summaries to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id());
grant select, insert, update, delete on report_summaries to openjim_app;
