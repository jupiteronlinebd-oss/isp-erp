-- Optional Unicode customer name. Existing names and customer rows are unchanged.
ALTER TABLE customers ADD COLUMN name_bn TEXT;
