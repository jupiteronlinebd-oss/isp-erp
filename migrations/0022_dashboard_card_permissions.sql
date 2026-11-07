-- Dashboard card visibility permissions for staff roles.
INSERT OR IGNORE INTO permissions (permission_key,module,action,description) VALUES
('dashboard.cards.total_client.view','dashboard','total_client.view','Show Total Client dashboard card'),
('dashboard.cards.running_clients.view','dashboard','running_clients.view','Show Running Clients dashboard card'),
('dashboard.cards.inactive_clients.view','dashboard','inactive_clients.view','Show Inactive Clients dashboard card'),
('dashboard.cards.waiver_clients.view','dashboard','waiver_clients.view','Show Waiver Clients dashboard card'),
('dashboard.cards.new_client.view','dashboard','new_client.view','Show New Client dashboard card'),
('dashboard.cards.renewed_clients.view','dashboard','renewed_clients.view','Show Renewed Clients dashboard card'),
('dashboard.cards.deactivated_clients.view','dashboard','deactivated_clients.view','Show Deactivated Clients dashboard card'),
('dashboard.cards.left_clients.view','dashboard','left_clients.view','Show Left Clients dashboard card'),
('dashboard.cards.billing_clients.view','dashboard','billing_clients.view','Show Billing Clients dashboard card'),
('dashboard.cards.paid_clients.view','dashboard','paid_clients.view','Show Paid Clients dashboard card'),
('dashboard.cards.partially_paid.view','dashboard','partially_paid.view','Show Partially Paid dashboard card'),
('dashboard.cards.unpaid_clients.view','dashboard','unpaid_clients.view','Show Unpaid Clients dashboard card'),
('dashboard.cards.online_devices.view','dashboard','online_devices.view','Show Online Clients dashboard card'),
('dashboard.cards.blocked_clients.view','dashboard','blocked_clients.view','Show Blocked Clients dashboard card'),
('dashboard.cards.bill_date_expire.view','dashboard','bill_date_expire.view','Show Bill Date Expire dashboard card'),
('dashboard.cards.unpaid_extension.view','dashboard','unpaid_extension.view','Show Unpaid Extension dashboard card'),
('dashboard.cards.total_pop.view','dashboard','total_pop.view','Show Total POP dashboard card'),
('dashboard.cards.total_pop_clients.view','dashboard','total_pop_clients.view','Show Total POP Clients dashboard card'),
('dashboard.cards.enabled_pop_clients.view','dashboard','enabled_pop_clients.view','Show Enabled POP Clients dashboard card'),
('dashboard.cards.disabled_pop_clients.view','dashboard','disabled_pop_clients.view','Show Disabled POP Clients dashboard card');
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT r.id,p.id,1 FROM roles r CROSS JOIN permissions p
WHERE r.role_key IN ('admin','super_admin') AND p.module='dashboard';