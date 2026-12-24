-- Appointments are told apart from other fees on an invoice, so that reports can
-- say what they bring in.
alter table invoice_lines drop constraint invoice_lines_kind_check;
alter table invoice_lines add constraint invoice_lines_kind_check check (kind in ('plan', 'product', 'appointment', 'fee'));
