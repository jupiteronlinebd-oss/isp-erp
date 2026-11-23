# JupiterBD white-label settings

This is the storage and publication design for the existing React 19, React Router 7, Vite and Cloudflare Workers application. The SQL targets one ISP per existing ERP database and deployment. An ISP that buys its own installation receives its own D1 database, KV key prefix and R2 access boundary. Sharing one business database among independent ISPs would also require tenant scoping of customers, invoices, staff, sessions and all business queries.

## Files

| File | Purpose |
| --- | --- |
| `d1.sql` | Additive D1 tables, referential integrity, publication guards, audit and transfer jobs |
| `settings.schema.json` | Draft 2020-12 contract for a complete configuration document |
| `kv.schema.json` | Versioned KV cache envelope. Register the settings schema by its URN before validating |
| `jupiter-defaults.json` | Example starting document using the JupiterBD logo and existing ERP layouts |

## Storage map

| Module | Persisted configuration and behavior |
| --- | --- |
| Branding and typography | `branding` holds company identity and image modes. `theme.typography` controls family, size and weight independently for body, headings, tables and card numbers. Uploads use private R2 objects and D1 asset IDs. The built-in logo is available before the first upload. |
| Cards | `widgets[]` holds stable page and renderer keys, bilingual labels, visibility, three responsive grid spans and per-card paint. Array order is drag-and-drop order. A card can be placed on any registered page with a widget slot. |
| Navigation | `navigation.items[].children[]` supports nesting, moving, grouping, hiding and bilingual renaming. The layout also supports top navigation, mini mode, fixed or collapsible sidebars and independent appearance. Routes and icons resolve against application registries. |
| Theme | `theme.presets[]` stores day/night color tokens, active preset and global card styling. `appearanceOverrides[]` targets stable controls in a named page and mode. Existing per-user mode preferences override the organization's initial mode. |
| Roles | Existing `roles`, `permissions`, `role_permissions`, `staff_role_assignments` and `hrm_staff_permission_overrides` continue to identify effective privileges. `erp_ui_capabilities` maps a resource and verb to a distinct permission. Server route and record scope are also enforced. |
| Forms and tables | `forms[].sections[].fields[]` defines required flags, options, validation, placement, width and visibility. `tables[]` defines columns, row density and page size. Custom values have entity and field foreign keys. Native fields continue using the business tables and their existing server validators. |
| Documents | One `documents[]` entry per invoice or receipt sets paper, logo, address, signature, bilingual notes and payment instructions. A4, A5 and thermal 80 mm are supported by the schema. The renderer keeps the stored invoice/receipt number, payment history and balance calculation. |
| System | D1 tracks immutable UI revisions, draft versions, audit records, transfer jobs and checkpoints. R2 holds export files and manifests. Existing D1 backup settings, backup run history and recovery controls continue to apply. |

### Existing records and default behavior

`baseTheme: "jupiter-v1"` resolves to the current ERP catalog. On adoption, create an initial effective snapshot from the existing appearance, dashboard, form, list and invoice settings. Preserve all staff permissions and data IDs. Empty collections in the supplied starting document inherit the base catalog. For a reordered group, serialize the entire effective order of that group. Omitted built-ins inherit their catalog defaults. Explicit `visible:false` hides a built-in. Removing a new custom menu or widget deletes its override. A pure UI reset keeps populated custom fields registered but hidden and copies their choice keys so old values remain readable. It clears presentation overrides and leaves business data and permission grants intact.

Billing field values attach to `invoices.id`. Expense field values attach to expense entries in the current `pop_funding` register. The standalone Expense module is a placeholder in this checkout. A future standalone expense form needs its own record adapter. For legacy customer custom fields already stored in `customers.custom_form_data`, use their existing IDs and adapter or backfill verified values transactionally before switching reads. While both stores exist, check both for populated fields before editing a type or deleting a definition.

### Client links and financial history

Business adapters register the stable menu keys and choice keys that own customer records in `erp_ui_record_links`. Backfill these links from existing records before enabling the builder. Once a link exists, every published revision, including reset and import, must retain the definition. Use a hidden entry when the operator wants it off the screen. For a choice already in use, retain its stable key and disable it for new entries. Link maintenance belongs to the business adapter and requires its record permission. A settings editor has no endpoint to clear data links. Use the same foreign keys and archive procedures whether the user clicks a button or calls the API.

Existing payment-entry permissions apply to cash, bKash, Nagad, gateways and other methods alike. Viewing or entering a bill grants no edit/delete capability. Monetary changes to pending payments require `payments.entry.edit`. Receiver changes, discount and backdating use their own grants. For posted payments use the authorized correction or reversal process with an audit trail. Customer and invoice archival uses the existing request and independent approval workflow. Migration `0152_protect_client_billing_history.sql` adds database guards for physical deletion of payment rows, customers with invoice/payment/device history, invoices with payments, and referenced options and packages.

## Implementation sequence

1. **Initialize storage.** Apply `d1.sql` to a migrated local D1 copy. Validate the defaults against the settings schema. Use the current `DB` and `CACHE` bindings. Use a private `BRAND_ASSETS` R2 binding for uploads and the existing `BACKUPS` binding for protected export objects. Resolve the built-in assets from the application. R2 objects for a replacement upload get fresh keys. Unlinking the current logo changes the next revision. Keep referenced objects for historical revisions and recoverable drafts.
2. **Build the UI catalog.** Register approved route, icon, widget, data source, action and field adapters in code with stable keys and existing route permissions. Form and table extensions only bind registered entities. For example, the three actions `view`, `export` and `print` on an invoice are three separate grants. A new menu can point to an existing route or a configured page composed of registered sections and widgets. A new financial operation needs a business handler.
3. **Serve and authorize settings.** An authenticated `GET /api/ui-settings` loads the D1 revision ID. Read `ui:v1:<installation>:r:<revision>` from KV or rebuild it from D1. The envelope holds `schemaVersion`, `revision`, a SHA-256 of the exact stored UTF-8 JSON and the parsed `config`. Cache the shared snapshot before role filtering. Filter resource visibility per request and apply field-level read permissions before serialization. Return private/no-store HTTP responses to staff. Serve a separate public projection for the login brand and the relevant public invoice template. Never send the complete admin configuration to a public login or invoice reader.
4. **Connect the live editor.** Initialize controls from GET, retain `baseRevision`, then apply draft CSS variables only to the preview root. Map numeric sizes to px, validated hex values to colors and shadow IDs to predefined CSS. Keep separate upload states for unchanged, replace and remove. A logo edit first submits image bytes to an authorized multipart upload endpoint. Validate actual image format and dimensions, issue a generated object key, then store the new asset ID in the draft. The submitted Vanilla JS example can consume this API just as a React form can. A failed HTTP status must keep the draft and display the server error.
5. **Validate and publish.** For `POST /api/ui-settings/publish`, use the existing ERP staff session, same-origin check and `ui.publish` permission. Restrict sensitive Settings and role grants to explicitly authorized staff, including a super-admin-only rule if that is the installation policy. Require JSON and a bounded body. Compile the JSON Schema once during build into a standalone validator if runtime dynamic-code generation is unavailable. Validate scoped uniqueness of IDs, resolved references, asset purpose, input defaults, choice IDs, minimum/maximum, active preset, allowed fonts and navigation depth. Preserve every stored choice ID still in use. For hidden required fields ensure a valid server default or an independent system value. Reject route URLs, SQL, executable templates or CSS expressions entered where a registry key is expected.
6. **Write atomically.** Include a unique request ID, base revision and operation with every mutation. A repeat of the same request ID is successful only when actor, operation, parent and normalized payload match the prior operation. In one D1 batch, register any new stable field keys and resource permissions, then insert the revision. The database compares the parent, checks retained field data, pins assets, advances the pointer and appends the audit record. Return 409 on a stale base. Return the committed revision. A failed KV write can retry by revision because the published D1 pointer and document already agree.
7. **Implement permission-aware controls.** Menu and card editors operate on the draft arrays. The role matrix edits actual permission grants through the existing role-management service. Demand both the resource grant and its underlying business permission at the API. Protect super-admin and role-management privileges against self-escalation. Publish newly added sensitive actions with no automatic grants. A staff member may see an invoice and still lack print or export permission. Browser printing of content that a user can already see cannot be absolutely prevented by an application.
8. **Print, move and recover data.** Render the stored document settings with print CSS, including `@page` for A4 and an 80 mm content layout with printer-selected roll length for thermal output. An R2 signature is an authorized signatory image, displayed only on selected documents. Use `erp_ui_transfer_jobs` for JSON/XLSX exports and imports. Distinguish UI import from business-data import. Full backup/restore requires backup privileges as well as the existing recovery workflow. A spreadsheet is a business-data exchange format. For round-trip restoration, also supply a versioned manifest, stable IDs, explicit types, related rows, R2 object checksums and attachment inventory. Keep secrets, sessions and credential material outside ordinary spreadsheets. Preserve spreadsheet strings literally when exporting user-entered text. Validate the import into staging, plan FK order, then apply idempotent batches with checkpoints, audit and a validated restore point. Selecting Reset UI publishes a new default revision through the same guard. Existing customer records, billing, staff and attachments stay available.

### Worker write boundary

The following is the D1 commit after current-session authorization, role checks, schema validation and lookup of stable IDs. The repository uses Worker `fetch` and React Router loaders/actions. A Pages Functions `onRequest` adapter can call the same service.

```ts
const save = env.DB.prepare(
  "INSERT INTO erp_ui_revisions(parent_id,request_id,operation,actor_id,config_json) VALUES(?,?,?,?,?) RETURNING id"
).bind(baseRevision, requestId, operation, actor.staffId, JSON.stringify(config))

const results = await env.DB.batch([...newFieldStatements, ...resourceStatements, save])
const published = results[results.length - 1].results[0] as { id: number }
return Response.json({ revision: published.id }, {
  headers: { "Cache-Control": "private, no-store" }
})
```

The proposed `save_menu`, `delete_menu`, `save_card` and `delete_card` commands edit a validated draft and go through that commit. Dragging a card changes its array position and width, and publishing writes both together. Retain the existing session login and password verifier. Comparing a submitted password directly with a column named `password_hash` is incorrect. Enforce authorization on each mutation even when the browser hides the button. Use same-origin requests for the ERP admin interface.

Cloudflare documents [D1 batches and queries](https://developers.cloudflare.com/d1/worker-api/d1-database/), [KV visibility and consistency](https://developers.cloudflare.com/kv/concepts/how-kv-works/) and [R2 object consistency](https://developers.cloudflare.com/r2/reference/consistency/).

