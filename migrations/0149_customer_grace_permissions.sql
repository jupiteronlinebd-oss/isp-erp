INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
('customers.expiry.extend','customers','extend_expiry','Extend the service expiry of a scoped customer'),
('customers.grace.manage','customers','manage_grace','Set the grace end date of a scoped customer'),
('settings.billing_grace.manage','settings','manage_billing_grace','Change the company default automatic suspension and disconnect grace days');
