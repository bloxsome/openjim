-- Members can change their own plan, where the gym lets them.

-- 'renewal' is when they renew, 'now' is that or at once.
alter table billing_settings add column member_plan_changes text not null default 'off' check (member_plan_changes in ('off', 'renewal', 'now'));

-- Which plans they may change to. None until the gym says so.
alter table plans add column members_may_choose boolean not null default false;

alter table plan_switches add column by_member boolean not null default false;
-- A change by a member adds these credits to those that are left, which can take some away. One by staff replaces what is left.
alter table plan_switches drop constraint plan_switches_credits_check;
alter table plan_switches add constraint plan_switches_credits_check check (credits >= 0 or by_member);
