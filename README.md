# bolna-godown-be — BolStock / Invox API

REST API for **BolStock / Invox**, an AI warehouse manager for an Indian warehouse (godown),
integrated with **Bolna Voice AI**. The Bolna agent calls warehouse staff, acts as their manager,
and uses this API as its tools: stock checks, inward / damage / transfer entries, GST invoices,
purchase orders and outbound calls.

Frontend: [bolna-godown-fe](https://github.com/Pragnesh8122000/bolna-godown-fe).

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
| `BOLNA_WEBHOOK_SECRET` | **yes** | Bolna must send it in the `x-bolna-secret` header |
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
  utils/            logger, AppError, fuzzySearch, phone, id, voiceResponse, validate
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

Mounted but still placeholders (feature work): `/api/bolna`, `/api/inventory`, `/api/stock`,
`/api/invoices`, `/api/purchase-orders`, `/api/metrics`, `/api/tools` (two routers:
`tools.routes.js` and `invoiceTools.routes.js`).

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
`services/metrics.service.js`. Never throws; fire-and-forget is fine. HTTP requests are already
logged globally by `requestMetrics`.

**Request context**

- `authenticate` → `req.user = { id, role, permissions: string[], warehouseName }`
- `requirePermission('invoice:finalize')`, `requireAnyPermission('a', 'b')` → 403 `Forbidden`
- `verifyBolnaAuth` (checks `x-bolna-secret`, 401 if wrong) →
  `req.caller = { authorized, phone, user | null, role | null, permissions: string[] }`, resolved
  from `contact_number` / `callerPhone` in the body, then the query. An unknown phone is **not** a
  401: it gives `authorized: false`, so the tool can answer politely.
- `verifyBolnaSecretOnly` → secret check only (webhooks).
