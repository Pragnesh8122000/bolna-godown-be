# bolna-godown-be — BolStock / Invox API

REST API for **BolStock / Invox**, an AI warehouse manager for an Indian warehouse (godown),
integrated with **Bolna Voice AI**. The Bolna agent calls warehouse staff, acts as their manager,
and uses this API as its tools: stock checks, inward / damage / transfer entries, GST invoices,
purchase orders and outbound calls.

Frontend: [bolna-godown-fe](https://github.com/Pragnesh8122000/bolna-godown-fe).

Bolna setup (tunnel, caller lookup, tools, webhook, web and outbound calls): [docs/bolna-setup.md](docs/bolna-setup.md)

## Stack

- Node.js 24, plain JavaScript, ES modules (`"type": "module"`, explicit `.js` imports), no build step
- Express 5 (async handler errors reach the error middleware natively)
- JWT (`jsonwebtoken`) + `bcryptjs`, `helmet`, `cors`
- Winston + daily rotating file logs (`logs/app.log` → today's file, 14 days kept)
- `pdfkit` (invoice PDFs), Node's global `fetch` (Bolna API)
- **No database yet**: every table is a JSON array file in `src/stubs/<table>.json`, accessed through
  `JsonRepository`. The stubs follow the PostgreSQL schema in [`db/schema.sql`](db/schema.sql) column for
  column; `staff_users`, `customers` and `inventory` mirror tables that already exist in the database and
  must not change. Tables, types and conventions: [docs/data-model.md](docs/data-model.md)

## Setup

```bash
npm install
cp .env.example .env     # then fill in the values
npm run dev              # or: npm start
curl http://localhost:4000/health
```

On boot (outside production) the server hashes a demo PIN into every `staff_users` row whose
`pin_hash` is empty or not a real bcrypt hash, so a fresh checkout can log in straight away: a
placeholder like `$2b$10$demoHash1234` becomes PIN `1234`, anything else gets `DEMO_PIN` (`1234`).

## Environment variables

| Name | Required | Notes |
| --- | --- | --- |
| `PORT` | no | default `4000` |
| `NODE_ENV` | no | `development` / `production` (production disables demo PIN seeding and error details) |
| `JWT_SECRET` | **yes** | startup fails without it |
| `JWT_EXPIRES_IN` | no | default `8h` |
| `BOLNA_API_KEY` | no | empty is allowed; Bolna calls fail at call time |
| `BOLNA_AGENT_ID` | no | as above |
| `BOLNA_WEBHOOK_SECRET` | **yes** | shared secret Bolna sends as `x-bolna-secret: <secret>` (custom functions, webhooks) **or** `Authorization: Bearer <secret>` (the only option for inbound caller lookup). Never accepted in the query string |
| `CORS_ORIGIN` | no | comma-separated origins, or `*` |
| `LOG_LEVEL` | no | default `info` |

## Scripts

| Script | What it does |
| --- | --- |
| `npm start` | `node src/server.js` |
| `npm run dev` | nodemon; ignores `src/stubs/` and `logs/` so data writes don't restart the server |
| `npm run seed` | `scripts/seed-pins.js`: hash demo PINs into staff rows without a real bcrypt `pin_hash` (no-op in production) |
| `npm run bolna:setup -- <url>` | writes `docs/bolna-setup.local.md` (setup guide with your URL, secret and an owner token) |
| `npm run bolna:sync -- <url> [--apply]` | pushes the 4 tools, the webhook URL and the system prompt (defined in `src/bolna/`) to your Bolna agent. Dry run by default; `--apply` sends; backups in `.bolna-backups/`, undo with `--restore <file>`. See [docs/bolna-setup.md](docs/bolna-setup.md) section 0a |
| `npm run docs:bolna` | regenerates the prompt and tool JSON blocks of `docs/bolna-setup.md` from `src/bolna/` (`-- --check` fails if they are out of date) |

## Folder map

```
src/
  app.js            express app (helmet, cors, json, metrics, /health, /api, errors); no listen
  server.js         seeds demo PINs, listens, graceful shutdown
  config/           env.js (validated, frozen env), constants.js (roles, ROLE_PERMISSIONS, GST rates,
                    HSN_BY_CATEGORY / HSN_BY_SKU, STATE_CODES, WAREHOUSE, DEMO_PIN, login limits)
  stubs/            one JSON file per table: staff_users, customers, inventory, invoices, invoice_items,
                    stock_movements, purchase_orders, purchase_order_items, metrics_logs
  models/           JsonRepository + one singleton repository per table (column lists, row helpers)
  services/         business logic (auth, inventory, stock, invoice, pdf, purchaseOrder, bolna, metrics,
                    bolnaAgentSync: pure helpers behind `npm run bolna:sync`)
  bolna/            code-defined Bolna agent parts: systemPrompt.js, toolDefinitions.js (the 4 tools),
                    docsRender.js (fills the generated blocks of docs/bolna-setup.md)
  controllers/      HTTP handlers (thin) and the Bolna tool handlers
  routes/           routers; index.js mounts everything under /api
  middlewares/      auth (JWT), rbac, bolna (secret + caller), metrics, errors
  utils/            logger, AppError, money (integer paise <-> "1200.00"), gst (GSTIN state, HSN),
                    documentNumber (INV/PO numbers), loginLimiter, units (spoken quantities),
                    fuzzySearch, phone, voiceResponse, validate, toolInput, spokenItems
db/
  schema.sql        PostgreSQL DDL for all 9 tables (stubs are the source of truth until migration)
docs/
  data-model.md     tables, types, computed values, conventions
  bolna-setup.md    Bolna dashboard setup (bolna-setup.local.md is the filled-in, git-ignored copy)
scripts/            seed-pins.js, fill-bolna-setup.js, bolna-sync.js, gen-bolna-docs.js
logs/               runtime logs (gitignored)
```

## Demo logins (development only)

Log in with phone + PIN. These PINs exist only because demo PIN seeding turns the seed placeholders
into real hashes in development; never use them in production.

| Name | Role | Phone | Demo PIN |
| --- | --- | --- | --- |
| Rajesh Sharma | owner (all permissions) | `+91 XXXXX XXXXX` (see `src/stubs/staff_users.json`) | `1234` |
| Vikram Singh | floor_staff | `+91 XXXXX XXXXX` (see `src/stubs/staff_users.json`) | `5678` |
| Priya Shah | accountant | `+910000000003` | `4321` |

The owner and floor_staff numbers and the two Maharashtra customers come from the real database export, so they are not shown here.
The rows added for testing (accountant, the Gujarat customer, the supplier on the seed PO) use
obviously fake placeholders (`+9100000000NN` / `+9100000002NN`, which can never be a real Indian
mobile). Replace them with real, verified numbers before using any voice features.

Seed data covers every feature: two Maharashtra customers (CGST + SGST) and one Gujarat customer
(IGST), low-stock items (SKU-102, SKU-105, SKU-110), an item expiring within 30 days (SKU-106), an
item with most of its stock reserved (SKU-107: 60 available, 45 reserved, 15 sellable), one FINAL and
one DRAFT invoice, stock movements including the SALE rows of the FINAL invoice, and one OPEN PO.

## API

All request bodies, query params and response fields are snake_case. Money and percentages are
strings with two decimals (`"1200.00"`, `"5.00"`); inputs may also be numbers. Ids are uuids.

| Method | Path | Permission | |
| --- | --- | --- | --- |
| GET | `/health` | none | liveness `{ status, uptime_sec, timestamp }` |
| POST | `/api/auth/login` | none | `{ phone, pin }` → `{ success, token, user }`. Phone matched by its last 10 digits, PIN 4 to 6 digits. Every credential failure is 401 `Invalid phone or PIN`; 5 failures per phone or 20 per IP within 15 min → 429 with `Retry-After` (in-memory; a success clears the phone's counter) |
| GET | `/api/auth/me` | JWT | profile read fresh from `staff_users` (no `pin_hash`) + `permissions` |
| GET | `/api/inventory?search=&low_stock=&expiring_soon=` | `inventory:read` | rows + computed `qty_sellable`, `is_low_stock`, `is_expiring_soon`, `days_to_expiry`, `hsn_code`. `lowStock` / `expiringSoon` accepted as aliases |
| GET | `/api/inventory/:sku` | `inventory:read` | one row + computed fields + `recent_movements` |
| POST | `/api/inventory` | `inventory:write` | `{ sku, item_name, category?, qty_available, qty_reserved? (default 0, <= qty_available), reorder_level, unit, rack_location, unit_price, gst_percent? (0/5/12/18/28, default 18), expiry_date? }` → 201. 409 duplicate sku |
| GET | `/api/stock/movements?type=&sku=&limit=` | `inventory:read` | newest first |
| POST | `/api/stock/movement` | `stock:inward` / `stock:damage` / `stock:transfer` (by `type`) | `{ type, sku, qty, to_location, reason, reference }` → 201 `{ movement, item }`. INWARD adds to `qty_available`; DAMAGE needs `reason` and may not exceed `qty_available`; TRANSFER needs `to_location`. `qty_reserved` is never changed |
| GET | `/api/invoices?status=&customer_id=` | `inventory:read` | invoices with `items` |
| POST | `/api/invoices/draft` | `invoice:draft` | `{ customer_id, items:[{ sku, qty }] }` → 201 `{ success, data: invoice, warnings }`. Checks `qty_sellable`; place of supply from the customer's GSTIN (no valid GSTIN: Maharashtra + a warning); HSN codes snapshotted |
| GET | `/api/invoices/:id` | `inventory:read` | `:id` = uuid or invoice number (loose: `inv 2026-27 0001`) |
| GET | `/api/invoices/:id/pdf` | `inventory:read` | GST tax invoice PDF (state name + code, HSN, CGST/SGST or IGST) |
| POST | `/api/invoices/:id/finalize` | `invoice:finalize` | re-checks `qty_sellable`, deducts `qty_available`, writes SALE movements → `{ invoice, movements, low_stock_after }` |
| GET | `/api/purchase-orders?status=` | `inventory:read` | POs with `items` |
| POST | `/api/purchase-orders` | `po:create` | `{ supplier_name, supplier_phone?, items?:[{ sku, qty?, unit_price? }], notes?, allow_non_low_stock? }` → 201 one PO with `items`. No items: one PO with every low-stock item. Only low-stock items unless `allow_non_low_stock: true`; default qty `max(2 × reorder_level − qty_available, 1)` |
| GET | `/api/metrics/dashboard` | `metrics:read` | `total_skus, low_stock_count, low_stock_items, expiring_soon_count, expired_count, total_inventory_value, total_finalized_revenue, final_invoice_count, draft_invoice_count, overdue_receivables, overdue_customer_count, open_purchase_orders, recent_voice_tool_calls, voice_tool_call_count, average_api_latency_ms, p95_api_latency_ms, http_request_count, error_rate, generated_at` (money as text) |

### Bolna endpoints

| Method | Path | Auth | |
| --- | --- | --- | --- |
| GET | `/api/bolna/caller-lookup?contact_number=&agent_id=&execution_id=` | shared secret | Inbound caller identification (must answer in < 3 s). Flat string map, each key becomes a prompt variable: `authorized`, `caller_name`, `caller_role`, `warehouse_name`, `permissions` (from the role), `contact_number` (E.164 from `staff_users.phone`, e.g. `+91XXXXXXXXXX`; the incoming number for unknown callers). A raw `+` that decoded to a space is fine. Always 200 |
| POST | `/api/bolna/web-call-session` | JWT | **Thin proxy** of Bolna `POST /web-call/session` for the `@bolna/web-call` browser SDK. Returns Bolna's JSON body and HTTP status **unchanged and unwrapped** (session JSON on 2xx; a Bolna 429 / 400 etc. reach the SDK as-is). Any client-sent body is ignored: `user_data` (`authorized`, `user_id`, `caller_name`, `caller_role`, `warehouse_name`, `permissions`, `contact_number` in E.164, the same names caller lookup returns) comes only from the server-side profile. Our own failures keep `{ success:false, error }`: 401 no JWT, 503 Bolna not configured, 504 timeout, 502 network error, Bolna 5xx or Bolna 401/403 (our API key rejected) |
| POST | `/api/bolna/outbound-alert` | JWT + `call:outbound` | `{ recipient_phone_number, alert_type (low_stock / supplier_delivery_check / custom), message?, sku?, context? }` → 202. Triggers a Bolna outbound call; `user_data` (snake_case) includes `contact_number` (E.164) |
| POST | `/api/bolna/post-call-webhook` | shared secret | Bolna execution webhook, sent on **every** status change of a call. See below |
| POST | `/api/tools/*` | shared secret | Bolna custom functions (see Response conventions) |

**Shared secret**: `x-bolna-secret: <secret>` or `Authorization: Bearer <secret>` (scheme case-insensitive),
compared in constant time against `BOLNA_WEBHOOK_SECRET`. The old `?secret=` query fallback was removed.

**Execution webhook** (`post-call-webhook`): the execution id is `id` (also `execution_id`, `executionId`, `run_id`; 400 if
missing). There is **one** audit entry per execution (`kind: "webhook"`, `action: "post_call"`, matched on
`meta.execution_id` in `metrics_logs.json`),
updated in place on each delivery under the repository lock, so concurrent or repeated deliveries never duplicate it.
Terminal statuses (`completed`, `no-answer`, `busy`, `failed`, `canceled`, `stopped`, `error`, `balance-low`) beat
non-terminal ones, `completed` beats the other terminal ones, and a late non-terminal delivery only fills fields that are
still empty. `meta.status_history` lists the delivered statuses (consecutive repeats collapsed, newest 20). `success` is
`false` only for `failed`, `error` and `balance-low`. Stored `meta` fields: `status`, `agent_id`, `termination_reason`,
`error_message`, `duration_sec` (`conversation_duration`), `total_cost_cents` (`total_cost`, cents), `transcript` (cut at 4000
chars, `transcript_truncated`), `summary`, `extracted_data`, `call_type`, `from_number` / `to_number`, `recording_url`, `hangup_by` / `hangup_reason`. The
caller phone is `telephony_data.from_number` for inbound calls and `to_number` / `context_details.recipient_phone_number`
for outbound ones (fallback `user_number`). An `in-progress` delivery that carries top-level keys outside the standard
execution object is a **pre-call webhook**: it is stored separately as `action: "pre_call"` with the extra fields in
`meta.custom_fields`. Reply: `{ success, data: { execution_id, status, action, created } }` (`status` is the entry's
effective status).

**Tool inputs**: Bolna fills custom-function params with Python-style formatting, so a missing value can arrive as
`"None"`, `"null"`, `"undefined"`, `"nil"`, `""` or an unfilled `"%(name)s"`. `cleanToolInput` (and each tool handler)
turns those into "missing" before anything reads them. `"True"` / `"False"` booleans keep working.
`draft-invoice` `items` may be an array, a JSON string of one, or plain text like
`"Basmati Rice 25kg x 5, Tur Dal x 2"` (lines split on commas, semicolons, newlines or "and"; forms `item x 5`,
`item × 5`, `5 x item`, `5 item`, `item - 5`, `item: 5`, quantities one..twenty as words); a single `item` + `qty`
pair is accepted when `items` is absent.

**Voice tools** (owner/floor_staff/accountant decided by the caller's `staff_users.role`):
`check-inventory` speaks the sellable quantity and mentions reserved stock ("42 bags in stock, 8 reserved,
34 free to sell, at rack Aisle 3 - Rack B4"); `log-stock-movement` (owner, floor_staff); `draft-invoice` and
`finalize-invoice` (owner only; the draft refuses more than `qty_sellable`). Their `data` objects are snake_case
(`item_name`, `qty_available`, `qty_reserved`, `qty_sellable`, `invoice_number`, `line_total`, `low_stock_after`, ...);
parameter names are unchanged (see [docs/bolna-setup.md](docs/bolna-setup.md)).

### Response conventions

- Success (non-tool endpoints): `{ "success": true, "data": ... }`; lists add `"count"`.
  Login is the one exception: `{ success, token, user }`.
- Error: `{ "success": false, "error": { "message": "...", "details": ... } }` with the HTTP status
  (400 validation / malformed JSON, 401, 403, 404, 409, 500 generic).
- Bolna tool endpoints (`/api/tools/*`): **always HTTP 200** with `{ success, message, data }`, where
  `message` is one short sentence the voice agent can read aloud. Use `toolReply()`.

## Contracts for contributors

**Schema first.** The table shapes are fixed by [`db/schema.sql`](db/schema.sql) and
[docs/data-model.md](docs/data-model.md). A stub row has exactly its table's columns, no more, no fewer.
**Never add a column to `staff_users`, `customers` or `inventory`** (they exist in PostgreSQL): derive
the value in code instead, like `permissions` (`ROLE_PERMISSIONS`), `qty_sellable`, `hsn_code`
(`HSN_BY_CATEGORY` / `HSN_BY_SKU`) and the customer's state (`stateCodeFromGstin`). Computed fields may be
added to API responses, never to stored rows. A new table needs a stub file named after it, a model,
DDL in `db/schema.sql` and a section in `docs/data-model.md`.

**Conventions.** snake_case for every stored key, request body, query param, response field, voice tool
`data` and metrics `meta`. Ids: `crypto.randomUUID()` (inventory is keyed by `sku`). Human numbers
(`invoice_number`, `po_number`) come from `nextDocumentNumber()` inside the lock. Money and percentages:
text with two decimals in storage and output; compute in integer paise with `src/utils/money.js`
(`toPaise`, `paiseToText`, `toMoneyText`, `isMoneyInput`, `gstPaise`), never with floats. Timestamps:
ISO 8601 UTC strings.

**Persistence: `JsonRepository`** (`src/models/JsonRepository.js`). Each model file exports a
singleton (`StaffUserModel`, `CustomerModel`, `InventoryModel`, `InvoiceModel`, `InvoiceItemModel`,
`StockMovementModel`, `PurchaseOrderModel`, `PurchaseOrderItemModel`, `MetricsLogModel`) and its
column list. All methods are async and return deep copies: `findAll()`, `find(pred)`, `findOne(pred)`,
`insert(itemOrFn)`, `updateWhere(pred, patchOrFn)`, `removeWhere(pred)`, `mutate(fn)`. Writes are
serialised per file and saved atomically.

**Multi-file changes: `withLocks(repos, fn)`**. Locks every listed repo (deterministic order),
runs `fn(tx)` with `tx.read(repo)` / `tx.write(repo, items)`, and writes the staged arrays only if
`fn` resolves. Throw (e.g. `badRequest(...)`) to abort with nothing written. Inside `fn`, never
call plain methods on a repo the transaction holds (it throws instead of deadlocking). Staged files
are flushed in the order of the first `tx.write` per repo: write line tables before their parent.
Draft (`invoices` + `invoice_items`), finalize (+ `inventory`, `stock_movements`) and PO creation
(`purchase_orders` + `purchase_order_items`) all go through it.

```js
await withLocks([InvoiceModel, InvoiceItemModel], async (tx) => {
  const invoices = await tx.read(InvoiceModel);
  const lines = await tx.read(InvoiceItemModel);
  const row = { id: randomUUID(), invoice_number: nextDocumentNumber('INV', invoices, 'invoice_number'), /* ... */ };
  tx.write(InvoiceItemModel, [...lines, ...newLines]); // children first
  tx.write(InvoiceModel, [...invoices, row]);
});
```

**Voice replies: `toolReply(res, { success, message, data })`** from `utils/voiceResponse.js`.

**Tool metrics: `logToolCall({ action, caller_phone, user_id, latency_ms, success, meta })`** from
`services/metrics.service.js`. Never throws; fire-and-forget is fine. `upsertMetric(match, build)` inserts or
updates one entry atomically under the repository lock (used by the execution webhook); it does throw on write
failure. HTTP requests are already logged globally by `requestMetrics`. `meta` keys are snake_case.

**Request context**

- `authenticate` → `req.user = { id, role, permissions: string[], warehouse_name }` (JWT payload; permissions from the role)
- `requirePermission('invoice:finalize')`, `requireAnyPermission('a', 'b')` → 403 `Forbidden`
- `verifyBolnaAuth` (checks the shared secret: `x-bolna-secret` or `Authorization: Bearer`, 401 if wrong) →
  `req.caller = { authorized, phone, user | null, role | null, permissions: string[] }`, resolved
  from `contact_number` (aliases `caller_phone`, `callerPhone`) in the body, then the query, against
  `staff_users.phone`. An unknown phone is **not** a 401: it gives `authorized: false`, so the tool can
  answer politely.
- `verifyBolnaSecretOnly` → secret check only (webhooks, caller lookup).
- `cleanToolInput` → mount before `verifyBolnaAuth` on `/api/tools/*`; strips Bolna placeholder values from `req.body`.
