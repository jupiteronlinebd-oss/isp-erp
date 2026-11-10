# Connection control and billing acceptance criteria

- Connection ON/OFF must not update customer lifecycle status, invoices, balances, or monthly charge.
- Client List and Billing List: render connection toggle inside MikroTik Status / Last Seen column, not Action or Billing Details.
- Client Profile and Client Edit: same connection control, no duplicate control within a view.
- Authorized staff only; record actor, desired state, and audit event for every change.
- If router unavailable, persist desired state with pending sync; retry on reconnect, guard against stale versions and duplicate actions.
- A successful router sync must report actual applied state; failure must not falsely show synced.
- Customer Active/Inactive is separate: inactive prevents new invoices, but historical invoices/payments/balances remain intact.
- Billing List: Pay opens in-page Bill Receive form prefilled for selected customer; submit enters existing collection approval workflow, not immediately Paid.
- Partial payment retains Due and Pay action; fully approved settlement displays green Paid.
- Preserve responsive mobile table and existing MikroTik telemetry; run migration, authorization, regression and build tests before merging or deploying.
