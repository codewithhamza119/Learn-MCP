// Stockroom Inventory — data layer.
// One Store interface, two implementations:
//   - MemoryStore: in-memory, seeded demo data. Used for local dev + tests.
//   - NeonStore:   Neon Postgres (serverless HTTP driver). Used when DATABASE_URL is set.
// Tenant isolation: EVERY method takes orgId, and EVERY query filters by it.
// The org never comes from tool input — it comes from the authenticated request
// (see src/index.ts). Cross-tenant access is proven impossible by test/tenant.test.ts.

export interface OrgContext {
  orgId: string;
  orgName: string;
  role: "staff" | "manager";
}

export interface Product {
  id: string;
  orgId: string;
  sku: string;
  name: string;
  category: string;
  description: string;
  price: number;
  minQuantity: number;
  unit: string;
  /** Optional barcode (EAN-13/UPC) for scanning; unique per company. */
  barcode?: string;
  /** Preferred supplier for reordering; null = unassigned. */
  supplierId?: string | null;
  createdAt: string;
}

export interface ProductWithStock extends Product {
  totalStock: number;
  reserved: number;
  available: number;
  isLow: boolean;
  isOversold: boolean;
  locations: { locationId: string; locationName: string; quantity: number }[];
}

export interface Location {
  id: string;
  orgId: string;
  name: string;
  parentId: string | null;
}

export interface Supplier {
  id: string;
  orgId: string;
  name: string;
  contact: string;
  terms: string;
}

export interface PurchaseOrderItem {
  productId: string;
  sku: string;
  qty: number;
  unitPrice: number;
}

export interface PurchaseOrder {
  id: string;
  orgId: string;
  supplierId: string;
  supplierName: string;
  status: "draft" | "ordered" | "received" | "cancelled";
  items: PurchaseOrderItem[];
  createdAt: string;
}

export interface StockMovement {
  id: string;
  orgId: string;
  sku: string;
  delta: number;
  reason: string;
  createdAt: string;
}

export interface Order {
  id: string;
  orgId: string;
  sku: string;
  qty: number;
  status: "open" | "paid" | "fulfilled" | "cancelled" | "expired";
  createdAt: string;
}

export interface Dashboard {
  totalProducts: number;
  totalUnits: number;
  totalStockValue: number;
  lowStockCount: number;
  outOfStockCount: number;
  openOrders: number;
  openPurchaseOrders: number;
  oversoldCount: number;
  /** Stock value grouped by category, highest first (analytics extra). */
  valueByCategory: { category: string; value: number; units: number }[];
  /** Top 5 products by stock value. */
  topByValue: { sku: string; name: string; value: number }[];
  /** Most recent stock movements (audit trail preview). */
  recentMovements: StockMovement[];
}

export interface ListProductsOptions {
  search?: string;
  category?: string;
  lowStockOnly?: boolean;
  limit?: number;
  offset?: number;
  /** Sort: name (default), price, stock units, or stock value. */
  sortBy?: "name" | "price" | "stock" | "value";
  minPrice?: number;
  maxPrice?: number;
  inStockOnly?: boolean;
}

export interface UpsertResult {
  product: ProductWithStock;
  created: boolean;
}

export interface Store {
  ensureOrg(org: OrgContext): Promise<void>;
  listProducts(orgId: string, opts?: ListProductsOptions): Promise<{ products: ProductWithStock[]; total: number }>;
  getProduct(orgId: string, sku: string): Promise<ProductWithStock | null>;
  getProductByBarcode(orgId: string, barcode: string): Promise<ProductWithStock | null>;
  addProduct(orgId: string, input: Omit<Product, "id" | "orgId" | "createdAt"> & { initialStock?: number; locationId?: string }): Promise<ProductWithStock>;
  /** Insert a product, or update it if the SKU already exists (CSV import). Stock is only touched when initialStock is given. */
  upsertProduct(orgId: string, input: Omit<Product, "id" | "orgId" | "createdAt"> & { initialStock?: number }): Promise<UpsertResult>;
  adjustStock(orgId: string, sku: string, delta: number, reason: string): Promise<ProductWithStock>;
  moveStock(orgId: string, sku: string, fromLocationId: string, toLocationId: string, qty: number): Promise<ProductWithStock>;
  getLowStock(orgId: string): Promise<ProductWithStock[]>;
  listLocations(orgId: string): Promise<Location[]>;
  listSuppliers(orgId: string): Promise<Supplier[]>;
  addSupplier(orgId: string, input: Omit<Supplier, "id" | "orgId">): Promise<Supplier>;
  createPurchaseOrder(orgId: string, supplierId: string, items: { sku: string; qty: number; unitPrice: number }[]): Promise<PurchaseOrder>;
  listPurchaseOrders(orgId: string): Promise<PurchaseOrder[]>;
  receivePurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder>;
  listMovements(orgId: string, sku?: string, limit?: number): Promise<StockMovement[]>;
  getDashboard(orgId: string): Promise<Dashboard>;
  searchProducts(orgId: string, query: string): Promise<ProductWithStock[]>;
  createOrder(orgId: string, sku: string, qty: number): Promise<Order>;
  cancelOrder(orgId: string, orderId: string): Promise<Order>;
}

export class StockroomError extends Error {
  constructor(
    message: string,
    public code: "not_found" | "validation" | "conflict" | "forbidden" = "validation",
  ) {
    super(message);
    this.name = "StockroomError";
  }
}

// ---------------------------------------------------------------------------
// Seed data — deterministic SKUs so the demo has a rehearsed story.
// ---------------------------------------------------------------------------
export const DEMO_ORG_ID = "org_acme";
export const DEMO_ORG_NAME = "Acme Distributors";

interface SeedProduct {
  sku: string;
  name: string;
  category: string;
  description: string;
  price: number;
  minQuantity: number;
  unit: string;
  /** EAN-13 style barcode for scanning (demo values). */
  barcode: string;
  /** Preferred supplier: "kwt" = Karachi Wholesale Traders, "ldfc" = Lahore Dry Fruit Co. */
  supplier: "kwt" | "ldfc";
  stock: { location: string; qty: number }[];
}

const SEED_PRODUCTS: SeedProduct[] = [
  { sku: "SKU-TEA-001", name: "Green Tea 500g", category: "Beverages", description: "Premium green tea leaves, 500g pack.", price: 4.2, minQuantity: 20, unit: "pack", barcode: "8901234567001", supplier: "kwt", stock: [{ location: "Shelf A1", qty: 145 }] },
  { sku: "SKU-RICE-002", name: "Basmati Rice 5kg", category: "Grains", description: "Aged basmati rice, 5kg bag.", price: 12.5, minQuantity: 30, unit: "bag", barcode: "8901234567002", supplier: "kwt", stock: [{ location: "Shelf A2", qty: 62 }] },
  { sku: "SKU-OIL-003", name: "Cooking Oil 1L", category: "Pantry", description: "Refined cooking oil, 1 litre bottle.", price: 3.8, minQuantity: 25, unit: "bottle", barcode: "8901234567003", supplier: "kwt", stock: [{ location: "Shelf A1", qty: 18 }] },
  { sku: "SKU-SUG-004", name: "Sugar 1kg", category: "Pantry", description: "White refined sugar, 1kg pack.", price: 1.1, minQuantity: 40, unit: "pack", barcode: "8901234567004", supplier: "kwt", stock: [{ location: "Shelf A2", qty: 12 }] },
  { sku: "SKU-SOAP-005", name: "Laundry Soap 2kg", category: "Household", description: "Laundry detergent powder, 2kg box.", price: 5.6, minQuantity: 15, unit: "box", barcode: "8901234567005", supplier: "kwt", stock: [{ location: "Shelf A1", qty: 9 }] },
  { sku: "SKU-FLOUR-006", name: "Wheat Flour 10kg", category: "Grains", description: "Whole wheat flour, 10kg bag.", price: 8.9, minQuantity: 20, unit: "bag", barcode: "8901234567006", supplier: "kwt", stock: [{ location: "Cold Room", qty: 0 }] },
  { sku: "SKU-DATES-007", name: "Premium Dates 1kg", category: "Dry Fruit", description: "Ajwa dates, 1kg box.", price: 15.0, minQuantity: 10, unit: "box", barcode: "8901234567007", supplier: "ldfc", stock: [{ location: "Cold Room", qty: 5 }] },
  { sku: "SKU-ALM-008", name: "Almonds 500g", category: "Dry Fruit", description: "California almonds, 500g pack.", price: 9.4, minQuantity: 10, unit: "pack", barcode: "8901234567008", supplier: "ldfc", stock: [{ location: "Cold Room", qty: 3 }] },
];

const SEED_LOCATIONS = ["Main Warehouse", "Shelf A1", "Shelf A2", "Cold Room"];

const SEED_SUPPLIERS = [
  { name: "Karachi Wholesale Traders", contact: "orders@kwt.example · +92 300 1112223", terms: "Net 30 days. Free delivery over Rs 50,000. Returns within 7 days for damaged goods." },
  { name: "Lahore Dry Fruit Co.", contact: "sales@ldfc.example · +92 321 4445556", terms: "Net 15 days. 2% discount on advance payment. Minimum order Rs 10,000." },
];

// ---------------------------------------------------------------------------
// MemoryStore — in-memory implementation (local dev + tests).
// ---------------------------------------------------------------------------
let idCounter = 0;
function newId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${Date.now().toString(36)}${idCounter.toString(36)}`;
}

interface OrgState {
  products: Map<string, Product>; // key: sku
  locations: Map<string, Location>; // key: name
  stock: Map<string, number>; // key: sku|locationId
  suppliers: Map<string, Supplier>;
  purchaseOrders: Map<string, PurchaseOrder>;
  orders: Map<string, Order>;
  movements: StockMovement[];
}

export class MemoryStore implements Store {
  private orgs = new Map<string, OrgState>();

  private state(orgId: string): OrgState {
    let s = this.orgs.get(orgId);
    if (!s) {
      s = {
        products: new Map(),
        locations: new Map(),
        stock: new Map(),
        suppliers: new Map(),
        purchaseOrders: new Map(),
        orders: new Map(),
        movements: [],
      };
      this.orgs.set(orgId, s);
      this.seed(orgId, s);
    }
    return s;
  }

  private seed(orgId: string, s: OrgState): void {
    for (const name of SEED_LOCATIONS) {
      const loc: Location = { id: newId("loc"), orgId, name, parentId: name === "Main Warehouse" ? null : "loc_main" };
      s.locations.set(name, loc);
    }
    // Suppliers first: seed products reference them as preferred supplier.
    const supplierIds: Record<string, string> = {};
    for (const sup of SEED_SUPPLIERS) {
      const supplier: Supplier = { id: newId("sup"), orgId, ...sup };
      s.suppliers.set(supplier.id, supplier);
      supplierIds[sup.name.includes("Karachi") ? "kwt" : "ldfc"] = supplier.id;
    }
    for (const p of SEED_PRODUCTS) {
      const product: Product = {
        id: newId("prd"), orgId, sku: p.sku, name: p.name, category: p.category,
        description: p.description, price: p.price, minQuantity: p.minQuantity,
        unit: p.unit, barcode: p.barcode, supplierId: supplierIds[p.supplier],
        createdAt: new Date().toISOString(),
      };
      s.products.set(p.sku, product);
      for (const st of p.stock) {
        const loc = s.locations.get(st.location)!;
        s.stock.set(`${p.sku}|${loc.id}`, st.qty);
      }
    }
    // Demo story: one genuine oversell (open order reserves more than stock)
    // and one stale oversell (cancelled order whose reservation must be released).
    const dates = s.products.get("SKU-DATES-007")!;
    const almonds = s.products.get("SKU-ALM-008")!;
    const genuine: Order = { id: "ord_genuine", orgId, sku: dates.sku, qty: 8, status: "open", createdAt: new Date().toISOString() };
    const stale: Order = { id: "ord_stale", orgId, sku: almonds.sku, qty: 6, status: "cancelled", createdAt: new Date().toISOString() };
    s.orders.set(genuine.id, genuine);
    s.orders.set(stale.id, stale);
    // A received PO in history for the demo.
    const sup1 = [...s.suppliers.values()][0];
    const po: PurchaseOrder = {
      id: "po_1001", orgId, supplierId: sup1.id, supplierName: sup1.name,
      status: "ordered",
      items: [
        { productId: s.products.get("SKU-OIL-003")!.id, sku: "SKU-OIL-003", qty: 50, unitPrice: 3.4 },
        { productId: s.products.get("SKU-SUG-004")!.id, sku: "SKU-SUG-004", qty: 100, unitPrice: 0.95 },
      ],
      createdAt: new Date().toISOString(),
    };
    s.purchaseOrders.set(po.id, po);
  }

  async ensureOrg(_org: OrgContext): Promise<void> {
    this.state(_org.orgId);
  }

  private withStock(s: OrgState, p: Product): ProductWithStock {
    let total = 0;
    const locations: ProductWithStock["locations"] = [];
    for (const [key, qty] of s.stock) {
      const [sku, locId] = key.split("|");
      if (sku !== p.sku) continue;
      total += qty;
      const loc = [...s.locations.values()].find((l) => l.id === locId);
      locations.push({ locationId: locId, locationName: loc?.name ?? locId, quantity: qty });
    }
    let reserved = 0;
    for (const o of s.orders.values()) {
      if (o.sku === p.sku && (o.status === "open" || o.status === "paid")) reserved += o.qty;
    }
    const available = total - reserved;
    return {
      ...p, totalStock: total, reserved, available,
      isLow: total < p.minQuantity, isOversold: available < 0, locations,
    };
  }

  async listProducts(orgId: string, opts: ListProductsOptions = {}): Promise<{ products: ProductWithStock[]; total: number }> {
    const s = this.state(orgId);
    let all = [...s.products.values()].map((p) => this.withStock(s, p));
    if (opts.search) {
      const q = opts.search.toLowerCase();
      all = all.filter((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q) || p.category.toLowerCase().includes(q) || (p.barcode ?? "").includes(q));
    }
    if (opts.category) {
      const cat = opts.category.toLowerCase();
      all = all.filter((p) => p.category.toLowerCase() === cat);
    }
    if (opts.lowStockOnly) all = all.filter((p) => p.isLow);
    if (opts.inStockOnly) all = all.filter((p) => p.totalStock > 0);
    if (opts.minPrice !== undefined) all = all.filter((p) => p.price >= opts.minPrice!);
    if (opts.maxPrice !== undefined) all = all.filter((p) => p.price <= opts.maxPrice!);
    switch (opts.sortBy ?? "name") {
      case "price": all.sort((a, b) => a.price - b.price || a.name.localeCompare(b.name)); break;
      case "stock": all.sort((a, b) => b.totalStock - a.totalStock || a.name.localeCompare(b.name)); break;
      case "value": all.sort((a, b) => b.totalStock * b.price - a.totalStock * a.price || a.name.localeCompare(b.name)); break;
      default: all.sort((a, b) => a.name.localeCompare(b.name));
    }
    const total = all.length;
    const offset = opts.offset ?? 0;
    const limit = opts.limit ?? 50;
    return { products: all.slice(offset, offset + limit), total };
  }

  async getProduct(orgId: string, sku: string): Promise<ProductWithStock | null> {
    const s = this.state(orgId);
    const p = s.products.get(sku.toUpperCase());
    return p ? this.withStock(s, p) : null;
  }

  async getProductByBarcode(orgId: string, barcode: string): Promise<ProductWithStock | null> {
    const s = this.state(orgId);
    const code = barcode.trim();
    const p = [...s.products.values()].find((x) => (x.barcode ?? "") === code);
    return p ? this.withStock(s, p) : null;
  }

  async addProduct(orgId: string, input: Omit<Product, "id" | "orgId" | "createdAt"> & { initialStock?: number; locationId?: string }): Promise<ProductWithStock> {
    const s = this.state(orgId);
    const sku = input.sku.toUpperCase();
    if (s.products.has(sku)) throw new StockroomError(`Product with SKU ${sku} already exists.`, "conflict");
    if (input.price < 0) throw new StockroomError("Price cannot be negative.", "validation");
    if (input.minQuantity < 0) throw new StockroomError("Minimum quantity cannot be negative.", "validation");
    if (input.barcode && [...s.products.values()].some((x) => (x.barcode ?? "") === input.barcode)) {
      throw new StockroomError(`Barcode ${input.barcode} is already used by another product.`, "conflict");
    }
    if (input.supplierId && !s.suppliers.has(input.supplierId)) {
      throw new StockroomError(`No supplier with id ${input.supplierId}.`, "not_found");
    }
    const product: Product = { id: newId("prd"), orgId, sku, name: input.name, category: input.category, description: input.description, price: input.price, minQuantity: input.minQuantity, unit: input.unit, barcode: input.barcode, supplierId: input.supplierId ?? null, createdAt: new Date().toISOString() };
    s.products.set(sku, product);
    const locId = input.locationId ?? [...s.locations.values()][0].id;
    const initial = input.initialStock ?? 0;
    if (initial < 0) throw new StockroomError("Initial stock cannot be negative.", "validation");
    s.stock.set(`${sku}|${locId}`, initial);
    if (initial > 0) s.movements.push({ id: newId("mov"), orgId, sku, delta: initial, reason: "initial stock", createdAt: new Date().toISOString() });
    return this.withStock(s, product);
  }

  async upsertProduct(orgId: string, input: Omit<Product, "id" | "orgId" | "createdAt"> & { initialStock?: number }): Promise<UpsertResult> {
    const s = this.state(orgId);
    const sku = input.sku.toUpperCase();
    const existing = s.products.get(sku);
    if (!existing) {
      const created = await this.addProduct(orgId, input);
      return { product: created, created: true };
    }
    if (input.barcode && [...s.products.values()].some((x) => x.sku !== sku && (x.barcode ?? "") === input.barcode)) {
      throw new StockroomError(`Barcode ${input.barcode} is already used by another product.`, "conflict");
    }
    if (input.supplierId && !s.suppliers.has(input.supplierId)) {
      throw new StockroomError(`No supplier with id ${input.supplierId}.`, "not_found");
    }
    existing.name = input.name;
    existing.category = input.category;
    existing.description = input.description;
    existing.price = input.price;
    existing.minQuantity = input.minQuantity;
    existing.unit = input.unit;
    if (input.barcode !== undefined) existing.barcode = input.barcode;
    if (input.supplierId !== undefined) existing.supplierId = input.supplierId;
    const initial = input.initialStock ?? 0;
    if (initial > 0) {
      const locId = [...s.locations.values()][0].id;
      const key = `${sku}|${locId}`;
      s.stock.set(key, (s.stock.get(key) ?? 0) + initial);
      s.movements.push({ id: newId("mov"), orgId, sku, delta: initial, reason: "csv import", createdAt: new Date().toISOString() });
    }
    return { product: this.withStock(s, existing), created: false };
  }

  async adjustStock(orgId: string, sku: string, delta: number, reason: string): Promise<ProductWithStock> {
    const s = this.state(orgId);
    const p = s.products.get(sku.toUpperCase());
    if (!p) throw new StockroomError(`No product with SKU ${sku}.`, "not_found");
    if (!Number.isInteger(delta) || delta === 0) throw new StockroomError("Delta must be a non-zero integer.", "validation");
    const current = this.withStock(s, p);
    if (current.totalStock + delta < 0) {
      throw new StockroomError(`Cannot remove ${-delta} units: only ${current.totalStock} in stock for ${sku}.`, "validation");
    }
    // Adjust the first location holding stock (or the first location for +delta).
    let locId = [...s.locations.values()][0].id;
    for (const l of current.locations) {
      if (delta < 0 && l.quantity > 0) { locId = l.locationId; break; }
    }
    const key = `${p.sku}|${locId}`;
    s.stock.set(key, (s.stock.get(key) ?? 0) + delta);
    s.movements.push({ id: newId("mov"), orgId, sku: p.sku, delta, reason, createdAt: new Date().toISOString() });
    return this.withStock(s, p);
  }

  async moveStock(orgId: string, sku: string, fromLocationId: string, toLocationId: string, qty: number): Promise<ProductWithStock> {
    const s = this.state(orgId);
    const p = s.products.get(sku.toUpperCase());
    if (!p) throw new StockroomError(`No product with SKU ${sku}.`, "not_found");
    if (!Number.isInteger(qty) || qty <= 0) throw new StockroomError("Quantity must be a positive integer.", "validation");
    const fromKey = `${p.sku}|${fromLocationId}`;
    const fromQty = s.stock.get(fromKey) ?? 0;
    if (fromQty < qty) throw new StockroomError(`Only ${fromQty} units at that location; cannot move ${qty}.`, "validation");
    const to = [...s.locations.values()].find((l) => l.id === toLocationId);
    if (!to) throw new StockroomError(`Unknown destination location ${toLocationId}.`, "not_found");
    s.stock.set(fromKey, fromQty - qty);
    const toKey = `${p.sku}|${toLocationId}`;
    s.stock.set(toKey, (s.stock.get(toKey) ?? 0) + qty);
    s.movements.push({ id: newId("mov"), orgId, sku: p.sku, delta: 0, reason: `moved ${qty} to ${to.name}`, createdAt: new Date().toISOString() });
    return this.withStock(s, p);
  }

  async getLowStock(orgId: string): Promise<ProductWithStock[]> {
    const s = this.state(orgId);
    const all = [...s.products.values()].map((p) => this.withStock(s, p));
    return all.filter((p) => p.isLow).sort((a, b) => a.totalStock / a.minQuantity - b.totalStock / b.minQuantity);
  }

  async listLocations(orgId: string): Promise<Location[]> {
    return [...this.state(orgId).locations.values()];
  }

  async listSuppliers(orgId: string): Promise<Supplier[]> {
    return [...this.state(orgId).suppliers.values()];
  }

  async addSupplier(orgId: string, input: Omit<Supplier, "id" | "orgId">): Promise<Supplier> {
    const s = this.state(orgId);
    const supplier: Supplier = { id: newId("sup"), orgId, ...input };
    s.suppliers.set(supplier.id, supplier);
    return supplier;
  }

  async createPurchaseOrder(orgId: string, supplierId: string, items: { sku: string; qty: number; unitPrice: number }[]): Promise<PurchaseOrder> {
    const s = this.state(orgId);
    const supplier = s.suppliers.get(supplierId);
    if (!supplier) throw new StockroomError(`No supplier with id ${supplierId}.`, "not_found");
    if (items.length === 0) throw new StockroomError("A purchase order needs at least one item.", "validation");
    const poItems: PurchaseOrderItem[] = [];
    for (const it of items) {
      const p = s.products.get(it.sku.toUpperCase());
      if (!p) throw new StockroomError(`No product with SKU ${it.sku}.`, "not_found");
      if (!Number.isInteger(it.qty) || it.qty <= 0) throw new StockroomError(`Quantity for ${it.sku} must be a positive integer.`, "validation");
      if (it.unitPrice < 0) throw new StockroomError(`Unit price for ${it.sku} cannot be negative.`, "validation");
      poItems.push({ productId: p.id, sku: p.sku, qty: it.qty, unitPrice: it.unitPrice });
    }
    const po: PurchaseOrder = { id: newId("po"), orgId, supplierId, supplierName: supplier.name, status: "ordered", items: poItems, createdAt: new Date().toISOString() };
    s.purchaseOrders.set(po.id, po);
    return po;
  }

  async listPurchaseOrders(orgId: string): Promise<PurchaseOrder[]> {
    return [...this.state(orgId).purchaseOrders.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async receivePurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder> {
    const s = this.state(orgId);
    const po = s.purchaseOrders.get(poId);
    if (!po) throw new StockroomError(`No purchase order ${poId}.`, "not_found");
    if (po.status === "received") throw new StockroomError(`Purchase order ${poId} was already received — refusing to add stock twice.`, "conflict");
    if (po.status === "cancelled") throw new StockroomError(`Purchase order ${poId} is cancelled and cannot be received.`, "conflict");
    const locId = [...s.locations.values()][0].id;
    for (const it of po.items) {
      const key = `${it.sku}|${locId}`;
      s.stock.set(key, (s.stock.get(key) ?? 0) + it.qty);
      s.movements.push({ id: newId("mov"), orgId, sku: it.sku, delta: it.qty, reason: `received PO ${poId}`, createdAt: new Date().toISOString() });
    }
    po.status = "received";
    return po;
  }

  async listMovements(orgId: string, sku?: string, limit = 20): Promise<StockMovement[]> {
    const s = this.state(orgId);
    const all = sku ? s.movements.filter((m) => m.sku === sku.toUpperCase()) : s.movements;
    return [...all].reverse().slice(0, limit);
  }

  async getDashboard(orgId: string): Promise<Dashboard> {
    const s = this.state(orgId);
    const products = [...s.products.values()].map((p) => this.withStock(s, p));
    const totalUnits = products.reduce((n, p) => n + p.totalStock, 0);
    const totalStockValue = products.reduce((n, p) => n + p.totalStock * p.price, 0);
    const byCat = new Map<string, { value: number; units: number }>();
    for (const p of products) {
      const c = byCat.get(p.category) ?? { value: 0, units: 0 };
      c.value += p.totalStock * p.price;
      c.units += p.totalStock;
      byCat.set(p.category, c);
    }
    const valueByCategory = [...byCat.entries()]
      .map(([category, v]) => ({ category, value: Math.round(v.value * 100) / 100, units: v.units }))
      .sort((a, b) => b.value - a.value);
    const topByValue = [...products]
      .map((p) => ({ sku: p.sku, name: p.name, value: Math.round(p.totalStock * p.price * 100) / 100 }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);
    return {
      totalProducts: products.length,
      totalUnits,
      totalStockValue: Math.round(totalStockValue * 100) / 100,
      lowStockCount: products.filter((p) => p.isLow).length,
      outOfStockCount: products.filter((p) => p.totalStock === 0).length,
      openOrders: [...s.orders.values()].filter((o) => o.status === "open" || o.status === "paid").length,
      openPurchaseOrders: [...s.purchaseOrders.values()].filter((po) => po.status === "ordered").length,
      oversoldCount: products.filter((p) => p.isOversold).length,
      valueByCategory,
      topByValue,
      recentMovements: await this.listMovements(orgId, undefined, 8),
    };
  }

  async searchProducts(orgId: string, query: string): Promise<ProductWithStock[]> {
    const s = this.state(orgId);
    const q = query.toLowerCase().trim();
    if (!q) return [];
    const scored = [...s.products.values()].map((p) => {
      const pws = this.withStock(s, p);
      let score = 0;
      if (p.sku.toLowerCase() === q) score += 100;
      else if (p.sku.toLowerCase().includes(q)) score += 60;
      if (p.name.toLowerCase().includes(q)) score += 40;
      if (p.category.toLowerCase().includes(q)) score += 20;
      if (p.description.toLowerCase().includes(q)) score += 10;
      return { pws, score };
    }).filter((x) => x.score > 0);
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 20).map((x) => x.pws);
  }

  async createOrder(orgId: string, sku: string, qty: number): Promise<Order> {
    const s = this.state(orgId);
    const p = s.products.get(sku.toUpperCase());
    if (!p) throw new StockroomError(`No product with SKU ${sku}.`, "not_found");
    if (!Number.isInteger(qty) || qty <= 0) throw new StockroomError("Quantity must be a positive integer.", "validation");
    const order: Order = { id: newId("ord"), orgId, sku: p.sku, qty, status: "open", createdAt: new Date().toISOString() };
    s.orders.set(order.id, order);
    return order;
  }

  async cancelOrder(orgId: string, orderId: string): Promise<Order> {
    const s = this.state(orgId);
    const o = s.orders.get(orderId);
    if (!o) throw new StockroomError(`No order ${orderId}.`, "not_found");
    if (o.status === "fulfilled") throw new StockroomError(`Order ${orderId} is already fulfilled and cannot be cancelled.`, "conflict");
    o.status = "cancelled";
    return o;
  }
}

// ---------------------------------------------------------------------------
// NeonStore — Neon Postgres via the serverless HTTP driver.
// Same interface, same tenant rule (org_id on every query). Requires
// DATABASE_URL (pooled -pooler connection string) as a Worker secret.
// Schema: db/migrations/001_init.sql. Not exercised in tests (no live DB here);
// verify live with `npm run dev` + DATABASE_URL set, see README.
// ---------------------------------------------------------------------------
// First-boot DDL + org rows are cached per isolate, keyed by database URL:
// the Worker builds a fresh NeonStore per request, so an instance flag would
// re-run the DDL on every request. A failed run is dropped from the cache so
// the next request retries. (Keys live in isolate memory only, never logged.)
const schemaReadyByUrl = new Map<string, Promise<void>>();
const ensuredOrgs = new Set<string>();

export type SqlClient = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;
export class NeonStore implements Store {
  private sql: SqlClient | null = null;

  // sqlClient is an optional seam for tests (no live DB here): when given,
  // the serverless driver is never loaded. Production always omits it.
  constructor(private databaseUrl: string, sqlClient?: SqlClient) {
    if (sqlClient) this.sql = sqlClient;
  }

  private client(): SqlClient {
    if (!this.sql) {
      // Lazy import keeps `wrangler dev` working without the driver loaded early.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { neon } = require("@neondatabase/serverless") as typeof import("@neondatabase/serverless");
      this.sql = neon(this.databaseUrl) as never;
    }
    return this.sql;
  }

  async ensureSchema(): Promise<void> {
    const cached = schemaReadyByUrl.get(this.databaseUrl);
    if (cached) {
      await cached;
      return;
    }
    const run = (async () => {
      const sql = this.client();
      // Idempotent DDL (mirrors db/migrations/001_init.sql + 002_barcodes_suppliers.sql).
      await sql`CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT now())`;
      await sql`CREATE TABLE IF NOT EXISTS products (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), sku TEXT NOT NULL, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'General', description TEXT NOT NULL DEFAULT '', price NUMERIC(12,2) NOT NULL DEFAULT 0, min_quantity INT NOT NULL DEFAULT 0, unit TEXT NOT NULL DEFAULT 'unit', created_at TIMESTAMPTZ DEFAULT now(), UNIQUE(org_id, sku))`;
      await sql`CREATE TABLE IF NOT EXISTS locations (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), name TEXT NOT NULL, parent_id TEXT, UNIQUE(org_id, name))`;
      await sql`CREATE TABLE IF NOT EXISTS stock (product_id TEXT NOT NULL REFERENCES products(id), location_id TEXT NOT NULL REFERENCES locations(id), quantity INT NOT NULL DEFAULT 0, PRIMARY KEY(product_id, location_id))`;
      await sql`CREATE TABLE IF NOT EXISTS suppliers (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), name TEXT NOT NULL, contact TEXT NOT NULL DEFAULT '', terms TEXT NOT NULL DEFAULT '')`;
      await sql`CREATE TABLE IF NOT EXISTS purchase_orders (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), supplier_id TEXT NOT NULL REFERENCES suppliers(id), status TEXT NOT NULL DEFAULT 'ordered', created_at TIMESTAMPTZ DEFAULT now())`;
      await sql`CREATE TABLE IF NOT EXISTS po_items (po_id TEXT NOT NULL REFERENCES purchase_orders(id), product_id TEXT NOT NULL REFERENCES products(id), qty INT NOT NULL, unit_price NUMERIC(12,2) NOT NULL, PRIMARY KEY(po_id, product_id))`;
      await sql`CREATE TABLE IF NOT EXISTS stock_movements (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), sku TEXT NOT NULL, delta INT NOT NULL, reason TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ DEFAULT now())`;
      await sql`CREATE TABLE IF NOT EXISTS orders (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), sku TEXT NOT NULL, qty INT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ DEFAULT now())`;
      // Migration 002 (db/migrations/002_barcodes_suppliers.sql): barcode + preferred supplier on products.
      await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS barcode TEXT`;
      await sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS supplier_id TEXT REFERENCES suppliers(id)`;
      await sql`CREATE UNIQUE INDEX IF NOT EXISTS idx_products_org_barcode ON products(org_id, barcode) WHERE barcode IS NOT NULL`;
      // Lookup indexes from 001 + 002 (no-op if they already exist).
      await sql`CREATE INDEX IF NOT EXISTS idx_products_org ON products(org_id)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_stock_product ON stock(product_id)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_movements_org_sku ON stock_movements(org_id, sku)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_orders_org_status ON orders(org_id, status)`;
      await sql`CREATE INDEX IF NOT EXISTS idx_products_supplier ON products(supplier_id)`;
    })();
    schemaReadyByUrl.set(this.databaseUrl, run);
    try {
      await run;
    } catch (e) {
      schemaReadyByUrl.delete(this.databaseUrl);
      throw e;
    }
  }

  async ensureOrg(org: OrgContext): Promise<void> {
    await this.ensureSchema();
    const key = `${this.databaseUrl}\0${org.orgId}`;
    if (ensuredOrgs.has(key)) return;
    const sql = this.client();
    await sql`INSERT INTO organizations (id, name) VALUES (${org.orgId}, ${org.orgName}) ON CONFLICT (id) DO NOTHING`;
    // Fresh Neon orgs have no locations, and every stock write needs one:
    // addProduct/upsertProduct silently drop initial stock with no location,
    // adjustStock throws "No location holds stock", receive PO throws
    // "No location exists". Bootstrap the same default locations the
    // MemoryStore seeds, idempotently (guard + ON CONFLICT), org-scoped ids
    // so two orgs never collide on the locations primary key.
    const existing = await sql`SELECT id FROM locations WHERE org_id = ${org.orgId} LIMIT 1`;
    if (existing.length === 0) {
      for (const name of SEED_LOCATIONS) {
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
        const id = `loc_${org.orgId}_${slug}`;
        const parentId = name === "Main Warehouse" ? null : `loc_${org.orgId}_main_warehouse`;
        await sql`INSERT INTO locations (id, org_id, name, parent_id) VALUES (${id}, ${org.orgId}, ${name}, ${parentId}) ON CONFLICT (org_id, name) DO NOTHING`;
      }
    }
    ensuredOrgs.add(key);
  }

  private rowToProduct(r: Record<string, unknown>): Product {
    return {
      id: String(r.id), orgId: String(r.org_id), sku: String(r.sku), name: String(r.name),
      category: String(r.category), description: String(r.description ?? ""),
      price: Number(r.price), minQuantity: Number(r.min_quantity), unit: String(r.unit),
      barcode: r.barcode ? String(r.barcode) : undefined,
      supplierId: r.supplier_id ? String(r.supplier_id) : null,
      createdAt: String(r.created_at),
    };
  }

  private async withStock(orgId: string, p: Product): Promise<ProductWithStock> {
    const sql = this.client();
    const locRows = await sql`SELECT l.id AS location_id, l.name AS location_name, s.quantity FROM stock s JOIN locations l ON l.id = s.location_id WHERE s.product_id = ${p.id}`;
    let total = 0;
    const locations = locRows.map((r) => {
      total += Number(r.quantity);
      return { locationId: String(r.location_id), locationName: String(r.location_name), quantity: Number(r.quantity) };
    });
    const resRows = await sql`SELECT COALESCE(SUM(qty), 0) AS reserved FROM orders WHERE org_id = ${orgId} AND sku = ${p.sku} AND status IN ('open', 'paid')`;
    const reserved = Number(resRows[0]?.reserved ?? 0);
    const available = total - reserved;
    return { ...p, totalStock: total, reserved, available, isLow: total < p.minQuantity, isOversold: available < 0, locations };
  }

  async listProducts(orgId: string, opts: ListProductsOptions = {}): Promise<{ products: ProductWithStock[]; total: number }> {
    const sql = this.client();
    const q = `%${(opts.search ?? "").toLowerCase()}%`;
    const rows = await sql`SELECT * FROM products WHERE org_id = ${orgId} AND (CAST(${opts.search ?? ""} AS TEXT) = '' OR LOWER(name) LIKE ${q} OR LOWER(sku) LIKE ${q} OR LOWER(category) LIKE ${q} OR CAST(barcode AS TEXT) LIKE ${q}) AND (CAST(${opts.category ?? ""} AS TEXT) = '' OR LOWER(category) = LOWER(${opts.category ?? ""})) ORDER BY name LIMIT 500`;
    let products = await Promise.all(rows.map((r) => this.withStock(orgId, this.rowToProduct(r))));
    if (opts.lowStockOnly) products = products.filter((p) => p.isLow);
    if (opts.inStockOnly) products = products.filter((p) => p.totalStock > 0);
    if (opts.minPrice !== undefined) products = products.filter((p) => p.price >= opts.minPrice!);
    if (opts.maxPrice !== undefined) products = products.filter((p) => p.price <= opts.maxPrice!);
    switch (opts.sortBy ?? "name") {
      case "price": products.sort((a, b) => a.price - b.price || a.name.localeCompare(b.name)); break;
      case "stock": products.sort((a, b) => b.totalStock - a.totalStock || a.name.localeCompare(b.name)); break;
      case "value": products.sort((a, b) => b.totalStock * b.price - a.totalStock * a.price || a.name.localeCompare(b.name)); break;
      default: products.sort((a, b) => a.name.localeCompare(b.name));
    }
    const total = products.length;
    const offset = opts.offset ?? 0;
    const limit = opts.limit ?? 50;
    return { products: products.slice(offset, offset + limit), total };
  }

  async getProduct(orgId: string, sku: string): Promise<ProductWithStock | null> {
    const sql = this.client();
    const rows = await sql`SELECT * FROM products WHERE org_id = ${orgId} AND UPPER(sku) = ${sku.toUpperCase()} LIMIT 1`;
    if (rows.length === 0) return null;
    return this.withStock(orgId, this.rowToProduct(rows[0]));
  }

  async getProductByBarcode(orgId: string, barcode: string): Promise<ProductWithStock | null> {
    const sql = this.client();
    const rows = await sql`SELECT * FROM products WHERE org_id = ${orgId} AND barcode = ${barcode.trim()} LIMIT 1`;
    if (rows.length === 0) return null;
    return this.withStock(orgId, this.rowToProduct(rows[0]));
  }

  async addProduct(orgId: string, input: Omit<Product, "id" | "orgId" | "createdAt"> & { initialStock?: number; locationId?: string }): Promise<ProductWithStock> {
    const sql = this.client();
    const id = `prd_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const sku = input.sku.toUpperCase();
    const existing = await sql`SELECT id FROM products WHERE org_id = ${orgId} AND sku = ${sku} LIMIT 1`;
    if (existing.length > 0) throw new StockroomError(`Product with SKU ${sku} already exists.`, "conflict");
    if (input.barcode) {
      const dup = await sql`SELECT id FROM products WHERE org_id = ${orgId} AND barcode = ${input.barcode} LIMIT 1`;
      if (dup.length > 0) throw new StockroomError(`Barcode ${input.barcode} is already used by another product.`, "conflict");
    }
    if (input.supplierId) {
      const sup = await sql`SELECT id FROM suppliers WHERE org_id = ${orgId} AND id = ${input.supplierId} LIMIT 1`;
      if (sup.length === 0) throw new StockroomError(`No supplier with id ${input.supplierId}.`, "not_found");
    }
    await sql`INSERT INTO products (id, org_id, sku, name, category, description, price, min_quantity, unit, barcode, supplier_id) VALUES (${id}, ${orgId}, ${sku}, ${input.name}, ${input.category}, ${input.description}, ${input.price}, ${input.minQuantity}, ${input.unit}, ${input.barcode ?? null}, ${input.supplierId ?? null})`;
    const locRows = input.locationId
      ? await sql`SELECT id FROM locations WHERE org_id = ${orgId} AND id = ${input.locationId} LIMIT 1`
      : await sql`SELECT id FROM locations WHERE org_id = ${orgId} ORDER BY name LIMIT 1`;
    if (locRows.length > 0 && (input.initialStock ?? 0) > 0) {
      await sql`INSERT INTO stock (product_id, location_id, quantity) VALUES (${id}, ${String(locRows[0].id)}, ${input.initialStock ?? 0}) ON CONFLICT (product_id, location_id) DO UPDATE SET quantity = stock.quantity + EXCLUDED.quantity`;
    }
    const p = await this.getProduct(orgId, sku);
    if (!p) throw new StockroomError("Product could not be read back after insert.", "conflict");
    return p;
  }

  async upsertProduct(orgId: string, input: Omit<Product, "id" | "orgId" | "createdAt"> & { initialStock?: number }): Promise<UpsertResult> {
    const sql = this.client();
    const sku = input.sku.toUpperCase();
    const existing = await this.getProduct(orgId, sku);
    if (!existing) {
      const created = await this.addProduct(orgId, input);
      return { product: created, created: true };
    }
    if (input.barcode) {
      const dup = await sql`SELECT id FROM products WHERE org_id = ${orgId} AND barcode = ${input.barcode} AND sku <> ${sku} LIMIT 1`;
      if (dup.length > 0) throw new StockroomError(`Barcode ${input.barcode} is already used by another product.`, "conflict");
    }
    if (input.supplierId) {
      const sup = await sql`SELECT id FROM suppliers WHERE org_id = ${orgId} AND id = ${input.supplierId} LIMIT 1`;
      if (sup.length === 0) throw new StockroomError(`No supplier with id ${input.supplierId}.`, "not_found");
    }
    await sql`UPDATE products SET name = ${input.name}, category = ${input.category}, description = ${input.description}, price = ${input.price}, min_quantity = ${input.minQuantity}, unit = ${input.unit}, barcode = ${input.barcode ?? existing.barcode ?? null}, supplier_id = ${input.supplierId ?? existing.supplierId ?? null} WHERE org_id = ${orgId} AND sku = ${sku}`;
    const initial = input.initialStock ?? 0;
    if (initial > 0) {
      const locs = await this.listLocations(orgId);
      const locId = locs[0]?.id;
      if (locId) {
        await sql`INSERT INTO stock (product_id, location_id, quantity) VALUES (${existing.id}, ${locId}, ${initial}) ON CONFLICT (product_id, location_id) DO UPDATE SET quantity = stock.quantity + EXCLUDED.quantity`;
        await sql`INSERT INTO stock_movements (id, org_id, sku, delta, reason) VALUES (${`mov_${Math.random().toString(36).slice(2)}`}, ${orgId}, ${sku}, ${initial}, 'csv import')`;
      }
    }
    const after = await this.getProduct(orgId, sku);
    if (!after) throw new StockroomError("Product could not be read back after upsert.", "conflict");
    return { product: after, created: false };
  }

  async adjustStock(orgId: string, sku: string, delta: number, reason: string): Promise<ProductWithStock> {
    const current = await this.getProduct(orgId, sku);
    if (!current) throw new StockroomError(`No product with SKU ${sku}.`, "not_found");
    if (!Number.isInteger(delta) || delta === 0) throw new StockroomError("Delta must be a non-zero integer.", "validation");
    if (current.totalStock + delta < 0) throw new StockroomError(`Cannot remove ${-delta} units: only ${current.totalStock} in stock for ${sku}.`, "validation");
    const sql = this.client();
    const locId = current.locations.find((l) => delta < 0 && l.quantity > 0)?.locationId ?? current.locations[0]?.locationId;
    if (!locId) throw new StockroomError(`No location holds stock for ${sku}.`, "not_found");
    await sql`INSERT INTO stock (product_id, location_id, quantity) VALUES (${current.id}, ${locId}, ${delta}) ON CONFLICT (product_id, location_id) DO UPDATE SET quantity = stock.quantity + EXCLUDED.quantity`;
    await sql`INSERT INTO stock_movements (id, org_id, sku, delta, reason) VALUES (${`mov_${Math.random().toString(36).slice(2)}`}, ${orgId}, ${current.sku}, ${delta}, ${reason})`;
    const after = await this.getProduct(orgId, sku);
    if (!after) throw new StockroomError("Product could not be read back after adjustment.", "conflict");
    return after;
  }

  async moveStock(orgId: string, sku: string, fromLocationId: string, toLocationId: string, qty: number): Promise<ProductWithStock> {
    const current = await this.getProduct(orgId, sku);
    if (!current) throw new StockroomError(`No product with SKU ${sku}.`, "not_found");
    if (!Number.isInteger(qty) || qty <= 0) throw new StockroomError("Quantity must be a positive integer.", "validation");
    const from = current.locations.find((l) => l.locationId === fromLocationId);
    if (!from || from.quantity < qty) throw new StockroomError(`Only ${from?.quantity ?? 0} units at that location; cannot move ${qty}.`, "validation");
    const sql = this.client();
    await sql`UPDATE stock SET quantity = quantity - ${qty} WHERE product_id = ${current.id} AND location_id = ${fromLocationId}`;
    await sql`INSERT INTO stock (product_id, location_id, quantity) VALUES (${current.id}, ${toLocationId}, ${qty}) ON CONFLICT (product_id, location_id) DO UPDATE SET quantity = stock.quantity + EXCLUDED.quantity`;
    const after = await this.getProduct(orgId, sku);
    if (!after) throw new StockroomError("Product could not be read back after move.", "conflict");
    return after;
  }

  async getLowStock(orgId: string): Promise<ProductWithStock[]> {
    const { products } = await this.listProducts(orgId, { limit: 500 });
    return products.filter((p) => p.isLow).sort((a, b) => a.totalStock / a.minQuantity - b.totalStock / b.minQuantity);
  }

  async listLocations(orgId: string): Promise<Location[]> {
    const sql = this.client();
    const rows = await sql`SELECT * FROM locations WHERE org_id = ${orgId} ORDER BY name`;
    return rows.map((r) => ({ id: String(r.id), orgId: String(r.org_id), name: String(r.name), parentId: r.parent_id ? String(r.parent_id) : null }));
  }

  async listSuppliers(orgId: string): Promise<Supplier[]> {
    const sql = this.client();
    const rows = await sql`SELECT * FROM suppliers WHERE org_id = ${orgId} ORDER BY name`;
    return rows.map((r) => ({ id: String(r.id), orgId: String(r.org_id), name: String(r.name), contact: String(r.contact ?? ""), terms: String(r.terms ?? "") }));
  }

  async addSupplier(orgId: string, input: Omit<Supplier, "id" | "orgId">): Promise<Supplier> {
    const sql = this.client();
    const id = `sup_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    await sql`INSERT INTO suppliers (id, org_id, name, contact, terms) VALUES (${id}, ${orgId}, ${input.name}, ${input.contact}, ${input.terms})`;
    return { id, orgId, ...input };
  }

  async createPurchaseOrder(orgId: string, supplierId: string, items: { sku: string; qty: number; unitPrice: number }[]): Promise<PurchaseOrder> {
    const sql = this.client();
    const sup = await sql`SELECT * FROM suppliers WHERE org_id = ${orgId} AND id = ${supplierId} LIMIT 1`;
    if (sup.length === 0) throw new StockroomError(`No supplier with id ${supplierId}.`, "not_found");
    if (items.length === 0) throw new StockroomError("A purchase order needs at least one item.", "validation");
    const poId = `po_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    await sql`INSERT INTO purchase_orders (id, org_id, supplier_id, status) VALUES (${poId}, ${orgId}, ${supplierId}, 'ordered')`;
    const poItems: PurchaseOrderItem[] = [];
    for (const it of items) {
      const p = await this.getProduct(orgId, it.sku);
      if (!p) throw new StockroomError(`No product with SKU ${it.sku}.`, "not_found");
      await sql`INSERT INTO po_items (po_id, product_id, qty, unit_price) VALUES (${poId}, ${p.id}, ${it.qty}, ${it.unitPrice})`;
      poItems.push({ productId: p.id, sku: p.sku, qty: it.qty, unitPrice: it.unitPrice });
    }
    return { id: poId, orgId, supplierId, supplierName: String(sup[0].name), status: "ordered", items: poItems, createdAt: new Date().toISOString() };
  }

  async listPurchaseOrders(orgId: string): Promise<PurchaseOrder[]> {
    const sql = this.client();
    const rows = await sql`SELECT po.*, s.name AS supplier_name FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id WHERE po.org_id = ${orgId} ORDER BY po.created_at DESC`;
    const out: PurchaseOrder[] = [];
    for (const r of rows) {
      const items = await sql`SELECT pi.*, p.sku FROM po_items pi JOIN products p ON p.id = pi.product_id WHERE pi.po_id = ${String(r.id)}`;
      out.push({
        id: String(r.id), orgId: String(r.org_id), supplierId: String(r.supplier_id),
        supplierName: String(r.supplier_name), status: String(r.status) as PurchaseOrder["status"],
        items: items.map((i) => ({ productId: String(i.product_id), sku: String(i.sku), qty: Number(i.qty), unitPrice: Number(i.unit_price) })),
        createdAt: String(r.created_at),
      });
    }
    return out;
  }

  async receivePurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder> {
    const sql = this.client();
    const pos = await this.listPurchaseOrders(orgId);
    const po = pos.find((p) => p.id === poId);
    if (!po) throw new StockroomError(`No purchase order ${poId}.`, "not_found");
    if (po.status === "received") throw new StockroomError(`Purchase order ${poId} was already received — refusing to add stock twice.`, "conflict");
    if (po.status === "cancelled") throw new StockroomError(`Purchase order ${poId} is cancelled and cannot be received.`, "conflict");
    const locs = await this.listLocations(orgId);
    const locId = locs[0]?.id;
    if (!locId) throw new StockroomError("No location exists to receive stock into.", "not_found");
    for (const it of po.items) {
      await sql`INSERT INTO stock (product_id, location_id, quantity) VALUES (${it.productId}, ${locId}, ${it.qty}) ON CONFLICT (product_id, location_id) DO UPDATE SET quantity = stock.quantity + EXCLUDED.quantity`;
      await sql`INSERT INTO stock_movements (id, org_id, sku, delta, reason) VALUES (${`mov_${Math.random().toString(36).slice(2)}`}, ${orgId}, ${it.sku}, ${it.qty}, ${`received PO ${poId}`})`;
    }
    await sql`UPDATE purchase_orders SET status = 'received' WHERE id = ${poId} AND org_id = ${orgId}`;
    return { ...po, status: "received" };
  }

  async listMovements(orgId: string, sku?: string, limit = 20): Promise<StockMovement[]> {
    const sql = this.client();
    const rows = sku
      ? await sql`SELECT * FROM stock_movements WHERE org_id = ${orgId} AND UPPER(sku) = ${sku.toUpperCase()} ORDER BY created_at DESC LIMIT ${limit}`
      : await sql`SELECT * FROM stock_movements WHERE org_id = ${orgId} ORDER BY created_at DESC LIMIT ${limit}`;
    return rows.map((r) => ({ id: String(r.id), orgId: String(r.org_id), sku: String(r.sku), delta: Number(r.delta), reason: String(r.reason ?? ""), createdAt: String(r.created_at) }));
  }

  async getDashboard(orgId: string): Promise<Dashboard> {
    const { products, total } = await this.listProducts(orgId, { limit: 1000 });
    const totalUnits = products.reduce((n, p) => n + p.totalStock, 0);
    const totalStockValue = Math.round(products.reduce((n, p) => n + p.totalStock * p.price, 0) * 100) / 100;
    const sql = this.client();
    const openOrders = await sql`SELECT COUNT(*) AS n FROM orders WHERE org_id = ${orgId} AND status IN ('open', 'paid')`;
    const openPos = await sql`SELECT COUNT(*) AS n FROM purchase_orders WHERE org_id = ${orgId} AND status = 'ordered'`;
    const byCat = new Map<string, { value: number; units: number }>();
    for (const p of products) {
      const c = byCat.get(p.category) ?? { value: 0, units: 0 };
      c.value += p.totalStock * p.price;
      c.units += p.totalStock;
      byCat.set(p.category, c);
    }
    const valueByCategory = [...byCat.entries()]
      .map(([category, v]) => ({ category, value: Math.round(v.value * 100) / 100, units: v.units }))
      .sort((a, b) => b.value - a.value);
    const topByValue = [...products]
      .map((p) => ({ sku: p.sku, name: p.name, value: Math.round(p.totalStock * p.price * 100) / 100 }))
      .sort((a, b) => b.value - a.value)
      .slice(0, 5);
    return {
      totalProducts: total, totalUnits, totalStockValue,
      lowStockCount: products.filter((p) => p.isLow).length,
      outOfStockCount: products.filter((p) => p.totalStock === 0).length,
      openOrders: Number(openOrders[0]?.n ?? 0),
      openPurchaseOrders: Number(openPos[0]?.n ?? 0),
      oversoldCount: products.filter((p) => p.isOversold).length,
      valueByCategory,
      topByValue,
      recentMovements: await this.listMovements(orgId, undefined, 8),
    };
  }

  async searchProducts(orgId: string, query: string): Promise<ProductWithStock[]> {
    const { products } = await this.listProducts(orgId, { search: query, limit: 20 });
    return products;
  }

  async createOrder(orgId: string, sku: string, qty: number): Promise<Order> {
    const p = await this.getProduct(orgId, sku);
    if (!p) throw new StockroomError(`No product with SKU ${sku}.`, "not_found");
    if (!Number.isInteger(qty) || qty <= 0) throw new StockroomError("Quantity must be a positive integer.", "validation");
    const sql = this.client();
    const id = `ord_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    await sql`INSERT INTO orders (id, org_id, sku, qty, status) VALUES (${id}, ${orgId}, ${p.sku}, ${qty}, 'open')`;
    return { id, orgId, sku: p.sku, qty, status: "open", createdAt: new Date().toISOString() };
  }

  async cancelOrder(orgId: string, orderId: string): Promise<Order> {
    const sql = this.client();
    const rows = await sql`SELECT * FROM orders WHERE org_id = ${orgId} AND id = ${orderId} LIMIT 1`;
    if (rows.length === 0) throw new StockroomError(`No order ${orderId}.`, "not_found");
    if (String(rows[0].status) === "fulfilled") throw new StockroomError(`Order ${orderId} is already fulfilled and cannot be cancelled.`, "conflict");
    await sql`UPDATE orders SET status = 'cancelled' WHERE org_id = ${orgId} AND id = ${orderId}`;
    return { id: orderId, orgId, sku: String(rows[0].sku), qty: Number(rows[0].qty), status: "cancelled", createdAt: String(rows[0].created_at) };
  }
}
