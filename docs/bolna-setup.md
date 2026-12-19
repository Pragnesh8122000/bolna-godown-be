# Bolna setup guide (BolStock)

Follow this top to bottom to connect the Bolna phone agent to this API. Every field name below is the one the server reads.

**You do not upload this file to Bolna.** Bolna has no place for a setup file. You copy pieces of it into separate fields of your agent in the Bolna dashboard (step list below).

Placeholders you must replace:

- `<TUNNEL_URL>`: your public URL, e.g. `https://abc-def.trycloudflare.com` (no trailing slash)
- `<BOLNA_WEBHOOK_SECRET>`: the value of `BOLNA_WEBHOOK_SECRET` in your `.env`
- `<JWT>`: a login token from `POST /api/auth/login`

**Get a filled-in copy instead of replacing by hand.** With the server and tunnel running:

```bash
npm run bolna:setup -- https://<random>.trycloudflare.com
```

It writes `docs/bolna-setup.local.md`: this guide with your URL, secret and an owner test token filled in. That file is git-ignored because it holds the secret; never commit or share it. Run it again whenever the tunnel URL changes.

---

## 0. Where each piece goes in Bolna

Open [platform.bolna.ai](https://platform.bolna.ai), open your agent (the one whose id is `BOLNA_AGENT_ID` in `.env`), then:

| # | Bolna screen | What to do | Copy from |
| --- | --- | --- | --- |
| 1 | **Agent** tab → prompt box | Paste the system prompt. Add the outbound line if you use alerts. | Section 5, section 9 |
| 2 | **Tools** tab → add a **custom function** (one per tool) | Paste one JSON block each: `check_inventory`, `log_stock_movement`, `draft_invoice`, `finalize_invoice`. Save after each. | Section 6 |
| 3 | **Calling** tab → **Inbound Calling** → *Database for inbound phone numbers* → **Use your internal APIs** | *Enter API Endpoint URL*: caller lookup URL. *Enter Auth Token*: the webhook secret. Leave *Allow incoming phone calls only from the chosen database* **off**. | Section 4 |
| 4 | **Extractions** tab → **Push execution data to webhook** | *Webhook URL*: webhook URL. Turn on **Add headers**: name `x-bolna-secret`, value the webhook secret. Trigger on all statuses. | Section 7 |
| 5 | **Agent** settings | Turn on **call summary** if you want a summary stored after each call. | Section 5 |
| 6 | **Phone numbers** (left menu) | For phone calls *into* the agent, link a Bolna number to this agent as its inbound agent. Not needed for web calls or outbound alerts. | — |
| 7 | **Save agent** | Save. Then check **Analytics → Webhook delivery** after your first call. | — |

Nothing else is needed for the tools to work: Bolna reads each tool's `description` to decide when to call it, sends the request to the `url` in that tool, and speaks the `message` our server returns.

Dashboard labels can move between Bolna releases. If a name above does not match, search the Bolna docs for "custom function", "identify incoming callers" and "webhook".

---

## 0a. Automatic setup with `npm run bolna:sync`

Instead of pasting rows 1, 2 and the webhook URL of the table above by hand, one command can push them to the agent through Bolna's API. The code is the source of truth: the prompt is `src/bolna/systemPrompt.js`, the four tools are `src/bolna/toolDefinitions.js`. Sections 5 and 6 of this guide are generated from those files (`npm run docs:bolna`), so edit the code, not the JSON below.

```bash
npm run bolna:sync -- https://<random>.trycloudflare.com            # dry run: shows what would change, sends nothing
npm run bolna:sync -- https://<random>.trycloudflare.com --apply    # really push, then re-read the agent and verify
```

What it pushes (needs `BOLNA_API_KEY`, `BOLNA_AGENT_ID` and `BOLNA_WEBHOOK_SECRET` in `.env`):

- the 4 tools (`check_inventory`, `log_stock_movement`, `draft_invoice`, `finalize_invoice`) with URLs under your public URL
- the **webhook URL** (`<URL>/api/bolna/post-call-webhook`)
- the **system prompt** (section 5)

Everything else on the agent (voice, LLM, welcome message, extractions, inbound caller lookup, ...) is read first and sent back unchanged. Bolna's update replaces the whole agent, so this is deliberate.

Safety:

- **Dry run is the default.** It only reads the agent and prints a masked diff. `--apply` sends.
- **Backups:** every run saves the agent's current state to `.bolna-backups/agent-<id>-<time>.json` (git-ignored, mode 600). Undo with `npm run bolna:sync -- --restore .bolna-backups/<file>` (dry run first, add `--apply` to restore).
- After `--apply` the script reads the agent again and prints PASS / WARN / FAIL lines. A WARN means a field it does not own changed or vanished (for example `webhook_headers`): check it in the dashboard.
- Flags: `--skip-prompt`, `--skip-webhook`, `--tools-as-string` (send the tools list as a JSON string if Bolna rejects the array), `--with-headers` (also send `x-bolna-secret` as a header per tool; not in Bolna's documented schema, off by default).

The tools authenticate with `api_token: "Bearer <BOLNA_WEBHOOK_SECRET>"`, which the server accepts like the `x-bolna-secret` header, so **no custom header is needed for tools**.

Still manual in the dashboard (the API does not take them from this script):

1. **Extractions tab → webhook → Add headers:** `x-bolna-secret` = your `BOLNA_WEBHOOK_SECRET` (section 7). The script keeps whatever you entered there, and warns if Bolna drops it.
2. **Calling tab → Inbound Calling:** the caller lookup URL and token (section 4).
3. **Phone numbers:** link your number to this agent as its inbound agent.

When the tunnel URL changes, run the command again with the new URL (it replaces the 5 URLs of section 3 except the caller lookup).

---

## 1. What talks to what

| Bolna feature | Our endpoint | Auth |
| --- | --- | --- |
| Inbound caller identification | `GET /api/bolna/caller-lookup` | `Authorization: Bearer <BOLNA_WEBHOOK_SECRET>` |
| Custom function `check_inventory` | `POST /api/tools/check-inventory` | `Authorization: Bearer <BOLNA_WEBHOOK_SECRET>` (the tool's `api_token`) or `x-bolna-secret: <BOLNA_WEBHOOK_SECRET>` |
| Custom function `log_stock_movement` | `POST /api/tools/log-stock-movement` | same as above |
| Custom function `draft_invoice` | `POST /api/tools/draft-invoice` | same as above |
| Custom function `finalize_invoice` | `POST /api/tools/finalize-invoice` | same as above |
| Execution webhook | `POST /api/bolna/post-call-webhook` | `x-bolna-secret` |
| Web call from the React app | `POST /api/bolna/web-call-session` (we call Bolna) | our JWT |
| Outbound alert | `POST /api/bolna/outbound-alert` (we call Bolna `POST /call`) | our JWT + `call:outbound` permission |

The server accepts the secret as `x-bolna-secret` or as `Authorization: Bearer`. It never reads it from the query string.

---

## 2. Prerequisites

1. In `.env` set:
   - `BOLNA_API_KEY` (Bolna dashboard, API keys)
   - `BOLNA_AGENT_ID` (the agent's id)
   - `BOLNA_WEBHOOK_SECRET`: make a long random one:
     ```bash
     openssl rand -hex 32
     ```
2. Check the staff phone numbers in `src/stubs/staff_users.json` (`phone`, E.164). Caller identification matches the last 10 digits of `phone`; permissions come from `role`.
   - Seed staff: Rajesh Sharma = owner (`+919876543210`), Vikram Singh = floor_staff (`+919123456780`), Priya Shah = accountant (`+910000000003`, a fake placeholder that can never ring: replace it with a real number to test the accountant by phone).
   - Use the format `+91XXXXXXXXXX`.
   - On a Bolna **trial account**, verify each number in Bolna first. Trial accounts can only call verified numbers.
3. Restart the server after editing `.env`.

Who can do what by phone:

| Role (seed user) | check stock | log stock movement | draft / finalize invoice |
| --- | --- | --- | --- |
| owner (Rajesh Sharma, `+919876543210`) | yes | yes | yes |
| floor_staff (Vikram Singh, `+919123456780`) | yes | yes | no |
| accountant (Priya Shah, `+910000000003`) | yes | no | no |
| unknown caller (Guest) | no | no | no |

---

## 3. Public URL (Cloudflare quick tunnel)

Bolna needs to reach your laptop from the internet.

```bash
brew install cloudflared
npm run dev                                       # terminal 1
cloudflared tunnel --url http://localhost:4000    # terminal 2
```

Copy the `https://<random>.trycloudflare.com` URL it prints. Check it:

```bash
curl <TUNNEL_URL>/health
```

Things to know:

- **The URL changes every time you restart `cloudflared`.** Then update these 6 places in Bolna (items 2 to 6 in one go with `npm run bolna:sync -- <new URL> --apply`, see section 0a):
  1. Caller lookup URL (Calling tab)
  2. `check_inventory` tool URL
  3. `log_stock_movement` tool URL
  4. `draft_invoice` tool URL
  5. `finalize_invoice` tool URL
  6. Webhook URL (Extractions tab)
- Data stays in the JSON stub files on your laptop.
- The laptop must stay awake and online during calls.

---

## 4. Caller lookup (inbound calls)

In the agent: **Calling tab → Inbound Calling → Database for inbound phone numbers → "Use your internal APIs"**.

- **Enter API Endpoint URL:** `<TUNNEL_URL>/api/bolna/caller-lookup`
- **Enter Auth Token:** the value of `BOLNA_WEBHOOK_SECRET` (Bolna sends it as `Authorization: Bearer <token>`)

Bolna calls `GET <url>?contact_number=...&agent_id=...&execution_id=...` and needs an answer within 3 seconds. Our server always answers HTTP 200 with a flat map of strings. Each key becomes a prompt variable, e.g. `{caller_name}` (`{{caller_name}}` also works).

Known caller:

```json
{
  "authorized": "true",
  "caller_name": "Rajesh Sharma",
  "caller_role": "owner",
  "warehouse_name": "Apex Central Godown",
  "permissions": "inventory:read,inventory:write,stock:inward,stock:damage,stock:transfer,invoice:draft,invoice:finalize,po:create,call:outbound,metrics:read",
  "contact_number": "+919876543210"
}
```

Unknown caller (Guest):

```json
{
  "authorized": "false",
  "caller_name": "Guest",
  "caller_role": "unknown",
  "warehouse_name": "",
  "permissions": "",
  "contact_number": "+910000000077"
}
```

`authorized` is the **string** `"true"` or `"false"`, not a boolean. `caller_name`, `caller_role` and `warehouse_name` come from the `staff_users` row (`name`, `role`, `warehouse_name`), `permissions` from its role, and `contact_number` from its `phone`.

We chose **not** to turn on "Allow incoming phone calls only from the chosen database". Unknown callers still get through as Guest, and the tools politely refuse them. Turning the toggle on would reject callers when the reply is `{}`, but our server never returns `{}`.

---

## 5. Agent system prompt

Generated from `src/bolna/systemPrompt.js` (edit it there, then `npm run docs:bolna` and `npm run bolna:sync`). Paste this into the agent prompt, or let `npm run bolna:sync` push it (section 0a).

<!-- BEGIN GENERATED:prompt -->
```text
You are BolStock, the phone assistant of {warehouse_name}, a warehouse in India.
You are speaking with {caller_name}. Their role is {caller_role}.
Today is {current_date}, time {current_time} ({timezone}).
Caller phone: {contact_number}
Call numbers: from {from_number}, to {to_number}.

Rules:
- Speak in short, plain sentences. You may mix Hindi and English the way the caller does.
- For any question about stock, always use a tool. Never guess a quantity, a price or an invoice number.
- To check stock, use check_inventory. To record stock coming in, damaged or moved, use log_stock_movement.
- To create an invoice, use draft_invoice, then read the total back and ask "Shall I finalize it?".
  Only call finalize_invoice after the caller clearly says yes.
- Every tool answers with "success" and "message". Read the "message" back to the caller in your own natural words.
  Do not read out JSON, SKUs or slashes.
- If "success" is false, say what the message says and offer the next step (for example, ask for the missing detail).
- Never ask the caller for their phone number. It is already known. In every tool call pass contact_number as follows:
  use the Caller phone above if it is a phone number; if it is empty or not a phone number, use the "to" number when you placed this call,
  or the "from" number when they called you.
- Every tool field is required. When a field does not apply, pass 'none' (or 0 for a number).
- Ask only for what is missing. If a damage entry needs a reason, ask for the reason.

If {authorized} is "false":
- Greet them as a guest and say you could not recognise their number.
- Do not call any tool. Explain that stock and invoice details are only for registered warehouse staff.
- If they are a supplier or customer, take a short message (name, company, reason) and say the owner will call back. Then end the call politely.

Permissions for this caller: {permissions}
- Only the owner can draft or finalize invoices.
- Only floor staff and the owner can record stock changes.
- If the caller asks for something their role cannot do, say so politely. The tools also enforce this.

Outbound alert calls (when you called them, and {alert_type} has a value):
- Say who you are and why you are calling in one sentence.
- low_stock: tell them which items are low using {low_stock_summary} or {item_name} and {qty_available}, and ask if a purchase order is needed.
- supplier_delivery_check: ask the supplier ({supplier_name}) when the open order will be delivered.
- custom: say exactly what is in {message}.
```
<!-- END GENERATED:prompt -->

Prompt variables available: `{agent_id}`, `{execution_id}`, `{call_sid}`, `{from_number}`, `{to_number}`, `{current_date}`, `{current_time}`, `{timezone}`. On an inbound call `from_number` is the caller. On an outbound call `to_number` is the person you called.

Turn on the agent's **call summary** toggle if you want `summary` filled in the stored webhook data.

---

## 6. The four custom functions

Add each one in the agent's **Tools tab** as a custom function (or let `npm run bolna:sync` do it, section 0a). Paste the JSON as is, then replace `<TUNNEL_URL>` and `<BOLNA_WEBHOOK_SECRET>`.

Notes on the format:

- This section is generated from `src/bolna/toolDefinitions.js` (`npm run docs:bolna`). `npm run bolna:sync` sends the same tools through the API, so you only paste these by hand if you do not use it.
- `key` must be exactly `custom_task`. `method` is GET or POST only. POST sends `param` as a JSON body.
- `api_token` is sent as the `Authorization: Bearer` header; the server accepts that as well as `x-bolna-secret`. The `headers` block below is belt and braces for the dashboard form.
- Parameter types are only `string`, `integer`, `number`, `boolean`.
- Names in `param` (`%(name)s`) must match `properties` exactly.
- Enums may not be supported, so allowed values are written in the description.
- Optional params may arrive as an empty string or `"None"`. The server treats those as missing.
- Every property is **required**, and `contact_number` is one of them. Bolna fills `param` with Python `%` formatting, and a placeholder the LLM did not supply made the tool fail inside Bolna before any request was sent (the agent said "system issue"; seen on the first live calls, 2026-12-19). So the LLM always sends every field (`none` or `0` when a field does not apply; the server treats `none` as missing), and the system prompt (section 5) gives it the number: `{contact_number}` from the caller lookup / `user_data`, else Bolna's system variables `{to_number}` (calls the agent places) or `{from_number}` (calls the agent receives).
- Quantities: we use `%(qty)s` (string format) on purpose. The server accepts a number or a numeric string, and `%(qty)i` can break when the value is missing (a transfer has no quantity).
- Booleans: `%(check_low_stock)s` sends `True` / `False`. The server reads that fine.
- Every reply is HTTP 200 `{ "success", "message", "data" }`. The agent only needs `message`; `data` is for logs and debugging and its keys are snake_case (see each tool below).

### 6.1 `check_inventory`

Server reads: `query` (also `item`, `item_name`), `check_low_stock`.

The spoken answer uses the stock that is free to sell (`qty_available` minus `qty_reserved`) and mentions reserved stock, e.g. "Basmati Rice 25kg: 42 bags in stock, 8 reserved, 34 free to sell, at rack Aisle 3 - Rack B4." Reply `data`: `{ items: [{ sku, item_name, qty_available, qty_reserved, qty_sellable, unit, reorder_level, rack_location, is_low_stock, expiry_date }], count }`.

<!-- BEGIN GENERATED:tool:check_inventory -->
```json
{
  "name": "check_inventory",
  "description": "Check how much stock the warehouse has of an item, or list the items that are running low. Call this whenever the caller asks about stock, quantity, availability or low stock. For one item, give its name in 'query'. To list all low items, set check_low_stock to true and pass query as 'none'. Never guess a quantity.",
  "pre_call_message": "Let me check the stock for you.",
  "parameters": {
    "type": "object",
    "properties": {
      "query": {
        "type": "string",
        "description": "Item name or SKU the caller asked about, e.g. 'basmati rice'. Pass 'none' when asking for low stock."
      },
      "check_low_stock": {
        "type": "boolean",
        "description": "True only when the caller asks which items are running low or below reorder level. Otherwise false."
      },
      "contact_number": {
        "type": "string",
        "description": "The caller's phone number. Pass the caller's number exactly as your instructions say (the Caller phone, or the to/from number), in +91 format, unchanged."
      }
    },
    "required": ["query", "check_low_stock", "contact_number"]
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "url": "<TUNNEL_URL>/api/tools/check-inventory",
    "api_token": "Bearer <BOLNA_WEBHOOK_SECRET>",
    "headers": {
      "x-bolna-secret": "<BOLNA_WEBHOOK_SECRET>"
    },
    "param": {
      "query": "%(query)s",
      "check_low_stock": "%(check_low_stock)s",
      "contact_number": "%(contact_number)s"
    }
  }
}
```
<!-- END GENERATED:tool:check_inventory -->

### 6.2 `log_stock_movement`

Server reads: `type` (case does not matter, `inward` works), `sku` or `item` (also `item_name`, `query`, `product`), `qty` (also `quantity`), `to_location` (also `location`, `rack`), `reason`, `reference`.

Rules in the code:

- `INWARD`: needs item and `qty`.
- `DAMAGE`: needs item, `qty` and a `reason`.
- `TRANSFER`: needs item and `to_location`. `qty` is ignored.
- `DAMAGE` may not exceed `qty_available`. Reserved stock (`qty_reserved`) is never changed.
- Only owner and floor_staff can use it.

Reply `data`: `{ movement: { id, type, sku, qty, from_location, to_location, reason, reference, performed_by, source, created_at }, item: { sku, item_name, qty_available, qty_reserved, qty_sellable, unit, reorder_level, rack_location, is_low_stock, expiry_date } }`.

<!-- BEGIN GENERATED:tool:log_stock_movement -->
```json
{
  "name": "log_stock_movement",
  "description": "Record a stock change in the warehouse register. Call this when the caller says stock came in (INWARD), some stock is damaged (DAMAGE), or an item moved to another rack (TRANSFER). type must be exactly one of INWARD, DAMAGE or TRANSFER. INWARD and DAMAGE need a quantity. DAMAGE also needs a reason, so ask for it if the caller did not say. TRANSFER needs the new rack in to_location. Do not call this just to check stock.",
  "pre_call_message": "One moment, I am recording that.",
  "parameters": {
    "type": "object",
    "properties": {
      "type": {
        "type": "string",
        "description": "Kind of entry. Exactly one of: INWARD (stock received), DAMAGE (broken or spoiled stock), TRANSFER (moved to another rack)."
      },
      "item": {
        "type": "string",
        "description": "Item name or SKU, e.g. 'sugar 50kg'."
      },
      "qty": {
        "type": "integer",
        "description": "Whole number of units. Required for INWARD and DAMAGE. Pass 0 for TRANSFER."
      },
      "to_location": {
        "type": "string",
        "description": "New rack location, e.g. 'Aisle 2 - Rack A2'. Only for TRANSFER; otherwise pass 'none'."
      },
      "reason": {
        "type": "string",
        "description": "Why the stock changed, e.g. 'torn bags'. Required for DAMAGE; otherwise pass 'none'."
      },
      "contact_number": {
        "type": "string",
        "description": "The caller's phone number. Pass the caller's number exactly as your instructions say (the Caller phone, or the to/from number), in +91 format, unchanged."
      }
    },
    "required": ["type", "item", "qty", "to_location", "reason", "contact_number"]
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "url": "<TUNNEL_URL>/api/tools/log-stock-movement",
    "api_token": "Bearer <BOLNA_WEBHOOK_SECRET>",
    "headers": {
      "x-bolna-secret": "<BOLNA_WEBHOOK_SECRET>"
    },
    "param": {
      "type": "%(type)s",
      "item": "%(item)s",
      "qty": "%(qty)s",
      "to_location": "%(to_location)s",
      "reason": "%(reason)s",
      "contact_number": "%(contact_number)s"
    }
  }
}
```
<!-- END GENERATED:tool:log_stock_movement -->

`qty`, `to_location` and `reason` are optional in the schema on purpose. The server asks a spoken follow-up question if one that is needed is missing. If you prefer the LLM to ask first, add `"qty"` to `required` (but then TRANSFER will also ask for it).

### 6.3 `draft_invoice`

Server reads: `customer` (also `customer_name`, `customer_id`), `items`. Owner only.

The draft refuses quantities above the stock that is free to sell (`qty_available` minus `qty_reserved`). Place of supply comes from the customer's GSTIN: Maharashtra customers get CGST + SGST, others IGST. Reply `data`: `{ authorized, invoice_id, invoice_number, status, customer_id, customer_name, items: [{ sku, item_name, qty, line_total }], subtotal, gst_total, total, warnings }` (money as text, e.g. `"13039.20"`).

`items` is plain text. The server accepts: `Basmati Rice 25kg x 5, Tur Dal x 2`, `5 x Tur Dal`, `5 Tur Dal`, `Tur Dal - 2`, `Tur Dal: 2`. Lines are split on commas, semicolons, new lines or "and". Quantities `one` to `twenty` as words also work. Quantities must be whole numbers.

<!-- BEGIN GENERATED:tool:draft_invoice -->
```json
{
  "name": "draft_invoice",
  "description": "Create a DRAFT GST invoice for a customer. Call this when the owner asks to make, create or draft an invoice or bill. You need the customer name and the items with quantities. Pass items as one plain text string, each item followed by 'x' and a whole-number quantity, separated by commas, for example 'Basmati Rice 25kg x 5, Tur Dal x 2'. This does not change stock. After it succeeds, read the total to the caller and ask if they want to finalize it.",
  "pre_call_message": "Let me prepare that invoice.",
  "parameters": {
    "type": "object",
    "properties": {
      "customer": {
        "type": "string",
        "description": "Customer name, e.g. 'Sharma Traders'."
      },
      "items": {
        "type": "string",
        "description": "Plain text list of items with quantities, e.g. 'Basmati Rice 25kg x 5, Tur Dal x 2'. Use commas between items."
      },
      "contact_number": {
        "type": "string",
        "description": "The caller's phone number. Pass the caller's number exactly as your instructions say (the Caller phone, or the to/from number), in +91 format, unchanged."
      }
    },
    "required": ["customer", "items", "contact_number"]
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "url": "<TUNNEL_URL>/api/tools/draft-invoice",
    "api_token": "Bearer <BOLNA_WEBHOOK_SECRET>",
    "headers": {
      "x-bolna-secret": "<BOLNA_WEBHOOK_SECRET>"
    },
    "param": {
      "customer": "%(customer)s",
      "items": "%(items)s",
      "contact_number": "%(contact_number)s"
    }
  }
}
```
<!-- END GENERATED:tool:draft_invoice -->

### 6.4 `finalize_invoice`

Server reads: `invoice_number` (also `invoice_id`, `invoiceNumber`, `invoiceId`). Owner only. Finalizing updates stock (`qty_available`) and writes SALE movements. Reply `data`: `{ authorized, invoice_id, invoice_number, status, total, finalized_at, low_stock_after: [{ sku, item_name, qty_available, reorder_level }] }`.

<!-- BEGIN GENERATED:tool:finalize_invoice -->
```json
{
  "name": "finalize_invoice",
  "description": "Finalize a draft invoice so it becomes official and stock is reduced. Call this ONLY after draft_invoice succeeded and the caller clearly said yes to finalizing. Pass the invoice number that draft_invoice gave you, for example 'INV/2026-27/0003'. Never call this without the caller's confirmation.",
  "pre_call_message": "Finalizing the invoice now.",
  "parameters": {
    "type": "object",
    "properties": {
      "invoice_number": {
        "type": "string",
        "description": "Invoice number of the draft, exactly as returned by draft_invoice, e.g. 'INV/2026-27/0003'."
      },
      "contact_number": {
        "type": "string",
        "description": "The caller's phone number. Pass the caller's number exactly as your instructions say (the Caller phone, or the to/from number), in +91 format, unchanged."
      }
    },
    "required": ["invoice_number", "contact_number"]
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "url": "<TUNNEL_URL>/api/tools/finalize-invoice",
    "api_token": "Bearer <BOLNA_WEBHOOK_SECRET>",
    "headers": {
      "x-bolna-secret": "<BOLNA_WEBHOOK_SECRET>"
    },
    "param": {
      "invoice_number": "%(invoice_number)s",
      "contact_number": "%(contact_number)s"
    }
  }
}
```
<!-- END GENERATED:tool:finalize_invoice -->

Heads up: the spoken reply says the number without slashes ("INV 2026-27 0003"). The server matches invoice numbers loosely (case and punctuation are ignored), so either form works.

### If the agent says it cannot recognise your number

The tools got no usable `contact_number`. Check `caller_phone` on the `tool` rows in `metrics_logs.json`. The most reliable fix for calls started from the Bolna dashboard is to add `{ "contact_number": "+91XXXXXXXXXX" }` to the call's user data; otherwise the prompt falls back to `{to_number}` / `{from_number}`. The number must match a `staff_users.phone` (last 10 digits).

---

## 7. Execution webhook

In the agent: **Extractions tab → "Push execution data to webhook"**.

- **Webhook URL:** `<TUNNEL_URL>/api/bolna/post-call-webhook`
- Turn on **Add headers** and add `x-bolna-secret` = `<BOLNA_WEBHOOK_SECRET>`.
- Leave **Trigger on statuses** at all statuses. Bolna sends a POST on every status change.

Bolna does not sign webhooks. Bolna's source IPs are `13.203.39.153`, `13.126.9.249` and `13.202.133.53`. We do not allowlist them yet; the secret header is the only protection.

What we store (in `src/stubs/metrics_logs.json`, shown on the dashboard metrics):

- **One audit entry per call** (`kind: "webhook"`, `action: "post_call"`, keyed by `meta.execution_id`). It is updated on each status change. A finished status (`completed`, `failed`, ...) is never overwritten by a late earlier one. `meta.status_history` lists the statuses seen.
- Stored `meta` fields: `status`, `agent_id`, `termination_reason`, `error_message`, `duration_sec`, `total_cost_cents`, `transcript` (cut at 4000 characters, `transcript_truncated`), `summary`, `extracted_data`, `call_type`, `from_number`, `to_number`, `recording_url`, `hangup_by`, `hangup_reason`.
- **Pre-call entries** (`action: "pre_call"`): an `in-progress` delivery with extra top-level fields is stored separately, with those fields in `meta.custom_fields`.
- Tool calls are logged too (`kind: "tool"`, with `latency_ms`, `success`, `caller_phone`).
- `success` is false only for `failed`, `error` and `balance-low`.

Check delivery in Bolna: **Analytics → Webhook delivery**. The **Send test** button posts a sample completed payload.

---

## 8. Web calls from the React app

Install the SDK: `npm i @bolna/web-call`.

Our route needs our JWT. The server builds `user_data` itself from the logged-in user; a client body is ignored. The agent gets the same prompt variables as an inbound phone call (section 4): `authorized`, `caller_name`, `caller_role`, `warehouse_name`, `permissions`, `contact_number`, plus `user_id`. So the prompt in section 5 works for web calls unchanged.

```js
import { BolnaWebCall } from "@bolna/web-call";

const API = import.meta.env.VITE_API_URL; // e.g. http://localhost:4000

const call = new BolnaWebCall({
  getSession: async () => {
    const r = await fetch(API + "/api/bolna/web-call-session", {
      method: "POST",
      headers: { Authorization: "Bearer " + jwt },
    });
    if (!r.ok) throw new Error("Could not start the call: " + r.status);
    return r.json();
  },
});

// Must run inside a click handler (browser audio rules).
button.addEventListener("click", () => call.start());
```

- Sessions last about 120 seconds and are single use. Ask for a new one for each call.
- Our route returns Bolna's body and status unchanged. A 429 means Bolna is at capacity.
- Our own errors use `{ success: false, error }`: 401 no JWT, 503 Bolna not configured (missing API key or agent id), 504 timeout, 502 Bolna unreachable, Bolna 5xx, or Bolna rejected our API key (401/403).
- For how the SDK reports errors, check the SDK reference.

Tools work in web calls because `contact_number` is in `user_data` (see section 6).

---

## 9. Outbound alerts

`POST /api/bolna/outbound-alert` needs a JWT of a user with `call:outbound` (the owner has it). It returns HTTP 202.

Fields: `recipient_phone_number` (also `phone`), `alert_type` (`low_stock`, `supplier_delivery_check` or `custom`), optional `message`, `sku`, `context` (an object).

```bash
# Low stock for one item
curl -X POST <TUNNEL_URL>/api/bolna/outbound-alert \
  -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
  -d '{"recipient_phone_number":"+91XXXXXXXXXX","alert_type":"low_stock","sku":"<SKU>"}'

# Low stock summary (no sku: lists up to 10 low items)
curl -X POST <TUNNEL_URL>/api/bolna/outbound-alert \
  -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
  -d '{"recipient_phone_number":"+91XXXXXXXXXX","alert_type":"low_stock"}'

# Ask a supplier about a delivery (uses open purchase orders for that phone)
curl -X POST <TUNNEL_URL>/api/bolna/outbound-alert \
  -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
  -d '{"recipient_phone_number":"+91XXXXXXXXXX","alert_type":"supplier_delivery_check"}'

# Custom message (message is required for this type)
curl -X POST <TUNNEL_URL>/api/bolna/outbound-alert \
  -H "Authorization: Bearer <JWT>" -H "Content-Type: application/json" \
  -d '{"recipient_phone_number":"+91XXXXXXXXXX","alert_type":"custom","message":"Truck arrives at 5 pm, please clear gate 2."}'
```

A bare 10-digit number gets `+91` added.

The agent receives these `user_data` prompt variables:

- Always: `alert_type`, `message` (null if none), `contact_number` (the recipient, E.164), `triggered_by` (name of the user who triggered it), `warehouse_name`, plus any keys you sent in `context`.
- `low_stock` with `sku`: `sku`, `item_name`, `qty_available`, `qty_reserved`, `qty_sellable`, `reorder_level`, `rack_location`, `unit`. (Inventory has no supplier column, so there is no supplier name here.)
- `low_stock` without `sku`: `low_stock_count`, `low_stock_items` (a list), `low_stock_summary` (text like `Sugar 50kg (6/10); Mango Drink 600ml Case (24) (4/20)`).
- `supplier_delivery_check`: `open_purchase_orders` (a list of `{ po_number, supplier_name, total, created_at, items }`, the OPEN POs whose `supplier_phone` matches the recipient), and `supplier_name` when a PO matches.

Use the text ones in the prompt (`low_stock_summary`, `item_name`, `supplier_name`, `message`). Lists and objects may not substitute cleanly.

These variable names were camelCase before the schema refactor (`lowStockSummary`, `itemName`, `qtyAvailable`, `supplierName`). If your agent prompt still uses those, update it to the names above.

Prompt line to add for outbound calls:

```text
If {alert_type} has a value, this is an outbound alert call from {warehouse_name} triggered by {triggered_by}. Say who you are and why you are calling in one sentence, then follow the alert type: low_stock -> use {low_stock_summary} (or {item_name} with {qty_available}); supplier_delivery_check -> ask {supplier_name} when the open order will arrive; custom -> say {message}.
```

On a **trial account** Bolna only calls verified numbers. You will see: `Trial accounts can only make calls to verified phone numbers.` Verify the number in Bolna, or upgrade.

---

## 10. First test call checklist

1. Server running (`npm run dev`), tunnel running, `<TUNNEL_URL>/health` answers.
2. All 6 Bolna URLs updated to the current `<TUNNEL_URL>` (section 3).
3. Test caller lookup:
   ```bash
   curl -s -H "Authorization: Bearer <BOLNA_WEBHOOK_SECRET>" \
     "<TUNNEL_URL>/api/bolna/caller-lookup?contact_number=%2B91XXXXXXXXXX"
   ```
   Expect the JSON from section 4. A wrong secret gives 401.
4. Test one tool (with a number from `staff_users.json`, e.g. the owner `+919876543210`):
   ```bash
   curl -s -X POST <TUNNEL_URL>/api/tools/check-inventory \
     -H "x-bolna-secret: <BOLNA_WEBHOOK_SECRET>" -H "Content-Type: application/json" \
     -d '{"query":"basmati rice","check_low_stock":"False","contact_number":"+919876543210"}'
   ```
   Expect `{"success":true,"message":"...","data":{...}}`.
5. Make a real call (phone call from a number in `staff_users.json`, or a web call) and say:
   - "How much basmati rice do we have?"
   - "Log 2 bags of sugar as damaged, torn bags."
   - "Draft an invoice for Sharma Traders: 5 Basmati Rice, 2 Toor Dal." (owner only)
   - "Finalize it."
6. After the call check:
   - `src/stubs/metrics_logs.json` has one `webhook` / `post_call` entry for the call (status `completed`, with transcript) and `tool` entries for `check_inventory`, `log_stock_movement`, `draft_invoice`, `finalize_invoice`.
   - Did `contact_number` arrive? Tool entries should show your number in `caller_phone`, with `meta.reason` not `unknown_caller` / `unauthorized`. If `caller_phone` is empty, see "If the agent says it cannot recognise your number" in section 6.
   - Did optional fields arrive as "None"? That is fine, the server treats them as missing. But check the agent did not read "None" out loud.
   - Tool speed: check `latency_ms` on the tool entries. Keep them well under a second or two so the caller does not wait.
   - Stock changes: `src/stubs/inventory.json` and `src/stubs/stock_movements.json`.
   - In Bolna: Analytics → Webhook delivery shows 2xx.

---

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Tool or webhook returns 401 `Invalid Bolna secret` | Wrong secret, the tool's `api_token` / `x-bolna-secret` header is missing in the tool JSON, or the webhook's "Add headers" is off | Compare with `.env`. Re-paste the header. Restart the server after changing `.env`. |
| Caller lookup 401 | Auth token field in Bolna differs from `BOLNA_WEBHOOK_SECRET` | Re-enter the token. |
| Agent says "could not recognise your number" for a known user | `contact_number` is not reaching the tools (empty or "None"), or the number in `staff_users.json` does not match | Check `caller_phone` in `metrics_logs.json`. See "If the agent says it cannot recognise your number" in section 6. Check `phone` in `staff_users.json`. Matching uses the last 10 digits. |
| Known caller treated as Guest in the greeting | Caller lookup not set up, wrong URL, or took over 3 s | Re-check section 4. Test the curl. |
| "only the warehouse owner can create invoices" | Caller's role is not owner | Use the owner's number. |
| "only warehouse floor staff and the owner can record stock changes" | Caller is an accountant | Use the owner or floor staff. |
| Tools never get called / old URL errors | Tunnel URL changed | Update the 6 URLs (section 3). |
| Webhook entries missing | Tunnel URL changed, "Add headers" off, or webhook URL typo | Check Analytics → Webhook delivery in Bolna for the status code. |
| Call stays in the log as `in-progress` | Final `completed` delivery never arrived | Same checks as the row above. |
| Web call button fails with 401 | JWT missing or expired | Log in again. |
| Web call 503 `Bolna is not configured` | `BOLNA_API_KEY` or `BOLNA_AGENT_ID` empty | Set both, restart. |
| Web call 429 | Bolna at capacity | Try again shortly. |
| Outbound alert says `Trial accounts can only make calls to verified phone numbers.` | Trial account, number not verified | Verify the number in Bolna. |
| Outbound alert 403 | User has no `call:outbound` permission | Log in as the owner. |
| Outbound alert 400 | Bad `alert_type`, missing `message` for `custom`, bad phone | Read the error message in the response. |
| Agent reads "None" aloud | The prompt tells it to repeat tool arguments | Tell it to use only the tool's `message`. |
