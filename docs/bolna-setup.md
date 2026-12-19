# Bolna setup guide (BolStock)

Follow this top to bottom to connect the Bolna phone agent to this API. Every field name below is the one the server reads.

Placeholders you must replace:

- `<TUNNEL_URL>`: your public URL, e.g. `https://abc-def.trycloudflare.com` (no trailing slash)
- `<BOLNA_WEBHOOK_SECRET>`: the value of `BOLNA_WEBHOOK_SECRET` in your `.env`
- `<JWT>`: a login token from `POST /api/auth/login`

---

## 1. What talks to what

| Bolna feature | Our endpoint | Auth |
| --- | --- | --- |
| Inbound caller identification | `GET /api/bolna/caller-lookup` | `Authorization: Bearer <BOLNA_WEBHOOK_SECRET>` |
| Custom function `check_inventory` | `POST /api/tools/check-inventory` | `x-bolna-secret: <BOLNA_WEBHOOK_SECRET>` |
| Custom function `log_stock_movement` | `POST /api/tools/log-stock-movement` | `x-bolna-secret` |
| Custom function `draft_invoice` | `POST /api/tools/draft-invoice` | `x-bolna-secret` |
| Custom function `finalize_invoice` | `POST /api/tools/finalize-invoice` | `x-bolna-secret` |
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
2. Replace the fake seed phone numbers in `src/stubs/users.json` (`contact_number`) with real numbers. The seed ones (`+910000000001`, `...02`, `...03`) can never ring.
   - Use the format `+91XXXXXXXXXX`.
   - Demo roles: Rajesh Patel = owner, Suresh Yadav = floor_staff, Priya Shah = accountant.
   - On a Bolna **trial account**, verify each number in Bolna first. Trial accounts can only call verified numbers.
3. Restart the server after editing `.env`.

Who can do what by phone:

| Role | check stock | log stock movement | draft / finalize invoice |
| --- | --- | --- | --- |
| owner | yes | yes | yes |
| floor_staff | yes | yes | no |
| accountant | yes | no | no |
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

- **The URL changes every time you restart `cloudflared`.** Then update these 6 places in Bolna:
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
  "caller_name": "Rajesh Patel",
  "caller_role": "owner",
  "warehouse_name": "Shree Ganesh Godown",
  "permissions": "inventory:read,inventory:write,stock:inward,stock:damage,stock:transfer,invoice:draft,invoice:finalize,po:create,call:outbound,metrics:read",
  "contact_number": "+910000000001"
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
  "contact_number": "+919876543210"
}
```

`authorized` is the **string** `"true"` or `"false"`, not a boolean.

We chose **not** to turn on "Allow incoming phone calls only from the chosen database". Unknown callers still get through as Guest, and the tools politely refuse them. Turning the toggle on would reject callers when the reply is `{}`, but our server never returns `{}`.

---

## 5. Agent system prompt

Paste this into the agent prompt and adjust the wording to taste.

```text
You are BolStock, the phone assistant of {warehouse_name}, a warehouse in India.
You are speaking with {caller_name}. Their role is {caller_role}.
Today is {current_date}, time {current_time} ({timezone}).

Rules:
- Speak in short, plain sentences. You may mix Hindi and English the way the caller does.
- For any question about stock, always use a tool. Never guess a quantity, a price or an invoice number.
- To check stock, use check_inventory. To record stock coming in, damaged or moved, use log_stock_movement.
- To create an invoice, use draft_invoice, then read the total back and ask "Shall I finalize it?".
  Only call finalize_invoice after the caller clearly says yes.
- Every tool answers with "success" and "message". Read the "message" back to the caller in your own natural words.
  Do not read out JSON, SKUs or slashes.
- If "success" is false, say what the message says and offer the next step (for example, ask for the missing detail).
- Never ask the caller for their phone number. It is already known.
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
- low_stock: tell them which items are low using {lowStockSummary} or {itemName} and {qtyAvailable}, and ask if a purchase order is needed.
- supplier_delivery_check: ask the supplier ({supplierName}) when the open order will be delivered.
- custom: say exactly what is in {message}.
```

Prompt variables available: `{agent_id}`, `{execution_id}`, `{call_sid}`, `{from_number}`, `{to_number}`, `{current_date}`, `{current_time}`, `{timezone}`. On an inbound call `from_number` is the caller. On an outbound call `to_number` is the person you called.

Turn on the agent's **call summary** toggle if you want `summary` filled in the stored webhook data.

---

## 6. The four custom functions

Add each one in the agent's **Tools tab** as a custom function. Paste the JSON as is, then replace `<TUNNEL_URL>` and `<BOLNA_WEBHOOK_SECRET>`.

Notes on the format:

- `key` must be exactly `custom_task`. `method` is GET or POST only. POST sends `param` as a JSON body.
- Parameter types are only `string`, `integer`, `number`, `boolean`.
- Names in `param` (`%(name)s`) must match `properties` exactly.
- Enums may not be supported, so allowed values are written in the description.
- Optional params may arrive as an empty string or `"None"`. The server treats those as missing.
- `contact_number` is a prompt variable from the caller lookup or web call. We reference it in `param` and do not list it in `properties`. The Bolna docs do not confirm this works. **If the first test call shows `contact_number` arriving empty or as `"None"`, use the fallback at the end of this section.**
- Quantities: we use `%(qty)s` (string format) on purpose. The server accepts a number or a numeric string, and `%(qty)i` can break when the value is missing (a transfer has no quantity).
- Booleans: `%(check_low_stock)s` sends `True` / `False`. The server reads that fine.

### 6.1 `check_inventory`

Server reads: `query` (also `item`, `item_name`), `check_low_stock`.

```json
{
  "name": "check_inventory",
  "description": "Check how much stock the warehouse has of an item, or list the items that are running low. Call this whenever the caller asks about stock, quantity, availability or low stock. For one item, give its name in 'query'. To list all low items, set check_low_stock to true and leave query empty. Never guess a quantity.",
  "pre_call_message": "Let me check the stock for you.",
  "parameters": {
    "type": "object",
    "properties": {
      "query": {
        "type": "string",
        "description": "Item name or SKU the caller asked about, e.g. 'basmati rice'. Leave empty when asking for low stock."
      },
      "check_low_stock": {
        "type": "boolean",
        "description": "True only when the caller asks which items are running low or below reorder level. Otherwise false."
      }
    },
    "required": []
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "url": "<TUNNEL_URL>/api/tools/check-inventory",
    "api_token": null,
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

### 6.2 `log_stock_movement`

Server reads: `type` (case does not matter, `inward` works), `sku` or `item` (also `item_name`, `query`, `product`), `qty` (also `quantity`), `to_location` (also `location`, `rack`), `reason`, `reference`.

Rules in the code:

- `INWARD`: needs item and `qty`.
- `DAMAGE`: needs item, `qty` and a `reason`.
- `TRANSFER`: needs item and `to_location`. `qty` is ignored.
- Only owner and floor_staff can use it.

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
        "description": "Whole number of units. Required for INWARD and DAMAGE. Not needed for TRANSFER."
      },
      "to_location": {
        "type": "string",
        "description": "New rack location, e.g. 'B-12'. Only for TRANSFER."
      },
      "reason": {
        "type": "string",
        "description": "Why the stock changed, e.g. 'torn bags'. Required for DAMAGE."
      }
    },
    "required": ["type", "item"]
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "url": "<TUNNEL_URL>/api/tools/log-stock-movement",
    "api_token": null,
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

`qty`, `to_location` and `reason` are optional in the schema on purpose. The server asks a spoken follow-up question if one that is needed is missing. If you prefer the LLM to ask first, add `"qty"` to `required` (but then TRANSFER will also ask for it).

### 6.3 `draft_invoice`

Server reads: `customer` (also `customer_name`, `customer_id`), `items`. Owner only.

`items` is plain text. The server accepts: `Basmati Rice 25kg x 5, Tur Dal x 2`, `5 x Tur Dal`, `5 Tur Dal`, `Tur Dal - 2`, `Tur Dal: 2`. Lines are split on commas, semicolons, new lines or "and". Quantities `one` to `twenty` as words also work. Quantities must be whole numbers.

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
        "description": "Customer name, e.g. 'Patel Super Mart'."
      },
      "items": {
        "type": "string",
        "description": "Plain text list of items with quantities, e.g. 'Basmati Rice 25kg x 5, Tur Dal x 2'. Use commas between items."
      }
    },
    "required": ["customer", "items"]
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "url": "<TUNNEL_URL>/api/tools/draft-invoice",
    "api_token": null,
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

### 6.4 `finalize_invoice`

Server reads: `invoice_number` (also `invoice_id`, `invoiceNumber`, `invoiceId`). Owner only. Finalizing updates stock.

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
      }
    },
    "required": ["invoice_number"]
  },
  "key": "custom_task",
  "value": {
    "method": "POST",
    "url": "<TUNNEL_URL>/api/tools/finalize-invoice",
    "api_token": null,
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

Heads up: the spoken reply says the number without slashes ("INV 2026-27 0003"). The server matches invoice numbers loosely (case and punctuation are ignored), so either form works.

### Fallback if `contact_number` arrives empty or "None"

Add this to `properties` in **all four** functions (keep the `param` line as is):

```json
"contact_number": {
  "type": "string",
  "description": "Caller's phone number. Already known from the call context; never ask the caller for it."
}
```

Do not add it to `required`.

---

## 7. Execution webhook

In the agent: **Extractions tab → "Push execution data to webhook"**.

- **Webhook URL:** `<TUNNEL_URL>/api/bolna/post-call-webhook`
- Turn on **Add headers** and add `x-bolna-secret` = `<BOLNA_WEBHOOK_SECRET>`.
- Leave **Trigger on statuses** at all statuses. Bolna sends a POST on every status change.

Bolna does not sign webhooks. Bolna's source IPs are `13.203.39.153`, `13.126.9.249` and `13.202.133.53`. We do not allowlist them yet; the secret header is the only protection.

What we store (in `src/stubs/metrics_logs.json`, shown on the dashboard metrics):

- **One audit entry per call** (`kind: "webhook"`, `action: "post_call"`). It is updated on each status change. A finished status (`completed`, `failed`, ...) is never overwritten by a late earlier one. `meta.statusHistory` lists the statuses seen.
- Stored fields: status, agent id, termination reason, error message, duration (seconds), total cost (cents), transcript (cut at 4000 characters), summary, extracted data, call type, from/to numbers, recording URL, hangup info.
- **Pre-call entries** (`action: "pre_call"`): an `in-progress` delivery with extra top-level fields is stored separately, with those fields in `meta.customFields`.
- Tool calls are logged too (`kind: "tool"`, with `latencyMs`, `success`, `callerPhone`).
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
- `low_stock` with `sku`: `sku`, `itemName`, `qtyAvailable`, `reorderLevel`, `rackLocation`, `supplierName`.
- `low_stock` without `sku`: `lowStockCount`, `lowStockItems` (a list), `lowStockSummary` (text like `Sugar 50kg (4/10); Tur Dal (2/5)`).
- `supplier_delivery_check`: `openPurchaseOrders` (a list), and `supplierName` when a PO matches.

Use the text ones in the prompt (`lowStockSummary`, `itemName`, `supplierName`, `message`). Lists and objects may not substitute cleanly.

Prompt line to add for outbound calls:

```text
If {alert_type} has a value, this is an outbound alert call from {warehouse_name} triggered by {triggered_by}. Say who you are and why you are calling in one sentence, then follow the alert type: low_stock -> use {lowStockSummary} (or {itemName} with {qtyAvailable}); supplier_delivery_check -> ask {supplierName} when the open order will arrive; custom -> say {message}.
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
4. Test one tool (with a real number from `users.json`):
   ```bash
   curl -s -X POST <TUNNEL_URL>/api/tools/check-inventory \
     -H "x-bolna-secret: <BOLNA_WEBHOOK_SECRET>" -H "Content-Type: application/json" \
     -d '{"query":"basmati rice","check_low_stock":"False","contact_number":"+91XXXXXXXXXX"}'
   ```
   Expect `{"success":true,"message":"...","data":{...}}`.
5. Make a real call (phone call from a number in `users.json`, or a web call) and say:
   - "How much basmati rice do we have?"
   - "Log 5 bags of sugar as damaged, torn bags."
   - "Draft an invoice for Patel Super Mart: 5 Basmati Rice, 2 Tur Dal." (owner only)
   - "Finalize it."
6. After the call check:
   - `src/stubs/metrics_logs.json` has one `webhook` / `post_call` entry for the call (status `completed`, with transcript) and `tool` entries for `check_inventory`, `log_stock_movement`, `draft_invoice`, `finalize_invoice`.
   - Did `contact_number` arrive? Tool entries should show your number in `callerPhone`, with `meta.reason` not `unknown_caller` / `unauthorized`. If `callerPhone` is empty, use the fallback in section 6.
   - Did optional fields arrive as "None"? That is fine, the server treats them as missing. But check the agent did not read "None" out loud.
   - Tool speed: check `latencyMs` on the tool entries. Keep them well under a second or two so the caller does not wait.
   - Stock changes: `src/stubs/inventory.json` and `src/stubs/stock_movements.json`.
   - In Bolna: Analytics → Webhook delivery shows 2xx.

---

## 11. Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Tool or webhook returns 401 `Invalid Bolna secret` | Wrong secret, or the `x-bolna-secret` header is missing in the tool JSON / "Add headers" is off | Compare with `.env`. Re-paste the header. Restart the server after changing `.env`. |
| Caller lookup 401 | Auth token field in Bolna differs from `BOLNA_WEBHOOK_SECRET` | Re-enter the token. |
| Agent says "could not recognise your number" for a known user | `contact_number` is not reaching the tools (empty or "None"), or the number in `users.json` does not match | Check `callerPhone` in `metrics_logs.json`. Use the fallback snippet in section 6. Check the number in `users.json`. Matching uses the last 10 digits. |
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
