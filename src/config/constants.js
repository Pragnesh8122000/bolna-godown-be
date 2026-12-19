export const ROLES = Object.freeze({
  OWNER: 'owner',
  FLOOR_STAFF: 'floor_staff',
  ACCOUNTANT: 'accountant',
});

export const PERMISSIONS = Object.freeze({
  INVENTORY_READ: 'inventory:read',
  INVENTORY_WRITE: 'inventory:write',
  STOCK_INWARD: 'stock:inward',
  STOCK_DAMAGE: 'stock:damage',
  STOCK_TRANSFER: 'stock:transfer',
  INVOICE_DRAFT: 'invoice:draft',
  INVOICE_FINALIZE: 'invoice:finalize',
  PO_CREATE: 'po:create',
  CALL_OUTBOUND: 'call:outbound',
  METRICS_READ: 'metrics:read',
});

export const ALL_PERMISSIONS = Object.freeze(Object.values(PERMISSIONS));

/**
 * Permissions are derived from `staff_users.role` ONLY (the table has no permissions column).
 * Every staff row is active: the table has no active flag.
 */
export const ROLE_PERMISSIONS = Object.freeze({
  [ROLES.OWNER]: ALL_PERMISSIONS,
  [ROLES.FLOOR_STAFF]: Object.freeze([
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.STOCK_INWARD,
    PERMISSIONS.STOCK_DAMAGE,
    PERMISSIONS.STOCK_TRANSFER,
  ]),
  [ROLES.ACCOUNTANT]: Object.freeze([
    PERMISSIONS.INVENTORY_READ,
    PERMISSIONS.INVOICE_DRAFT,
    PERMISSIONS.METRICS_READ,
  ]),
});

/** Permissions of a role (unknown role -> none). Returns a fresh array. */
export const permissionsForRole = (role) => [...(ROLE_PERMISSIONS[role] ?? [])];

export const MOVEMENT_TYPES = Object.freeze({
  INWARD: 'INWARD',
  DAMAGE: 'DAMAGE',
  TRANSFER: 'TRANSFER',
  SALE: 'SALE',
});

/** Permission required to record each manual movement type (SALE is created by invoice finalize). */
export const MOVEMENT_PERMISSION = Object.freeze({
  [MOVEMENT_TYPES.INWARD]: PERMISSIONS.STOCK_INWARD,
  [MOVEMENT_TYPES.DAMAGE]: PERMISSIONS.STOCK_DAMAGE,
  [MOVEMENT_TYPES.TRANSFER]: PERMISSIONS.STOCK_TRANSFER,
});

export const MOVEMENT_SOURCES = Object.freeze({ API: 'api', VOICE: 'voice' });

export const INVOICE_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  FINAL: 'FINAL',
});

export const PO_STATUS = Object.freeze({ OPEN: 'OPEN' });

/** Allowed `inventory.gst_percent` values (stored as numeric text, e.g. "5.00"). */
export const GST_RATES = Object.freeze([0, 5, 12, 18, 28]);
export const DEFAULT_GST_PERCENT = 18;

export const METRICS_MAX_ENTRIES = 5000;
export const EXPIRING_SOON_DAYS = 30;
export const BOLNA_BASE_URL = 'https://api.bolna.ai';

/**
 * HSN codes are NOT stored on `inventory` (the existing table has no such column). They are
 * derived from the item's category (case-insensitive) or a per-SKU override, and snapshotted onto
 * `invoice_items.hsn_code` when a draft is created. Unknown -> null (the PDF prints "-").
 */
export const HSN_BY_CATEGORY = Object.freeze({
  Grains: '1006',
  Rice: '1006',
  Pulses: '0713',
  Oils: '1512',
  Packaging: '4819',
  Sugar: '1701',
  Spices: '0910',
  Dairy: '0405',
  Beverages: '2202',
  Biscuits: '1905',
  Snacks: '1905',
  Salt: '2501',
});

/** Per-SKU HSN overrides (win over the category map). Keys are upper-case SKUs. */
export const HSN_BY_SKU = Object.freeze({});

/** GST state codes (first two digits of a GSTIN) -> state / UT name. */
export const STATE_CODES = Object.freeze({
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  10: 'Bihar',
  11: 'Sikkim',
  12: 'Arunachal Pradesh',
  13: 'Nagaland',
  14: 'Manipur',
  15: 'Mizoram',
  16: 'Tripura',
  17: 'Meghalaya',
  18: 'Assam',
  19: 'West Bengal',
  20: 'Jharkhand',
  21: 'Odisha',
  22: 'Chhattisgarh',
  23: 'Madhya Pradesh',
  24: 'Gujarat',
  26: 'Dadra and Nagar Haveli and Daman and Diu',
  27: 'Maharashtra',
  29: 'Karnataka',
  30: 'Goa',
  31: 'Lakshadweep',
  32: 'Kerala',
  33: 'Tamil Nadu',
  34: 'Puducherry',
  35: 'Andaman and Nicobar Islands',
  36: 'Telangana',
  37: 'Andhra Pradesh',
  38: 'Ladakh',
  97: 'Other Territory',
});

/** The seller on every invoice (the godown itself). Intra-state supply = same state_code. */
export const WAREHOUSE = Object.freeze({
  name: 'Apex Central Godown',
  address: 'Gala 7, Apex Logistics Park, Mumbai-Nashik Highway, Bhiwandi, Thane, Maharashtra 421302',
  gstin: '27AAKCA4821M1Z9',
  state: 'Maharashtra',
  state_code: '27',
});

/** Dev/demo only: PIN seeded for staff rows without a real bcrypt pin_hash (see seedDemoPins). */
export const DEMO_PIN = '1234';

/** Login attempt limits (in-memory, per process). */
export const LOGIN_LIMITS = Object.freeze({
  WINDOW_MS: 15 * 60 * 1000,
  MAX_FAILED_PER_PHONE: 5,
  MAX_FAILED_PER_IP: 20,
});
