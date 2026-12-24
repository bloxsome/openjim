-- Changing the payment method of an overdue membership charges it at once. Such a charge is not one of the scheduled
-- retries, and its outcome can come days later, so the payment says why it was made. Null: for any other reason.
alter table payments add column method_changed_by text check (method_changed_by in ('member', 'staff'));
