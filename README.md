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
- **No database**: every "table" is a JSON array file in `src/stubs/`, accessed through `JsonRepository`

## Setup

```bash
npm install
cp .env.example .env     # then fill in the values
npm run dev              # or: npm start
curl http://localhost:4000/health
```

On boot (outside production) the server hashes the demo password into any user whose
`passwordHash` is empty, so a fresh checkout can log in straight away.

## Environment variables

| Name | Required | Notes |
| --- | --- | --- |
| `PORT` | no | default `4000` |
| `NODE_ENV` | no | `development` / `production` (production disables demo password seeding and error details) |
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
| `npm run seed` | hash `DEMO_PASSWORD` into users with an empty `passwordHash` (no-op in production) |

## Folder map

```
src/
  app.js            express app (helmet, cors, json, metrics, /health, /api, errors); no listen
  server.js         seeds demo passwords, listens, graceful shutdown
  config/           env.js (validated, frozen env), constants.js (roles, permissions, GST, warehouse)
  stubs/            JSON "tables": users, inventory, customers, invoices, stock_movements,
                    purchase_orders, metrics_logs
  models/           JsonRepository + one singleton repository per stub file
  services/         business logic (auth, metrics, ...)
  controllers/      HTTP handlers (thin)
  routes/           routers; index.js mounts everything under /api
  middlewares/      auth (JWT), rbac, bolna (secret + caller), metrics, errors
  utils/            logger, AppError, fuzzySearch, phone, id, voiceResponse, validate,
                    toolInput (Bolna placeholder cleaning), spokenItems (plain-text invoice items)
scripts/            seed-passwords.js
logs/               runtime logs (gitignored)
```

## Demo logins (development only)

All passwords are `Password@123`.

| Email | Role | Phone |
| --- | --- | --- |
| `owner@bolstock.in` | owner (all permissions) | +91 0000000001 |
| `staff@bolstock.in` | floor_staff | +91 0000000002 |
| `accounts@bolstock.in` | accountant | +91 0000000003 |

All phone numbers in the seed data (`src/stubs/*.json`) are obviously fake placeholders (`+9100000000NN`, which can never be a real Indian mobile); replace them with real, verified numbers before using any voice features.

## API

| Method | Path | Auth | |
| --- | --- | --- | --- |
| GET | `/health` | none | liveness |
| POST | `/api/auth/login` | none | `{ email, password }` → `{ success, token, user }` |
| GET | `/api/auth/me` | Bearer | current profile + permissions, read fresh from users.json |

Mounted but still placeholders (feature work): `/api/inventory`, `/api/stock`,
`/api/invoices`, `/api/purchase-orders`, `/api/metrics`.

### Bolna endpoints

| Method | Path | Auth | |
| --- | --- | --- | --- |
| GET | `/api/bolna/caller-lookup?contact_number=&agent_id=&execution_id=` | shared secret | Inbound caller identification (must answer in < 3 s). Flat string map, each key becomes a prompt variable: `authorized`, `caller_name`, `caller_role`, `warehouse_name`, `permissions`, `contact_number` (E.164, e.g. `+910000000001`; the incoming number for unknown callers). A raw `+` that decoded to a space is fine. Always 200 |
| POST | `/api/bolna/web-call-session` | JWT | **Thin proxy** of Bolna `POST /web-call/session` for the `@bolna/web-call` browser SDK. Returns Bolna's JSON body and HTTP status **unchanged and unwrapped** (session JSON on 2xx; a Bolna 429 / 400 etc. reach the SDK as-is). Any client-sent body is ignored: `user_data` (`authorized`, `user_id`, `caller_name`, `caller_role`, `warehouse_name`, `permissions`, `contact_number` in E.164, the same names caller lookup returns) comes only from the server-side profile. Our own failures keep `{ success:false, error }`: 401 no JWT, 503 Bolna not configured, 504 timeout, 502 network error, Bolna 5xx or Bolna 401/403 (our API key rejected) |
| POST | `/api/bolna/outbound-alert` | JWT + `call:outbound` | Triggers a Bolna outbound call; `user_data` includes `contact_number` (E.164) |
| POST | `/api/bolna/post-call-webhook` | shared secret | Bolna execution webhook, sent on **every** status change of a call. See below |
| POST | `/api/tools/*` | shared secret | Bolna custom functions (see Response conventions) |

**Shared secret**: `x-bolna-secret: <secret>` or `Authorization: Bearer <secret>` (scheme case-insensitive),
compared in constant time against `BOLNA_WEBHOOK_SECRET`. The old `?secret=` query fallback was removed.

**Execution webhook** (`post-call-webhook`): the execution id is `id` (also `execution_id`, `executionId`, `run_id`; 400 if
missing). There is **one** audit entry per execution (`kind: "webhook"`, `action: "post_call"` in `metrics_logs.json`),
updated in place on each delivery under the repository lock, so concurrent or repeated deliveries never duplicate it.
Terminal statuses (`completed`, `no-answer`, `busy`, `failed`, `canceled`, `stopped`, `error`, `balance-low`) beat
non-terminal ones, `completed` beats the other terminal ones, and a late non-terminal delivery only fills fields that are
still empty. `meta.statusHistory` lists the delivered statuses (consecutive repeats collapsed, newest 20). `success` is
`false` only for `failed`, `error` and `balance-low`. Stored fields: `status`, `agentId`, `terminationReason`,
`errorMessage`, `durationSec` (`conversation_duration`), `totalCostCents` (`total_cost`, cents), `transcript` (cut at 4000
chars, `transcriptTruncated`), `summary`, `extractedData`, call type, from/to numbers, `recordingUrl`, hangup info. The
caller phone is `telephony_data.from_number` for inbound calls and `to_number` / `context_details.recipient_phone_number`
for outbound ones (fallback `user_number`). An `in-progress` delivery that carries top-level keys outside the standard
execution object is a **pre-call webhook**: it is stored separately as `action: "pre_call"` with the extra fields in
`meta.customFields`. Reply: `{ success, data: { executionId, status, action, created } }` (`status` is the entry's
effective status).

**Tool inputs**: Bolna fills custom-function params with Python-style formatting, so a missing value can arrive as
`"None"`, `"null"`, `"undefined"`, `"nil"`, `""` or an unfilled `"%(name)s"`. `cleanToolInput` (and each tool handler)
turns those into "missing" before anything reads them. `"True"` / `"False"` booleans keep working.
`draft-invoice` `items` may be an array, a JSON string of one, or plain text like
`"Basmati Rice 25kg x 5, Tur Dal x 2"` (lines split on commas, semicolons, newlines or "and"; forms `item x 5`,
`item × 5`, `5 x item`, `5 item`, `item - 5`, `item: 5`, quantities one..twenty as words); a single `item` + `qty`
pair is accepted when `items` is absent.

### Response conventions

- Success (non-tool endpoints): `{ "success": true, "data": ... }`; lists add `"count"`.
  Login is the one exception: `{ success, token, user }`.
- Error: `{ "success": false, "error": { "message": "...", "details": ... } }` with the HTTP status
  (400 validation / malformed JSON, 401, 403, 404, 409, 500 generic).
- Bolna tool endpoints (`/api/tools/*`): **always HTTP 200** with `{ success, message, data }`, where
  `message` is one short sentence the voice agent can read aloud. Use `toolReply()`.

## Contracts for contributors

**Persistence: `JsonRepository`** (`src/models/JsonRepository.js`). Each model file exports a
singleton (`UserModel`, `InventoryModel`, `CustomerModel`, `InvoiceModel`, `StockMovementModel`,
`PurchaseOrderModel`, `MetricsLogModel`). All methods are async and return deep copies:
`findAll()`, `find(pred)`, `findOne(pred)`, `insert(itemOrFn)`, `updateWhere(pred, patchOrFn)`,
`removeWhere(pred)`, `mutate(fn)`. Writes are serialised per file and saved atomically.
Generate ids under the lock: `insert((items) => ({ id: nextId('MOV', items), ... }))`.

**Multi-file changes: `withLocks(repos, fn)`**. Locks every listed repo (deterministic order),
runs `fn(tx)` with `tx.read(repo)` / `tx.write(repo, items)`, and writes the staged arrays only if
`fn` resolves. Throw (e.g. `badRequest(...)`) to abort with nothing written. Inside `fn`, never
call plain methods on a repo the transaction holds (it throws instead of deadlocking).

```js
await withLocks([InventoryModel, StockMovementModel], async (tx) => {
  const inventory = await tx.read(InventoryModel);
  const movements = await tx.read(StockMovementModel);
  // ...change both arrays...
  tx.write(InventoryModel, inventory);
  tx.write(StockMovementModel, movements);
});
```

**Voice replies: `toolReply(res, { success, message, data })`** from `utils/voiceResponse.js`.

**Tool metrics: `logToolCall({ action, callerPhone, userId, latencyMs, success, meta })`** from
`services/metrics.service.js`. Never throws; fire-and-forget is fine. `upsertMetric(match, build)` inserts or
updates one entry atomically under the repository lock (used by the execution webhook); it does throw on write failure. HTTP requests are already
logged globally by `requestMetrics`.

**Request context**

- `authenticate` → `req.user = { id, role, permissions: string[], warehouseName }`
- `requirePermission('invoice:finalize')`, `requireAnyPermission('a', 'b')` → 403 `Forbidden`
- `verifyBolnaAuth` (checks the shared secret: `x-bolna-secret` or `Authorization: Bearer`, 401 if wrong) →
  `req.caller = { authorized, phone, user | null, role | null, permissions: string[] }`, resolved
  from `contact_number` / `callerPhone` in the body, then the query. An unknown phone is **not** a
  401: it gives `authorized: false`, so the tool can answer politely.
- `verifyBolnaSecretOnly` → secret check only (webhooks, caller lookup).
- `cleanToolInput` → mount before `verifyBolnaAuth` on `/api/tools/*`; strips Bolna placeholder values from `req.body`.
