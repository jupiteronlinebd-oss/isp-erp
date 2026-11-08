-- Grant dashboard card visibility to operational roles only when the role
-- already has the matching module read permission. Existing custom card
-- permissions remain independently configurable by administrators.
INSERT OR IGNORE INTO role_permissions(role_id,permission_id,allowed)
SELECT DISTINCT rp.role_id, card.id, 1
FROM role_permissions rp
JOIN permissions source ON source.id=rp.permission_id AND rp.allowed=1
JOIN permissions card ON (
  (source.permission_key='customers.view' AND card.permission_key IN (
    'dashboard.cards.total_client.view',
    'dashboard.cards.running_clients.view',
    'dashboard.cards.inactive_clients.view',
    'dashboard.cards.waiver_clients.view',
    'dashboard.cards.new_client.view',
    'dashboard.cards.deactivated_clients.view',
    'dashboard.cards.left_clients.view',
    'dashboard.cards.blocked_clients.view'
  ))
  OR (source.permission_key IN ('billing.view','payments.view') AND card.permission_key IN (
    'dashboard.cards.renewed_clients.view',
    'dashboard.cards.billing_clients.view',
    'dashboard.cards.paid_clients.view',
    'dashboard.cards.partially_paid.view',
    'dashboard.cards.unpaid_clients.view',
    'dashboard.cards.bill_date_expire.view',
    'dashboard.cards.unpaid_extension.view'
  ))
  OR (source.permission_key='network.view' AND card.permission_key='dashboard.cards.online_devices.view')
)
WHERE rp.allowed=1
  AND rp.role_id IN (SELECT id FROM roles WHERE role_key NOT IN ('admin','super_admin'));
