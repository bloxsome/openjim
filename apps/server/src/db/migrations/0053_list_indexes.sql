-- The stock ledger is read a page at a time, latest first, and only grows. Without this, each page sorts all of it.
create index stock_movements_time_idx on stock_movements (org_id, created_at);
-- The billing page asks each time whether money came in for an invoice after it was called off. Those are few among all there ever were.
create index invoices_called_off_idx on invoices (org_id, created_at) where status in ('void', 'uncollectible');
