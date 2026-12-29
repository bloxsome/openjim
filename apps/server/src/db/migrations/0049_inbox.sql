-- The inbox: what people write to a gym and what staff answer, one conversation
-- per person whatever the channel.

create table conversations (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references orgs (id) on delete cascade,
  person_id           uuid,
  -- Instead of a person: a number that texted and that nobody at the gym is known by.
  phone               text,
  status              text not null default 'done' check (status in ('open', 'done')),
  assigned_user_id    uuid,
  -- Null until something is written. One without is only somebody's open page, and is not listed.
  last_message_at     timestamptz,
  -- When the first message came in that nobody who may answer has seen. Null = all read.
  unread_since        timestamptz,
  -- The same for answers in the app, which the member reads.
  member_unread_since timestamptz,
  -- Messages past the hourly limit, which are counted and not kept.
  dropped             integer not null default 0,
  -- Whoever knows it can write into the conversation by email. 122 random bits, and short enough for an address.
  reply_token         text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_at          timestamptz not null default now(),
  unique (org_id, id),
  unique (org_id, person_id),
  unique (org_id, phone),
  check ((person_id is null) <> (phone is null)),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade,
  foreign key (org_id, assigned_user_id) references org_members (org_id, user_id) on delete set null (assigned_user_id)
);
create index conversations_list_idx on conversations (org_id, status, last_message_at desc);

create table conversation_messages (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references orgs (id) on delete cascade,
  conversation_id  uuid not null,
  from_gym         boolean not null,
  channel          text not null check (channel in ('email', 'sms', 'app')),
  subject          text,
  -- Plain text. What came in is as hostile as whoever wrote it.
  body             text not null,
  -- The other side's number or email address. Null in the app.
  address          text,
  -- How an email or text of the gym went out, and what became of it.
  message_id       uuid unique references messages (id) on delete cascade,
  author_user_id   uuid references users (id) on delete set null,
  -- Who wrote it in the app: the member, or the guardian of a child.
  author_person_id uuid,
  -- Between the gym and the guardians of a child, who must not find it when they have an account of their own one day.
  for_guardians    boolean not null default false,
  attachments      integer not null default 0,
  note             text,
  request_id       uuid,
  -- Of what was asked for with it: another text with the same id is refused.
  request_hash     text,
  -- Written while the conversation is locked, so that the order is that of the clock.
  created_at       timestamptz not null default clock_timestamp(),
  unique (conversation_id, request_id),
  foreign key (org_id, conversation_id) references conversations (org_id, id) on delete cascade,
  foreign key (org_id, author_person_id) references people (org_id, id) on delete set null (author_person_id)
);
create index conversation_messages_thread_idx on conversation_messages (conversation_id, created_at desc, id desc);

-- Staff said whose number this is. It counts for more than the numbers on profiles.
create table conversation_numbers (
  org_id     uuid not null references orgs (id) on delete cascade,
  phone      text not null,
  person_id  uuid not null,
  by_user_id uuid references users (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (org_id, phone),
  foreign key (org_id, person_id) references people (org_id, id) on delete cascade
);
create index conversation_numbers_person_idx on conversation_numbers (org_id, person_id);

-- Staff who want an email when somebody writes, each for themselves.
create table inbox_notices (
  org_id  uuid not null references orgs (id) on delete cascade,
  user_id uuid not null,
  primary key (org_id, user_id),
  foreign key (org_id, user_id) references org_members (org_id, user_id) on delete cascade
);

-- Off until a gym has somebody who answers: a message that nobody reads is worse than no way to write one.
alter table org_messaging_settings add column member_messages boolean not null default false;
alter table org_messaging_settings add column email_reply_domain text;

-- Whom a number was last texted for, within a gym and, on the server's shared number, between gyms.
create index messages_texts_to_idx on messages (recipient, created_at desc) where channel = 'sms';

-- What a deleted profile must never get again; see 0047_deleted_people.sql. A number can be given to another person later.
create trigger refuse_deleted_person before insert on conversations for each row execute function refuse_deleted_person();
create trigger refuse_deleted_person before insert or update of person_id on conversation_numbers for each row execute function refuse_deleted_person();

do $$
declare t text;
begin
  foreach t in array array['conversations', 'conversation_messages', 'conversation_numbers', 'inbox_notices'] loop
    execute format('alter table %I enable row level security', t);
    execute format('create policy tenant on %I to openjim_app using (org_id = app_org_id()) with check (org_id = app_org_id())', t);
  end loop;
end $$;
grant select, insert, update, delete on conversations, conversation_numbers, inbox_notices to openjim_app;
grant select, insert, update on conversation_messages to openjim_app;

-- What staff wrote to one person so far. The person is in the key, because what is for a child went to a guardian.
-- An email's footer is left out of its text. What has been erased with somebody's account does not come back.
with written as (
  select m.*, split_part(m.idempotency_key, ':', 2) as about from messages m
  where m.org_id is not null and m.idempotency_key ~ '^direct:[0-9a-f-]{36}:' and not m.sensitive and m.recipient <> ''
), started as (
  insert into conversations (org_id, person_id, last_message_at)
  select w.org_id, p.id, max(w.created_at) from written w join people p on p.org_id = w.org_id and p.id::text = w.about where p.deleted_at is null group by w.org_id, p.id
  returning id, org_id, person_id
)
insert into conversation_messages (org_id, conversation_id, from_gym, channel, subject, body, address, message_id, author_user_id, for_guardians, created_at)
select w.org_id, s.id, true, w.channel, w.subject, regexp_replace(w.body_text, '\n\n--\n\n(?!.*\n\n--\n\n).*$', ''), w.recipient, w.id, w.sent_by_user_id, w.person_id <> s.person_id, w.created_at
from written w join started s on s.org_id = w.org_id and s.person_id::text = w.about;

-- Existing gyms: only the default roles that could see and send messages before. Other roles are left as the gym made them.
update roles set permissions = permissions || array['inbox.read', 'inbox.reply']
  where name in ('Admin', 'Front desk') and not is_owner and permissions @> array['message.read', 'message.send'];
