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

export const INVOICE_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  FINAL: 'FINAL',
});

export const METRICS_MAX_ENTRIES = 5000;
export const EXPIRING_SOON_DAYS = 30;
export const BOLNA_BASE_URL = 'https://api.bolna.ai';

export const WAREHOUSE = Object.freeze({
  name: 'Shree Ganesh Godown',
  address: 'Plot 42, GIDC Estate, Naroda, Ahmedabad, Gujarat 382330',
  gstin: '24AAKCS4821M1Z6',
  state: 'Gujarat',
  stateCode: '24',
});

/** Dev/demo only: seeded password for every stub user (see seedDemoPasswords). */
export const DEMO_PASSWORD = 'Password@123';
