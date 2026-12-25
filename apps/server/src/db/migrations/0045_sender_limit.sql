-- What a gym sent through the server's own sender in the last day, for the limit on it.
create index messages_shared_sender_idx on messages (org_id, channel, claimed_at) where sender_org_id is null and provider is not null;
