-- NULL inherits the installation's client form policy for existing packages.
ALTER TABLE packages ADD COLUMN client_form_mode TEXT CHECK(client_form_mode IN ('selectable','package'));
