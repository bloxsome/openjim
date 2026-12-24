-- A profile staff created can only be claimed by an account that presents a
-- one-time code staff issued for it. Only the code's hash is stored.
alter table people add column invite_code_hash text;
alter table people add column invite_expires_at timestamptz;
