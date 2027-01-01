-- The messages report counts a year of messages. With what it counts by in the index, it no longer reads the messages
-- themselves, which carry their whole text. Every change of a message already writes to this index, so this only makes it wider.
create index messages_sent_report_idx on messages (org_id, sent_at)
  include (id, channel, status, template_key, template_id, automation_id, broadcast_id) where sent_at is not null;
drop index messages_sent_idx;
