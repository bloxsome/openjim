-- Whom a message is about when it is for somebody else: a notice to staff, or a receipt for whoever paid. Names cannot tell
-- that, as two people can have the same one. Unknown for messages from before, and for one that is about several people.
alter table messages add column about_person_id uuid,
  add foreign key (org_id, about_person_id) references people (org_id, id) on delete set null (about_person_id);
create index messages_about_person_idx on messages (org_id, about_person_id) where about_person_id is not null;
