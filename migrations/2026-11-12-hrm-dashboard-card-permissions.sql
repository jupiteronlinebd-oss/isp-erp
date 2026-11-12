-- Dashboard card visibility can be individually granted/denied inside Employee Profile.
-- Module-level read permission is still required to deliver the underlying data.
INSERT OR IGNORE INTO permissions(permission_key,module,action,description) VALUES
 ('dashboard.cards.total_client.view','dashboard.cards','view','Display Total Client KPI on the signed-in employee dashboard'),
 ('dashboard.cards.running_clients.view','dashboard.cards','view','Display Running Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.inactive_clients.view','dashboard.cards','view','Display Inactive Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.waiver_clients.view','dashboard.cards','view','Display Waiver Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.new_client.view','dashboard.cards','view','Display New Client KPI on the signed-in employee dashboard'),
 ('dashboard.cards.renewed_clients.view','dashboard.cards','view','Display Renewed Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.deactivated_clients.view','dashboard.cards','view','Display Deactivated Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.left_clients.view','dashboard.cards','view','Display Left Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.billing_clients.view','dashboard.cards','view','Display Billing Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.paid_clients.view','dashboard.cards','view','Display Paid Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.partially_paid.view','dashboard.cards','view','Display Partially Paid KPI on the signed-in employee dashboard'),
 ('dashboard.cards.unpaid_clients.view','dashboard.cards','view','Display Unpaid Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.online_devices.view','dashboard.cards','view','Display Online Devices KPI on the signed-in employee dashboard'),
 ('dashboard.cards.blocked_clients.view','dashboard.cards','view','Display Blocked Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.bill_date_expire.view','dashboard.cards','view','Display Bill Date Expire KPI on the signed-in employee dashboard'),
 ('dashboard.cards.unpaid_extension.view','dashboard.cards','view','Display Unpaid Extension KPI on the signed-in employee dashboard'),
 ('dashboard.cards.total_pop.view','dashboard.cards','view','Display Total POP KPI on the signed-in employee dashboard'),
 ('dashboard.cards.total_pop_clients.view','dashboard.cards','view','Display Total POP Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.enabled_pop_clients.view','dashboard.cards','view','Display Enabled POP Clients KPI on the signed-in employee dashboard'),
 ('dashboard.cards.disabled_pop_clients.view','dashboard.cards','view','Display Disabled POP Clients KPI on the signed-in employee dashboard');
