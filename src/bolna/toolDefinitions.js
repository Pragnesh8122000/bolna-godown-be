// The four Bolna custom functions (tools), defined once here. Source of truth for:
//   - `npm run bolna:sync`  (pushes them to the agent through Bolna's API: buildApiTools)
//   - `npm run docs:bolna`  (copies the dashboard-style JSON into docs/bolna-setup.md: buildCustomFunctions)
// Edit a tool here, never in the docs. Every name in `body` must be a field the controller reads
// (src/controllers/tools.controller.js, invoiceTools.controller.js) or the caller lookup in
// src/middlewares/bolna.middleware.js (`contact_number`).

/** Bolna fills `%(name)s` placeholders in a tool's `param` template (Python-style formatting). */
export const placeholder = (name) => `%(${name})s`;

/**
 * Fields sent on every call but not listed in `properties` (prompt variables, not LLM arguments).
 * Empty on purpose: Bolna fills `param` with Python `%` formatting, and a placeholder that is neither
 * an LLM argument nor a call variable made the tool fail before any request ("system issue" on the
 * first live call, 2026-12-19). So contact_number is now a required LLM argument (the system prompt
 * gives the model the number), and every property is required (the model passes 'none' / 0 when a
 * field does not apply; cleanToolValue turns 'none' into missing).
 */
export const CONTEXT_FIELDS = Object.freeze([]);

/** Added to every tool: the caller's number, which the system prompt states as "Caller phone". */
export const CONTACT_NUMBER_PROPERTY = Object.freeze({
  type: 'string',
  description: "The caller's phone number. Pass the caller's number exactly as your instructions say (the Caller phone, or the to/from number), in +91 format, unchanged.",
});

export const TOOL_KEY = 'custom_task';

/**
 * name, description, pre_call_message, parameters: exactly what the LLM sees.
 * path: our route. body: the request body fields, in order (each becomes `"field": "%(field)s"`).
 */
const RAW_TOOL_DEFINITIONS = [
    {
      name: 'check_inventory',
      description: "Check how much stock the warehouse has of an item, or list the items that are running low. Call this whenever the caller asks about stock, quantity, availability or low stock. For one item, give its name in 'query'. To list all low items, set check_low_stock to true and pass query as 'none'. Never guess a quantity.",
      pre_call_message: 'Let me check the stock for you.',
      path: '/api/tools/check-inventory',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: "Item name or SKU the caller asked about, e.g. 'basmati rice'. Pass 'none' when asking for low stock.",
          },
          check_low_stock: {
            type: 'boolean',
            description: 'True only when the caller asks which items are running low or below reorder level. Otherwise false.',
          },
        },
        required: [],
      },
      body: ['query', 'check_low_stock', 'contact_number'],
    },
    {
      name: 'log_stock_movement',
      description: 'Record a stock change in the warehouse register. Call this when the caller says stock came in (INWARD), some stock is damaged (DAMAGE), or an item moved to another rack (TRANSFER). type must be exactly one of INWARD, DAMAGE or TRANSFER. INWARD and DAMAGE need a quantity. DAMAGE also needs a reason, so ask for it if the caller did not say. TRANSFER needs the new rack in to_location. Do not call this just to check stock.',
      pre_call_message: 'One moment, I am recording that.',
      path: '/api/tools/log-stock-movement',
      parameters: {
        type: 'object',
        properties: {
          type: {
            type: 'string',
            description: 'Kind of entry. Exactly one of: INWARD (stock received), DAMAGE (broken or spoiled stock), TRANSFER (moved to another rack).',
          },
          item: {
            type: 'string',
            description: "Item name or SKU, e.g. 'sugar 50kg'.",
          },
          qty: {
            type: 'integer',
            description: 'Whole number of units. Required for INWARD and DAMAGE. Pass 0 for TRANSFER.',
          },
          to_location: {
            type: 'string',
            description: "New rack location, e.g. 'Aisle 2 - Rack A2'. Only for TRANSFER; otherwise pass 'none'.",
          },
          reason: {
            type: 'string',
            description: "Why the stock changed, e.g. 'torn bags'. Required for DAMAGE; otherwise pass 'none'.",
          },
        },
        required: ['type', 'item'],
      },
      body: ['type', 'item', 'qty', 'to_location', 'reason', 'contact_number'],
    },
    {
      name: 'draft_invoice',
      description: "Create a DRAFT GST invoice for a customer. Call this when the owner asks to make, create or draft an invoice or bill. You need the customer name and the items with quantities. Pass items as one plain text string, each item followed by 'x' and a whole-number quantity, separated by commas, for example 'Basmati Rice 25kg x 5, Tur Dal x 2'. This does not change stock. After it succeeds, read the total to the caller and ask if they want to finalize it.",
      pre_call_message: 'Let me prepare that invoice.',
      path: '/api/tools/draft-invoice',
      parameters: {
        type: 'object',
        properties: {
          customer: {
            type: 'string',
            description: "Customer name, e.g. 'Sharma Traders'.",
          },
          items: {
            type: 'string',
            description: "Plain text list of items with quantities, e.g. 'Basmati Rice 25kg x 5, Tur Dal x 2'. Use commas between items.",
          },
        },
        required: ['customer', 'items'],
      },
      body: ['customer', 'items', 'contact_number'],
    },
    {
      name: 'finalize_invoice',
      description: "Finalize a draft invoice so it becomes official and stock is reduced. Call this ONLY after draft_invoice succeeded and the caller clearly said yes to finalizing. Pass the invoice number that draft_invoice gave you, for example 'INV/2026-27/0003'. Never call this without the caller's confirmation.",
      pre_call_message: 'Finalizing the invoice now.',
      path: '/api/tools/finalize-invoice',
      parameters: {
        type: 'object',
        properties: {
          invoice_number: {
            type: 'string',
            description: "Invoice number of the draft, exactly as returned by draft_invoice, e.g. 'INV/2026-27/0003'.",
          },
        },
        required: ['invoice_number'],
      },
      body: ['invoice_number', 'contact_number'],
    },
];

/** Every tool gets contact_number, and every property becomes required (see CONTEXT_FIELDS). */
export const TOOL_DEFINITIONS = Object.freeze(
  RAW_TOOL_DEFINITIONS.map((tool) => {
    const properties = { ...tool.parameters.properties, contact_number: { ...CONTACT_NUMBER_PROPERTY } };
    return { ...tool, parameters: { ...tool.parameters, properties, required: Object.keys(properties) } };
  }),
);

export const TOOL_NAMES = Object.freeze(TOOL_DEFINITIONS.map((tool) => tool.name));

// ---------------------------------------------------------------- builders

/** `https://x.example/` -> `https://x.example` */
export const trimUrl = (publicUrl) => String(publicUrl ?? '').trim().replace(/\/+$/, '');

const toolUrl = (publicUrl, tool) => `${trimUrl(publicUrl)}${tool.path}`;
const bodyTemplate = (tool) => Object.fromEntries(tool.body.map((field) => [field, placeholder(field)]));
/** Our server accepts `Authorization: Bearer <secret>` as well as `x-bolna-secret` (hasValidSecret). */
export const bearer = (secret) => `Bearer ${secret}`;

/** Deep copy, so callers can never mutate the definitions. */
const clone = (value) => JSON.parse(JSON.stringify(value));

/**
 * Dashboard-style custom functions (what the Bolna dashboard's "custom function" box takes, and what
 * docs/bolna-setup.md shows): `{ name, description, pre_call_message, parameters, key, value }`.
 * `withHeaders` adds `headers: { 'x-bolna-secret': secret }` (the dashboard form has a headers field).
 */
export function buildCustomFunctions({ publicUrl, secret, withHeaders = false }) {
  return TOOL_DEFINITIONS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    pre_call_message: tool.pre_call_message,
    parameters: clone(tool.parameters),
    key: TOOL_KEY,
    value: {
      method: 'POST',
      url: toolUrl(publicUrl, tool),
      api_token: bearer(secret),
      ...(withHeaders ? { headers: { 'x-bolna-secret': secret } } : {}),
      param: bodyTemplate(tool),
    },
  }));
}

/**
 * API-style tools for `agent_config.tasks[0].tools_config.api_tools`:
 *   { tools: [ { name, description, pre_call_message, parameters, key } ],
 *     tools_params: { <name>: { method, url, api_token, param: '<stringified JSON body template>' } } }
 * `toolsAsString` sends `tools` as a JSON string (Bolna's docs say the LLM gets a JSON string while
 * typing it as an array; the array form is the default, flip it if Bolna rejects it).
 * `withHeaders` adds `headers: { 'x-bolna-secret': secret }` to each tools_params entry (undocumented there).
 */
export function buildApiTools({ publicUrl, secret, toolsAsString = false, withHeaders = false }) {
  const tools = TOOL_DEFINITIONS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    pre_call_message: tool.pre_call_message,
    parameters: clone(tool.parameters),
    key: TOOL_KEY,
  }));
  const tools_params = Object.fromEntries(
    TOOL_DEFINITIONS.map((tool) => [
      tool.name,
      {
        method: 'POST',
        url: toolUrl(publicUrl, tool),
        api_token: bearer(secret),
        ...(withHeaders ? { headers: { 'x-bolna-secret': secret } } : {}),
        param: JSON.stringify(bodyTemplate(tool)),
      },
    ]),
  );
  return { tools: toolsAsString ? JSON.stringify(tools) : tools, tools_params };
}
