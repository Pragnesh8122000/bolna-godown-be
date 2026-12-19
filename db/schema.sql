-- BolStock PostgreSQL schema.
--
-- SOURCE OF TRUTH UNTIL MIGRATION: the JSON stubs in src/stubs/<table>.json. This file is written
-- to be column-for-column identical to them (same names, same order, same meaning). If you change
-- one, change the other.
--
-- Stub <-> SQL type mapping: uuid / text -> JSON string, integer -> JSON number, numeric -> JSON
-- string with two decimals ("1200.00", as the pg driver returns numeric), date -> "YYYY-MM-DD",
-- timestamptz -> ISO 8601 UTC string, text[] -> JSON array of strings, jsonb -> JSON object.
--
-- Values computed in code and NEVER stored: inventory qty_sellable / is_low_stock /
-- is_expiring_soon / days_to_expiry / hsn_code, the customer's state (from the GSTIN), and staff
-- permissions (from role). See docs/data-model.md.

CREATE EXTENSION IF NOT EXISTS pgcrypto; -- gen_random_uuid() (built in from PostgreSQL 13)

-- ============================================================================ existing tables

-- staff_users
-- Mirrors the existing database table. Reconstructed from exported rows; compare with the real DDL before running. Do not change.
CREATE TABLE IF NOT EXISTS staff_users (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  phone          text,                      -- E.164, e.g. +919876543210
  name           text,
  role           text,                      -- owner | floor_staff | accountant
  pin_hash       text,                      -- bcrypt hash of the 4-6 digit login PIN
  warehouse_name text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- customers
-- Mirrors the existing database table. Reconstructed from exported rows; compare with the real DDL before running. Do not change.
CREATE TABLE IF NOT EXISTS customers (
  id              uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text,
  phone           text,
  email           text,
  gstin           text,                     -- first 2 digits = GST state code
  address         text,
  overdue_balance numeric(12,2),
  created_at      timestamptz   NOT NULL DEFAULT now()
);

-- inventory
-- Mirrors the existing database table. Reconstructed from exported rows; compare with the real DDL before running. Do not change.
CREATE TABLE IF NOT EXISTS inventory (
  sku           text          PRIMARY KEY,
  item_name     text,
  category      text,
  qty_available integer,
  qty_reserved  integer,                    -- maintained outside this API; never changed by our code
  reorder_level integer,
  unit          text,
  rack_location text,
  unit_price    numeric(12,2),
  gst_percent   numeric(5,2),
  expiry_date   date,
  updated_at    timestamptz   NOT NULL DEFAULT now()
);

-- ============================================================================ new tables

-- invoices: one row per GST invoice (DRAFT, then FINAL). Lines in invoice_items.
CREATE TABLE IF NOT EXISTS invoices (
  id              uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_number  text          NOT NULL UNIQUE,            -- INV/2026-27/0001 (per financial year)
  status          text          NOT NULL CHECK (status IN ('DRAFT', 'FINAL')),
  customer_id     uuid          NOT NULL REFERENCES customers (id),
  customer_name   text          NOT NULL,                   -- snapshot at draft time
  customer_gstin  text,                                     -- snapshot at draft time
  place_of_supply text          NOT NULL CHECK (place_of_supply ~ '^[0-9]{2}$'), -- GST state code
  subtotal        numeric(12,2) NOT NULL CHECK (subtotal >= 0),
  cgst            numeric(12,2) NOT NULL CHECK (cgst >= 0),
  sgst            numeric(12,2) NOT NULL CHECK (sgst >= 0),
  igst            numeric(12,2) NOT NULL CHECK (igst >= 0),
  gst_total       numeric(12,2) NOT NULL CHECK (gst_total = cgst + sgst + igst),
  total           numeric(12,2) NOT NULL CHECK (total = subtotal + gst_total),
  warnings        text[]        NOT NULL DEFAULT '{}',
  created_by      uuid          REFERENCES staff_users (id),
  created_at      timestamptz   NOT NULL DEFAULT now(),
  finalized_by    uuid          REFERENCES staff_users (id),
  finalized_at    timestamptz,
  CHECK ((status = 'FINAL') = (finalized_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS invoices_customer_id_idx ON invoices (customer_id);

-- invoice_items: priced lines of an invoice (snapshot of the inventory row at draft time).
CREATE TABLE IF NOT EXISTS invoice_items (
  id            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id    uuid          NOT NULL REFERENCES invoices (id) ON DELETE CASCADE,
  line_no       integer       NOT NULL CHECK (line_no >= 1),
  sku           text          NOT NULL REFERENCES inventory (sku),
  item_name     text          NOT NULL,
  hsn_code      text,                                       -- from HSN_BY_SKU / HSN_BY_CATEGORY in code
  qty           integer       NOT NULL CHECK (qty > 0),
  unit_price    numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  gst_percent   numeric(5,2)  NOT NULL CHECK (gst_percent >= 0),
  line_subtotal numeric(12,2) NOT NULL CHECK (line_subtotal >= 0),
  line_gst      numeric(12,2) NOT NULL CHECK (line_gst >= 0),
  line_total    numeric(12,2) NOT NULL CHECK (line_total = line_subtotal + line_gst),
  UNIQUE (invoice_id, line_no)
);

-- stock_movements: append-only stock register.
CREATE TABLE IF NOT EXISTS stock_movements (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  type          text        NOT NULL CHECK (type IN ('INWARD', 'DAMAGE', 'TRANSFER', 'SALE')),
  sku           text        NOT NULL REFERENCES inventory (sku),
  qty           integer     NOT NULL CHECK (qty >= 0),
  from_location text,
  to_location   text,
  reason        text,
  reference     text,                                       -- GRN no., invoice_number for SALE, ...
  performed_by  uuid        REFERENCES staff_users (id),
  source        text        NOT NULL CHECK (source IN ('api', 'voice')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (type <> 'DAMAGE' OR reason IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS stock_movements_sku_created_idx ON stock_movements (sku, created_at DESC);

-- purchase_orders: the supplier lives here (inventory has no supplier columns).
CREATE TABLE IF NOT EXISTS purchase_orders (
  id             uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  po_number      text          NOT NULL UNIQUE,             -- PO/2026-27/0001
  supplier_name  text          NOT NULL,
  supplier_phone text,                                      -- E.164; matched for supplier_delivery_check calls
  total          numeric(12,2) NOT NULL CHECK (total >= 0),
  status         text          NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN')),
  notes          text,
  created_by     uuid          REFERENCES staff_users (id),
  created_at     timestamptz   NOT NULL DEFAULT now()
);

-- purchase_order_items: lines of a purchase order.
CREATE TABLE IF NOT EXISTS purchase_order_items (
  id                uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid          NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
  line_no           integer       NOT NULL CHECK (line_no >= 1),
  sku               text          NOT NULL REFERENCES inventory (sku),
  item_name         text          NOT NULL,
  qty               integer       NOT NULL CHECK (qty > 0),
  unit_price        numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  line_total        numeric(12,2) NOT NULL CHECK (line_total >= 0),
  UNIQUE (purchase_order_id, line_no)
);

-- metrics_logs: HTTP timings, voice tool calls and Bolna webhook audit entries (newest 5000 kept by
-- the app). One post_call row per Bolna execution, updated in place (meta->>'execution_id').
CREATE TABLE IF NOT EXISTS metrics_logs (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text        NOT NULL CHECK (kind IN ('http', 'tool', 'webhook')),
  method       text,
  endpoint     text,
  status_code  integer,
  latency_ms   double precision,
  user_id      uuid        REFERENCES staff_users (id) ON DELETE SET NULL,
  caller_phone text,
  action       text,
  success      boolean     NOT NULL DEFAULT true,
  meta         jsonb,                                       -- snake_case keys
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS metrics_logs_kind_created_idx ON metrics_logs (kind, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS metrics_logs_webhook_execution_uq
  ON metrics_logs (action, (meta ->> 'execution_id')) WHERE kind = 'webhook';
