# BolStock data model

Nine tables. Each one is a JSON array file today (`src/stubs/<table>.json`, accessed through
`JsonRepository`) and has matching PostgreSQL DDL in [`db/schema.sql`](../db/schema.sql). **The stubs
are the source of truth until we migrate**: keep the stub keys, the DDL columns and this page identical.

`staff_users`, `customers` and `inventory` **already exist in PostgreSQL**. Their columns must not
change: anything else the app needs about them is derived in code (see
[What is computed, not stored](#what-is-computed-not-stored)).

## Conventions

- **snake_case everywhere**: columns, stub keys, API request bodies, API responses, voice tool
  `data`, metrics `meta`, logs. Stub file name = table name.
- **ids**: `uuid` from `crypto.randomUUID()` for every table except `inventory`, which is keyed by
  `sku`. Human document numbers are separate columns: `invoice_number` `INV/2026-27/0001` and
  `po_number` `PO/2026-27/0001`, numbered per Indian financial year (April to March, IST), allocated
  inside the repository lock.
- **Money and percentages** are numeric-as-text with exactly two decimals (`"1200.00"`, `"5.00"`),
  in storage and in API output, the way the PostgreSQL driver returns `numeric`. All arithmetic runs
  in integer paise (`src/utils/money.js`: `toPaise`, `paiseToText`, `toMoneyText`, `isMoneyInput`,
  `gstPaise`). API inputs may send a number or a numeric string with at most two decimals.
- **Integers** (`qty_*`, `reorder_level`, `line_no`, `qty`) are JSON numbers.
- **Timestamps** (`created_at`, `updated_at`, `finalized_at`) are ISO 8601 UTC strings
  (`2026-12-19T07:14:50.216Z`). `expiry_date` is a date (`"2027-06-30"`) or null.
- **Multi-table writes** use `withLocks`: draft = `invoices` + `invoice_items`; finalize =
  `invoices` + `invoice_items` (read) + `inventory` + `stock_movements`; PO = `purchase_orders` +
  `purchase_order_items`. Child rows are flushed before their parent, so a lock-free reader that sees
  an invoice or PO always finds its lines.
- **API shape**: an invoice or PO in a response carries its lines as `items` (sorted by `line_no`),
  assembled from the line table; `items` is never stored on the parent row.

## staff_users (existing table)

| column | type | meaning |
| --- | --- | --- |
| `id` | uuid | primary key |
| `phone` | text | E.164 (`+919876543210`). Login and caller identification match its last 10 digits |
| `name` | text | spoken to the caller as `caller_name` |
| `role` | text | `owner`, `floor_staff` or `accountant` |
| `pin_hash` | text | bcrypt hash of the 4 to 6 digit login PIN. Never returned by the API |
| `warehouse_name` | text | |
| `created_at` | timestamptz | |

Computed: `permissions` = `ROLE_PERMISSIONS[role]` (`src/config/constants.js`), added to API profiles
and the JWT. There is no active flag: every row can log in.

Dev only: on boot (and `npm run seed`), a row whose `pin_hash` is empty or not a real bcrypt hash
gets a hashed demo PIN: the digits of a `$2b$10$demoHash1234` placeholder (so PIN `1234`), otherwise
`DEMO_PIN`. Disabled when `NODE_ENV=production`.

## customers (existing table)

| column | type | meaning |
| --- | --- | --- |
| `id` | uuid | primary key |
| `name` | text | matched by voice (exact, then fuzzy) |
| `phone` | text | |
| `email` | text | |
| `gstin` | text | 15 characters. The first 2 digits are the GST state code |
| `address` | text | printed on the invoice |
| `overdue_balance` | numeric(12,2) | > 0 adds a warning to new drafts |
| `created_at` | timestamptz | |

Computed: the customer's **state** = `stateCodeFromGstin(gstin)` with the name from `STATE_CODES`.

## inventory (existing table)

| column | type | meaning |
| --- | --- | --- |
| `sku` | text | primary key (matched case-insensitively) |
| `item_name` | text | |
| `category` | text | also selects the HSN code |
| `qty_available` | integer | physical stock. INWARD adds, DAMAGE and invoice finalize subtract |
| `qty_reserved` | integer | stock promised elsewhere. Maintained outside this API: read, never changed |
| `reorder_level` | integer | |
| `unit` | text | as written on the register (`bags`, `tins`, `cartons`) |
| `rack_location` | text | changed by TRANSFER |
| `unit_price` | numeric(12,2) | selling price before GST |
| `gst_percent` | numeric(5,2) | 0, 5, 12, 18 or 28 on create |
| `expiry_date` | date, null | |
| `updated_at` | timestamptz | |

Computed in every inventory response: `qty_sellable` = max(`qty_available` − `qty_reserved`, 0),
`is_low_stock` = `qty_available` <= `reorder_level`, `is_expiring_soon` (within 30 IST days or
already expired), `days_to_expiry`, `hsn_code`.

## invoices

| column | type | meaning |
| --- | --- | --- |
| `id` | uuid | primary key |
| `invoice_number` | text | `INV/2026-27/0001`, unique |
| `status` | text | `DRAFT` or `FINAL` |
| `customer_id` | uuid | → customers |
| `customer_name`, `customer_gstin` | text | snapshot at draft time |
| `place_of_supply` | text | 2-digit state code (`"27"`), from the customer's GSTIN |
| `subtotal`, `cgst`, `sgst`, `igst`, `gst_total`, `total` | numeric(12,2) | intra-state (place of supply = warehouse state 27): CGST + SGST halves, an odd paisa goes to CGST; otherwise IGST |
| `warnings` | text[] | e.g. overdue balance, assumed place of supply |
| `created_by` | uuid | → staff_users |
| `created_at` | timestamptz | |
| `finalized_by` | uuid, null | → staff_users |
| `finalized_at` | timestamptz, null | |

## invoice_items

| column | type | meaning |
| --- | --- | --- |
| `id` | uuid | primary key |
| `invoice_id` | uuid | → invoices |
| `line_no` | integer | from 1 |
| `sku`, `item_name` | text | snapshot |
| `hsn_code` | text, null | snapshot of the derived HSN code at draft time (PDF prints `-` when null) |
| `qty` | integer | |
| `unit_price`, `gst_percent` | numeric | snapshot |
| `line_subtotal`, `line_gst`, `line_total` | numeric(12,2) | `qty × unit_price`, GST rounded half-up to the paisa, sum |

## stock_movements

| column | type | meaning |
| --- | --- | --- |
| `id` | uuid | primary key |
| `type` | text | `INWARD`, `DAMAGE`, `TRANSFER`, `SALE` (SALE only from invoice finalize) |
| `sku` | text | → inventory |
| `qty` | integer | TRANSFER records the whole `qty_available` that moved |
| `from_location`, `to_location` | text, null | racks |
| `reason` | text, null | required for DAMAGE |
| `reference` | text, null | GRN number, or the `invoice_number` for SALE |
| `performed_by` | uuid | → staff_users |
| `source` | text | `api` or `voice` |
| `created_at` | timestamptz | |

## purchase_orders

| column | type | meaning |
| --- | --- | --- |
| `id` | uuid | primary key |
| `po_number` | text | `PO/2026-27/0001`, unique |
| `supplier_name` | text | required on create |
| `supplier_phone` | text, null | E.164; outbound `supplier_delivery_check` calls find OPEN POs by it |
| `total` | numeric(12,2) | sum of the lines |
| `status` | text | `OPEN` |
| `notes` | text, null | |
| `created_by` | uuid | → staff_users |
| `created_at` | timestamptz | |

## purchase_order_items

| column | type | meaning |
| --- | --- | --- |
| `id` | uuid | primary key |
| `purchase_order_id` | uuid | → purchase_orders |
| `line_no` | integer | from 1 |
| `sku`, `item_name` | text | snapshot |
| `qty` | integer | default `max(2 × reorder_level − qty_available, 1)` |
| `unit_price`, `line_total` | numeric(12,2) | default price = inventory `unit_price` |

## metrics_logs

| column | type | meaning |
| --- | --- | --- |
| `id` | uuid | primary key |
| `kind` | text | `http`, `tool` or `webhook` |
| `method`, `endpoint`, `status_code` | | HTTP requests (`endpoint` uses `:param` patterns) |
| `latency_ms` | number | |
| `user_id` | uuid, null | JWT user or resolved voice caller |
| `caller_phone` | text, null | last 10 digits |
| `action` | text, null | tool name (`check_inventory`, ...), `outbound_alert`, `post_call`, `pre_call` |
| `success` | boolean | |
| `meta` | jsonb | snake_case keys, e.g. `execution_id`, `status`, `status_history`, `total_cost_cents`, `transcript`, `transcript_truncated`, `custom_fields`, `delivery_count` |
| `created_at` | timestamptz | |

The app keeps the newest 5000 rows. A Bolna execution webhook has **one** `post_call` row per
`meta.execution_id`, updated in place on every status delivery (keeping its `id` and `created_at`).

## What is computed, not stored

| value | where | rule |
| --- | --- | --- |
| `permissions` | `ROLE_PERMISSIONS` in `src/config/constants.js` | from `staff_users.role`: owner = all; floor_staff = inventory:read + stock:inward/damage/transfer; accountant = inventory:read, invoice:draft, metrics:read |
| `qty_sellable` | `qtySellable()` in `src/models/inventory.model.js` | `max(qty_available − qty_reserved, 0)`. Draft and finalize stock checks use it |
| `is_low_stock` | `isLowStock()` | `qty_available <= reorder_level` (reserved stock does not count) |
| `hsn_code` | `hsnFor()` in `src/utils/gst.js` | `HSN_BY_SKU[sku]`, else `HSN_BY_CATEGORY[category]` (case-insensitive), else null |
| customer state / place of supply | `stateCodeFromGstin()`, `placeOfSupplyFor()` | first 2 digits of a valid GSTIN, named via `STATE_CODES`. No valid GSTIN: warehouse state (intra-state) plus an invoice warning |

## How the old features map onto this schema

The old stubs had camelCase keys, `USR-0001`-style ids and extra columns on the existing tables.
Those columns were not added to the database; instead:

| old field | now |
| --- | --- |
| `users.json` (email + password, `permissions[]`, `active`, `contact_number`) | `staff_users`: login by `phone` + PIN, permissions from role, no active flag, `phone` is the caller number |
| `inventory.hsnCode` | `HSN_BY_CATEGORY` / `HSN_BY_SKU` in constants, snapshotted onto `invoice_items.hsn_code` |
| `inventory.gstRate` | `inventory.gst_percent` (numeric text) |
| `inventory.supplierName` / `supplierPhone` | the supplier is given when creating a PO (`supplier_name`, `supplier_phone`); one PO per request, no per-supplier split |
| `customers.state` / `stateCode` | derived from `customers.gstin` |
| `customers.creditLimit` | dropped |
| `invoices.items[]` | `invoice_items` rows, returned as `items` |
| `purchase_orders.items[]` | `purchase_order_items` rows, returned as `items` |
| `stock_movements.itemName` | dropped (join on `sku`) |
| `metrics_logs.timestamp` | `created_at` |
| money as JSON numbers | numeric text with two decimals |
