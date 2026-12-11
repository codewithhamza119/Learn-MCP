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

/**
 * Audit trail entry — WHO did WHAT, WHEN. Real inventory systems (Zoho,
 * inFlow, Sortly) all keep one; without it a stock discrepancy is
 * unanswerable. The actor is the API key's role (manager/staff) — this
 * auth model has no per-user identity, so the role + company IS the actor;
 * per-user audit is a Better Auth follow-up (see NOTES.md).
 */
export interface AuditEvent {
  id: string;
  orgId: string;
  /** Dotted action, e.g. "stock.adjusted", "product.added", "po.received". */
  action: string;
  /** Role of the key that performed it: "manager" | "staff". */
  actorRole: string;
  /** What kind of thing changed: product | supplier | purchase_order | order | location | stock | catalog. */
  entityType: string;
  /** SKU, supplier id, PO id, order id or location name. */
  entityId: string;
  /** Human-readable one-liner, e.g. "Adjusted SKU-LAP-001 by -2 (sale)". */
  summary: string;
  createdAt: string;
}

export interface InventoryReport {
  periodDays: number;
  totalProducts: number;
  totalUnits: number;
  totalStockValue: number;
  valueByCategory: { category: string; value: number; units: number }[];
  /** Stock movements inside the period: units in, units out, net, entries. */
  movementSummary: { inboundUnits: number; outboundUnits: number; netUnits: number; count: number };
  /** Most-moved products in the period, by absolute units moved. */
  topMovers: { sku: string; name: string; unitsMoved: number; netDelta: number }[];
  /** Money actually spent, by supplier. Lifetime, not period-scoped:
   *  received POs carry no received timestamp, so "spent in the last N
   *  days" is not computable — storing a received_at is a follow-up. */
  supplierSpend: { supplierId: string; supplierName: string; totalSpend: number; poCount: number }[];
}

export interface SupplierPerformance {
  supplierId: string;
  supplierName: string;
  totalPOs: number;
  draftPOs: number;
  orderedPOs: number;
  receivedPOs: number;
  cancelledPOs: number;
  /** USD actually spent: received POs only (ordered-but-not-received is not spend). */
  receivedSpend: number;
  /** Units received across received POs. */
  itemsSupplied: number;
  /** Products that list this supplier as preferred (reorder source). */
  productsLinked: number;
  lastPoAt: string | null;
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
  /** Add a storage location (name is unique per company). Managers only. */
  addLocation(orgId: string, name: string): Promise<Location>;
  listSuppliers(orgId: string): Promise<Supplier[]>;
  addSupplier(orgId: string, input: Omit<Supplier, "id" | "orgId">): Promise<Supplier>;
  /** Delete a supplier. Refused while a product or purchase order references it. */
  deleteSupplier(orgId: string, supplierId: string): Promise<{ id: string; name: string }>;
  createPurchaseOrder(orgId: string, supplierId: string, items: { sku: string; qty: number; unitPrice: number }[], opts?: { draft?: boolean }): Promise<PurchaseOrder>;
  listPurchaseOrders(orgId: string): Promise<PurchaseOrder[]>;
  /** Submit a draft purchase order (draft -> ordered). Managers only. A draft
   *  cannot be received until it is submitted — receiving is the step that
   *  adds stock, so it must never happen to an unapproved draft. */
  submitPurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder>;
  receivePurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder>;
  listMovements(orgId: string, sku?: string, limit?: number): Promise<StockMovement[]>;
  getDashboard(orgId: string): Promise<Dashboard>;
  searchProducts(orgId: string, query: string): Promise<ProductWithStock[]>;
  createOrder(orgId: string, sku: string, qty: number): Promise<Order>;
  cancelOrder(orgId: string, orderId: string): Promise<Order>;
  /** Delete a product and its stock rows. Any open order reserving it is
   *  cancelled first (its reservation releases). Refused while the product
   *  is on a draft/ordered purchase order — cancel that PO first. */
  deleteProduct(orgId: string, sku: string): Promise<{ sku: string; cancelledOrders: number }>;
  /** Cancel a draft/ordered purchase order. Received POs cannot be cancelled. */
  cancelPurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder>;
  /** Append an audit entry. Best-effort by design: callers never let a
   *  failed audit write fail the business mutation it describes. */
  recordAudit(orgId: string, event: Omit<AuditEvent, "id" | "orgId" | "createdAt">): Promise<void>;
  /** Audit trail, newest first. Filter by dotted action (e.g. "stock.adjusted"). */
  listAuditEvents(orgId: string, opts?: { action?: string; limit?: number }): Promise<AuditEvent[]>;
  /** Inventory report for the last N days: valuation, movement summary,
   *  top movers and supplier spend from received POs. */
  getInventoryReport(orgId: string, periodDays: number): Promise<InventoryReport>;
  /** Per-supplier performance: PO counts by status, spend actually received,
   *  units supplied, products linked, last PO date. */
  getSupplierPerformance(orgId: string): Promise<SupplierPerformance[]>;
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

export interface SeedProduct {
  sku: string;
  name: string;
  category: string;
  description: string;
  price: number;
  minQuantity: number;
  unit: string;
  /** EAN-13 style barcode for scanning. */
  barcode: string;
  /** Preferred supplier key — see SEED_SUPPLIERS. */
  supplier: "tzd" | "mlt" | "swe" | "aps" | "gzd";
  stock: { location: string; qty: number }[];
}

// Professional tech-retail catalog: 40 products across 8 categories —
// the range a mobile & laptop shop actually carries. The first 8 SKUs are
// the original demo range, re-imagined as tech; the rest fill the shelves.
// Mix is deliberate: 8 low-stock, 2 out of stock, and the oversell story
// below (GAM-040) so alerts demo end to end.
// Sell price is `price`; supplier cost is recorded per purchase-order line
// (PO unitPrice), not on the product — the product is the sell catalog.
export const SEED_PRODUCTS: SeedProduct[] = [
  // Laptops
  { sku: "SKU-LAP-001", name: "MacBook Air M4 13-inch 16GB/256GB", category: "Laptops", description: "Apple M4 chip, 16GB unified memory, 256GB SSD, 13.6-inch Liquid Retina. 12-month Apple warranty. Serial-tracked.", price: 999, minQuantity: 3, unit: "unit", barcode: "8901234567101", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 6 }] },
  { sku: "SKU-LAP-002", name: "MacBook Pro M4 14-inch 24GB/512GB", category: "Laptops", description: "Apple M4 Pro chip, 24GB unified memory, 512GB SSD, 14.2-inch Liquid Retina XDR. 12-month Apple warranty. Serial-tracked.", price: 1599, minQuantity: 2, unit: "unit", barcode: "8901234567102", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 4 }] },
  { sku: "SKU-LAP-003", name: "Dell XPS 14 Core Ultra 7 16GB/512GB", category: "Laptops", description: "Intel Core Ultra 7, 16GB RAM, 512GB SSD, 14-inch InfinityEdge display. 12-month Dell warranty. Serial-tracked.", price: 1299, minQuantity: 2, unit: "unit", barcode: "8901234567103", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 5 }] },
  { sku: "SKU-LAP-004", name: "HP Pavilion 15 Ryzen 7 16GB/512GB", category: "Laptops", description: "AMD Ryzen 7 8840U, 16GB RAM, 512GB SSD, 15.6-inch FHD display. 12-month HP warranty. Serial-tracked.", price: 749, minQuantity: 3, unit: "unit", barcode: "8901234567104", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 8 }] },
  { sku: "SKU-LAP-005", name: "Lenovo IdeaPad Slim 5 14-inch 16GB/512GB", category: "Laptops", description: "Intel Core i5-13420H, 16GB RAM, 512GB SSD, 14-inch 2.2K display. 12-month Lenovo warranty. Serial-tracked.", price: 649, minQuantity: 5, unit: "unit", barcode: "8901234567105", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 3 }] },
  // Smartphones
  { sku: "SKU-PHN-006", name: "Samsung Galaxy S24 8GB/256GB", category: "Smartphones", description: "6.2-inch Dynamic AMOLED, 8GB RAM, 256GB storage, 50MP camera. 12-month Samsung warranty. Serial-tracked (IMEI).", price: 799, minQuantity: 3, unit: "unit", barcode: "8901234567106", supplier: "mlt", stock: [{ location: "Secure Cabinet", qty: 7 }] },
  { sku: "SKU-PHN-007", name: "Samsung Galaxy A55 8GB/128GB", category: "Smartphones", description: "6.6-inch Super AMOLED, 8GB RAM, 128GB storage, 50MP camera. 12-month Samsung warranty. Serial-tracked (IMEI).", price: 449, minQuantity: 4, unit: "unit", barcode: "8901234567107", supplier: "mlt", stock: [{ location: "Secure Cabinet", qty: 12 }] },
  { sku: "SKU-PHN-008", name: "iPhone 16 128GB", category: "Smartphones", description: "6.1-inch OLED, 128GB storage, A18 chip, 48MP camera. 12-month Apple warranty. Serial-tracked (IMEI).", price: 799, minQuantity: 3, unit: "unit", barcode: "8901234567108", supplier: "mlt", stock: [{ location: "Secure Cabinet", qty: 5 }] },
  { sku: "SKU-PHN-009", name: "iPhone 16 Pro 256GB", category: "Smartphones", description: "6.3-inch ProMotion OLED, 256GB storage, A18 Pro chip, 48MP camera. 12-month Apple warranty. Serial-tracked (IMEI).", price: 1099, minQuantity: 4, unit: "unit", barcode: "8901234567109", supplier: "mlt", stock: [{ location: "Secure Cabinet", qty: 3 }] },
  { sku: "SKU-PHN-010", name: "Google Pixel 9 12GB/128GB", category: "Smartphones", description: "6.3-inch OLED, 12GB RAM, 128GB storage, 50MP camera. 12-month Google warranty. Serial-tracked (IMEI).", price: 699, minQuantity: 3, unit: "unit", barcode: "8901234567110", supplier: "mlt", stock: [{ location: "Secure Cabinet", qty: 6 }] },
  { sku: "SKU-PHN-011", name: "Xiaomi Redmi Note 13 Pro 8GB/256GB", category: "Smartphones", description: "6.67-inch AMOLED, 8GB RAM, 256GB storage, 200MP camera. 12-month Xiaomi warranty. Serial-tracked (IMEI).", price: 329, minQuantity: 5, unit: "unit", barcode: "8901234567111", supplier: "mlt", stock: [{ location: "Secure Cabinet", qty: 0 }] },
  // Tablets
  { sku: "SKU-TAB-012", name: "iPad 10th Gen 64GB Wi-Fi", category: "Tablets", description: "10.9-inch Liquid Retina, 64GB Wi-Fi, A14 Bionic. 12-month Apple warranty. Serial-tracked.", price: 349, minQuantity: 3, unit: "unit", barcode: "8901234567112", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 9 }] },
  { sku: "SKU-TAB-013", name: "iPad Air M2 11-inch 128GB", category: "Tablets", description: "11-inch Liquid Retina, 128GB Wi-Fi, Apple M2 chip. 12-month Apple warranty. Serial-tracked.", price: 599, minQuantity: 2, unit: "unit", barcode: "8901234567113", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 4 }] },
  { sku: "SKU-TAB-014", name: "Samsung Galaxy Tab S9 FE 128GB", category: "Tablets", description: "10.9-inch LCD, 128GB Wi-Fi, Exynos 1380. 12-month Samsung warranty. Serial-tracked.", price: 449, minQuantity: 3, unit: "unit", barcode: "8901234567114", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 6 }] },
  { sku: "SKU-TAB-015", name: "Samsung Galaxy Tab A9 64GB", category: "Tablets", description: "8.7-inch LCD, 64GB Wi-Fi, 4GB RAM. 12-month Samsung warranty. Serial-tracked.", price: 199, minQuantity: 4, unit: "unit", barcode: "8901234567115", supplier: "tzd", stock: [{ location: "Secure Cabinet", qty: 2 }] },
  // Smartwatches
  { sku: "SKU-WCH-016", name: "Apple Watch SE 2 GPS 40mm", category: "Smartwatches", description: "40mm GPS, Retina display, watchOS, swim-proof. 12-month Apple warranty. Serial-tracked.", price: 249, minQuantity: 3, unit: "unit", barcode: "8901234567116", supplier: "mlt", stock: [{ location: "Display Shelf A", qty: 8 }] },
  { sku: "SKU-WCH-017", name: "Apple Watch Series 10 GPS 45mm", category: "Smartwatches", description: "45mm GPS, Retina display, S10 chip, watchOS. 12-month Apple warranty. Serial-tracked.", price: 399, minQuantity: 2, unit: "unit", barcode: "8901234567117", supplier: "mlt", stock: [{ location: "Display Shelf A", qty: 5 }] },
  { sku: "SKU-WCH-018", name: "Samsung Galaxy Watch 6 44mm", category: "Smartwatches", description: "44mm Bluetooth, AMOLED, Wear OS, 5ATM. 12-month Samsung warranty. Serial-tracked.", price: 279, minQuantity: 3, unit: "unit", barcode: "8901234567118", supplier: "mlt", stock: [{ location: "Display Shelf A", qty: 7 }] },
  { sku: "SKU-WCH-019", name: "Amazfit GTR 4", category: "Smartwatches", description: "47mm AMOLED, Bluetooth calls, 14-day battery. 12-month Amazfit warranty. Serial-tracked.", price: 199, minQuantity: 4, unit: "unit", barcode: "8901234567119", supplier: "mlt", stock: [{ location: "Display Shelf A", qty: 0 }] },
  // Audio
  { sku: "SKU-AUD-020", name: "AirPods Pro 2 USB-C", category: "Audio", description: "Active noise cancellation, USB-C charging case, H2 chip. 12-month Apple warranty.", price: 249, minQuantity: 5, unit: "unit", barcode: "8901234567120", supplier: "swe", stock: [{ location: "Display Shelf A", qty: 15 }] },
  { sku: "SKU-AUD-021", name: "AirPods 4", category: "Audio", description: "USB-C charging case, H2 chip, IP54 dust and water resistant. 12-month Apple warranty.", price: 129, minQuantity: 5, unit: "unit", barcode: "8901234567121", supplier: "swe", stock: [{ location: "Display Shelf A", qty: 18 }] },
  { sku: "SKU-AUD-022", name: "Samsung Galaxy Buds 2 Pro", category: "Audio", description: "Active noise cancellation, 24-bit Hi-Fi audio, IPX7. 12-month Samsung warranty.", price: 189, minQuantity: 4, unit: "unit", barcode: "8901234567122", supplier: "swe", stock: [{ location: "Display Shelf A", qty: 10 }] },
  { sku: "SKU-AUD-023", name: "Sony WH-1000XM5 Headphones", category: "Audio", description: "Industry-leading noise cancelling, 30-hour battery, LDAC. 12-month Sony warranty.", price: 399, minQuantity: 3, unit: "unit", barcode: "8901234567123", supplier: "swe", stock: [{ location: "Display Shelf A", qty: 6 }] },
  { sku: "SKU-AUD-024", name: "JBL Flip 6 Speaker", category: "Audio", description: "Portable Bluetooth speaker, IP67 waterproof, 12-hour playtime. 12-month JBL warranty.", price: 129, minQuantity: 4, unit: "unit", barcode: "8901234567124", supplier: "swe", stock: [{ location: "Display Shelf A", qty: 11 }] },
  { sku: "SKU-AUD-025", name: "Anker Soundcore Life Q30", category: "Audio", description: "Hybrid active noise cancelling, 40-hour playtime, LDAC. 18-month Anker warranty.", price: 79, minQuantity: 6, unit: "unit", barcode: "8901234567125", supplier: "swe", stock: [{ location: "Display Shelf A", qty: 4 }] },
  // Accessories
  { sku: "SKU-ACC-026", name: "Apple 20W USB-C Charger", category: "Accessories", description: "20W USB-C fast charger for iPhone and iPad. 12-month Apple warranty.", price: 19, minQuantity: 10, unit: "unit", barcode: "8901234567126", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 42 }] },
  { sku: "SKU-ACC-027", name: "Anker 65W GaN Charger", category: "Accessories", description: "65W GaN dual USB-C fast charger for laptops and phones. 18-month Anker warranty.", price: 39, minQuantity: 8, unit: "unit", barcode: "8901234567127", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 25 }] },
  { sku: "SKU-ACC-028", name: "USB-C Cable 1m Braided", category: "Accessories", description: "1m braided USB-C to USB-C cable, 60W charging. 18-month Anker warranty.", price: 12, minQuantity: 15, unit: "unit", barcode: "8901234567128", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 60 }] },
  { sku: "SKU-ACC-029", name: "Lightning Cable 1m", category: "Accessories", description: "1m Lightning to USB-C cable, MFi certified. 12-month Apple warranty.", price: 15, minQuantity: 10, unit: "unit", barcode: "8901234567129", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 35 }] },
  { sku: "SKU-ACC-030", name: "Anker PowerCore 10000 Power Bank", category: "Accessories", description: "10,000mAh power bank, 22.5W fast charging, USB-C. 18-month Anker warranty.", price: 29, minQuantity: 8, unit: "unit", barcode: "8901234567130", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 22 }] },
  { sku: "SKU-ACC-031", name: "iPhone 16 Clear Case", category: "Accessories", description: "Crystal-clear protective case for iPhone 16, MagSafe compatible. 6-month warranty.", price: 25, minQuantity: 10, unit: "unit", barcode: "8901234567131", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 30 }] },
  { sku: "SKU-ACC-032", name: "Samsung S24 Silicone Case", category: "Accessories", description: "Soft silicone protective case for Galaxy S24. 6-month warranty.", price: 22, minQuantity: 10, unit: "unit", barcode: "8901234567132", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 9 }] },
  // Networking
  { sku: "SKU-NET-033", name: "TP-Link Archer AX55 Wi-Fi 6 Router", category: "Networking", description: "AX3000 Wi-Fi 6 router, dual-band, 4 gigabit ports. 24-month TP-Link warranty.", price: 99, minQuantity: 3, unit: "unit", barcode: "8901234567133", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 8 }] },
  { sku: "SKU-NET-034", name: "TP-Link Deco X20 Mesh 2-Pack", category: "Networking", description: "AX1800 whole-home mesh Wi-Fi 6, 2-pack, covers up to 3,700 sq ft. 24-month TP-Link warranty.", price: 179, minQuantity: 2, unit: "unit", barcode: "8901234567134", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 5 }] },
  { sku: "SKU-NET-035", name: "Netgear Nighthawk RAX50", category: "Networking", description: "AX5400 Wi-Fi 6 router, 6 streams, 5 gigabit ports. 24-month Netgear warranty.", price: 249, minQuantity: 4, unit: "unit", barcode: "8901234567135", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 3 }] },
  { sku: "SKU-NET-036", name: "TP-Link 8-Port Gigabit Switch", category: "Networking", description: "8-port gigabit Ethernet switch, plug-and-play, metal case. 24-month TP-Link warranty.", price: 29, minQuantity: 5, unit: "unit", barcode: "8901234567136", supplier: "aps", stock: [{ location: "Display Shelf B", qty: 14 }] },
  // Gaming
  { sku: "SKU-GAM-037", name: "PlayStation 5 Slim Disc 1TB", category: "Gaming", description: "PlayStation 5 Slim disc edition, 1TB SSD, DualSense controller included. 12-month Sony warranty. Serial-tracked.", price: 499, minQuantity: 2, unit: "unit", barcode: "8901234567137", supplier: "gzd", stock: [{ location: "Secure Cabinet", qty: 4 }] },
  { sku: "SKU-GAM-038", name: "Xbox Series X 1TB", category: "Gaming", description: "Xbox Series X, 1TB SSD, 4K gaming, controller included. 12-month Microsoft warranty. Serial-tracked.", price: 499, minQuantity: 2, unit: "unit", barcode: "8901234567138", supplier: "gzd", stock: [{ location: "Secure Cabinet", qty: 3 }] },
  { sku: "SKU-GAM-039", name: "DualSense Wireless Controller", category: "Gaming", description: "DualSense wireless controller for PS5, haptic feedback, USB-C. 12-month Sony warranty.", price: 69, minQuantity: 5, unit: "unit", barcode: "8901234567139", supplier: "gzd", stock: [{ location: "Display Shelf A", qty: 12 }] },
  { sku: "SKU-GAM-040", name: "Nintendo Switch OLED 64GB", category: "Gaming", description: "Nintendo Switch OLED, 64GB storage, 7-inch OLED screen, dock included. 12-month Nintendo warranty. Serial-tracked.", price: 349, minQuantity: 2, unit: "unit", barcode: "8901234567140", supplier: "gzd", stock: [{ location: "Secure Cabinet", qty: 5 }] },
];

export const SEED_LOCATIONS = ["Main Warehouse", "Display Shelf A", "Display Shelf B", "Secure Cabinet"];

export const SEED_SUPPLIERS = [
  { key: "tzd", name: "TechZone Distributors", contact: "orders@techzone.example · +92 300 1112233", terms: "Net 30 days. Free delivery over $5,000. DOA replacement within 14 days." },
  { key: "mlt", name: "MobileLink Traders", contact: "sales@mobilelink.example · +92 321 4445566", terms: "Net 15 days. 2% discount on advance payment. Minimum order $1,000." },
  { key: "swe", name: "SoundWave Electronics", contact: "sales@soundwave.example · +92 333 7778899", terms: "Net 21 days. 3% discount on orders over $2,500. Audio only, no consoles on credit." },
  { key: "aps", name: "AccessPro Supplies", contact: "orders@accesspro.example · +92 300 2223344", terms: "Net 30 days. Free delivery over $1,500. Bulk packs of 12+." },
  { key: "gzd", name: "GameZone Distributors", contact: "sales@gamezone.example · +92 321 6667788", terms: "Net 15 days. Consoles sealed-box only. Defective consoles replaced within 30 days." },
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
  audit: AuditEvent[];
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
        audit: [],
      };
      this.orgs.set(orgId, s);
      this.seed(orgId, s);
    }
    return s;
  }

  private seed(orgId: string, s: OrgState): void {
    let warehouseId: string | null = null;
    for (const name of SEED_LOCATIONS) {
      const loc: Location = { id: newId("loc"), orgId, name, parentId: name === "Main Warehouse" ? null : warehouseId };
      if (name === "Main Warehouse") warehouseId = loc.id;
      s.locations.set(name, loc);
    }
    // Suppliers first: seed products reference them as preferred supplier.
    const supplierIds: Record<string, string> = {};
    for (const sup of SEED_SUPPLIERS) {
      const supplier: Supplier = { id: newId("sup"), orgId, name: sup.name, contact: sup.contact, terms: sup.terms };
      s.suppliers.set(supplier.id, supplier);
      supplierIds[sup.key] = supplier.id;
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
    const switchOled = s.products.get("SKU-GAM-040")!;
    const redmi = s.products.get("SKU-PHN-011")!;
    const genuine: Order = { id: "ord_genuine", orgId, sku: switchOled.sku, qty: 8, status: "open", createdAt: new Date().toISOString() };
    const stale: Order = { id: "ord_stale", orgId, sku: redmi.sku, qty: 6, status: "cancelled", createdAt: new Date().toISOString() };
    s.orders.set(genuine.id, genuine);
    s.orders.set(stale.id, stale);
    // An open PO in history for the demo. The Q30 is low-stock but already on
    // this PO, so get_reorder_suggestions excludes it — the exclusion rule,
    // demoed live. Unit prices here are supplier cost, not sell price.
    const poSupplier = [...s.suppliers.values()].find((x) => x.name === "SoundWave Electronics")!;
    const po: PurchaseOrder = {
      id: "po_1001", orgId, supplierId: poSupplier.id, supplierName: poSupplier.name,
      status: "ordered",
      items: [
        { productId: s.products.get("SKU-AUD-025")!.id, sku: "SKU-AUD-025", qty: 20, unitPrice: 55 },
        { productId: s.products.get("SKU-AUD-023")!.id, sku: "SKU-AUD-023", qty: 10, unitPrice: 280 },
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


  async addLocation(orgId: string, name: string): Promise<Location> {
    const s = this.state(orgId);
    const clean = name.trim();
    if (!clean) throw new StockroomError("Location name is required.", "validation");
    if ([...s.locations.values()].some((l) => l.name.toLowerCase() === clean.toLowerCase())) throw new StockroomError(`Location "${clean}" already exists.`, "conflict");
    const warehouse = [...s.locations.values()].find((l) => l.name === "Main Warehouse");
    const loc: Location = { id: newId("loc"), orgId, name: clean, parentId: clean === "Main Warehouse" ? null : (warehouse?.id ?? null) };
    s.locations.set(clean, loc);
    return loc;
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


  async deleteSupplier(orgId: string, supplierId: string): Promise<{ id: string; name: string }> {
    const s = this.state(orgId);
    const sup = s.suppliers.get(supplierId);
    if (!sup) throw new StockroomError(`No supplier with id ${supplierId}.`, "not_found");
    if ([...s.products.values()].some((p) => p.supplierId === supplierId)) throw new StockroomError(`${sup.name} is still the preferred supplier of one or more products — reassign those first.`, "conflict");
    if ([...s.purchaseOrders.values()].some((po) => po.supplierId === supplierId)) throw new StockroomError(`${sup.name} still has purchase orders — cancel or receive those first.`, "conflict");
    s.suppliers.delete(supplierId);
    return { id: supplierId, name: sup.name };
  }

  async createPurchaseOrder(orgId: string, supplierId: string, items: { sku: string; qty: number; unitPrice: number }[], opts?: { draft?: boolean }): Promise<PurchaseOrder> {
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
    const po: PurchaseOrder = { id: newId("po"), orgId, supplierId, supplierName: supplier.name, status: opts?.draft ? "draft" : "ordered", items: poItems, createdAt: new Date().toISOString() };
    s.purchaseOrders.set(po.id, po);
    return po;
  }

  async submitPurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder> {
    const s = this.state(orgId);
    const po = s.purchaseOrders.get(poId);
    if (!po) throw new StockroomError(`No purchase order ${poId}.`, "not_found");
    if (po.status !== "draft") throw new StockroomError(`Purchase order ${poId} is ${po.status}, not a draft — only drafts can be submitted.`, "conflict");
    po.status = "ordered";
    return po;
  }

  async listPurchaseOrders(orgId: string): Promise<PurchaseOrder[]> {
    return [...this.state(orgId).purchaseOrders.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async receivePurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder> {
    const s = this.state(orgId);
    const po = s.purchaseOrders.get(poId);
    if (!po) throw new StockroomError(`No purchase order ${poId}.`, "not_found");
    if (po.status === "draft") throw new StockroomError(`Purchase order ${poId} is still a draft — submit it first before receiving.`, "conflict");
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

  async deleteProduct(orgId: string, sku: string): Promise<{ sku: string; cancelledOrders: number }> {
    const s = this.state(orgId);
    const key = sku.toUpperCase();
    const p = s.products.get(key);
    if (!p) throw new StockroomError(`No product with SKU ${sku}.`, "not_found");
    const blocking = [...s.purchaseOrders.values()].find((po) => (po.status === "ordered" || po.status === "draft") && po.items.some((i) => i.productId === p.id));
    if (blocking) throw new StockroomError(`${key} is on open purchase order ${blocking.id} — cancel that purchase order first.`, "conflict");
    let cancelledOrders = 0;
    for (const o of s.orders.values()) {
      if (o.sku === key && (o.status === "open" || o.status === "paid")) { o.status = "cancelled"; cancelledOrders++; }
    }
    for (const k of [...s.stock.keys()]) if (k.startsWith(`${key}|`)) s.stock.delete(k);
    for (const po of s.purchaseOrders.values()) po.items = po.items.filter((i) => i.productId !== p.id);
    s.products.delete(key);
    return { sku: key, cancelledOrders };
  }

  async cancelPurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder> {
    const s = this.state(orgId);
    const po = s.purchaseOrders.get(poId);
    if (!po) throw new StockroomError(`No purchase order ${poId}.`, "not_found");
    if (po.status === "received") throw new StockroomError(`Purchase order ${poId} was already received and cannot be cancelled.`, "conflict");
    if (po.status === "cancelled") throw new StockroomError(`Purchase order ${poId} is already cancelled.`, "conflict");
    po.status = "cancelled";
    return po;
  }

  async recordAudit(orgId: string, event: Omit<AuditEvent, "id" | "orgId" | "createdAt">): Promise<void> {
    const s = this.state(orgId);
    s.audit.push({ id: newId("aud"), orgId, ...event, createdAt: new Date().toISOString() });
  }

  async listAuditEvents(orgId: string, opts?: { action?: string; limit?: number }): Promise<AuditEvent[]> {
    const s = this.state(orgId);
    const all = opts?.action ? s.audit.filter((e) => e.action === opts.action) : s.audit;
    return [...all].reverse().slice(0, opts?.limit ?? 50);
  }

  async getInventoryReport(orgId: string, periodDays: number): Promise<InventoryReport> {
    const s = this.state(orgId);
    const products = [...s.products.values()].map((p) => this.withStock(s, p));
    const totalUnits = products.reduce((n, p) => n + p.totalStock, 0);
    const totalStockValue = Math.round(products.reduce((n, p) => n + p.totalStock * p.price, 0) * 100) / 100;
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
    // Movements inside the period only; supplier spend is lifetime because
    // received POs carry no received timestamp (see InventoryReport).
    const since = Date.now() - periodDays * 86_400_000;
    const inPeriod = s.movements.filter((m) => Date.parse(m.createdAt) >= since);
    let inboundUnits = 0, outboundUnits = 0, netUnits = 0;
    const bySku = new Map<string, { unitsMoved: number; netDelta: number }>();
    for (const m of inPeriod) {
      if (m.delta > 0) inboundUnits += m.delta;
      else outboundUnits += -m.delta;
      netUnits += m.delta;
      const agg = bySku.get(m.sku) ?? { unitsMoved: 0, netDelta: 0 };
      agg.unitsMoved += Math.abs(m.delta);
      agg.netDelta += m.delta;
      bySku.set(m.sku, agg);
    }
    const topMovers = [...bySku.entries()]
      .map(([sku, agg]) => ({ sku, name: s.products.get(sku)?.name ?? sku, unitsMoved: agg.unitsMoved, netDelta: agg.netDelta }))
      .sort((a, b) => b.unitsMoved - a.unitsMoved)
      .slice(0, 5);
    const spendBySupplier = new Map<string, { totalSpend: number; poCount: number }>();
    for (const po of s.purchaseOrders.values()) {
      if (po.status !== "received") continue;
      const agg = spendBySupplier.get(po.supplierId) ?? { totalSpend: 0, poCount: 0 };
      agg.totalSpend = Math.round((agg.totalSpend + po.items.reduce((n, i) => n + i.qty * i.unitPrice, 0)) * 100) / 100;
      agg.poCount += 1;
      spendBySupplier.set(po.supplierId, agg);
    }
    const supplierSpend = [...spendBySupplier.entries()]
      .map(([supplierId, agg]) => ({ supplierId, supplierName: s.suppliers.get(supplierId)?.name ?? supplierId, ...agg }))
      .sort((a, b) => b.totalSpend - a.totalSpend);
    return {
      periodDays, totalProducts: products.length, totalUnits, totalStockValue, valueByCategory,
      movementSummary: { inboundUnits, outboundUnits, netUnits, count: inPeriod.length },
      topMovers, supplierSpend,
    };
  }

  async getSupplierPerformance(orgId: string): Promise<SupplierPerformance[]> {
    const s = this.state(orgId);
    return [...s.suppliers.values()].map((sup) => {
      const pos = [...s.purchaseOrders.values()].filter((po) => po.supplierId === sup.id);
      const received = pos.filter((po) => po.status === "received");
      return {
        supplierId: sup.id,
        supplierName: sup.name,
        totalPOs: pos.length,
        draftPOs: pos.filter((po) => po.status === "draft").length,
        orderedPOs: pos.filter((po) => po.status === "ordered").length,
        receivedPOs: received.length,
        cancelledPOs: pos.filter((po) => po.status === "cancelled").length,
        receivedSpend: Math.round(received.reduce((n, po) => n + po.items.reduce((m, i) => m + i.qty * i.unitPrice, 0), 0) * 100) / 100,
        itemsSupplied: received.reduce((n, po) => n + po.items.reduce((m, i) => m + i.qty, 0), 0),
        productsLinked: [...s.products.values()].filter((p) => p.supplierId === sup.id).length,
        lastPoAt: pos.length ? [...pos].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0].createdAt : null,
      };
    }).sort((a, b) => b.receivedSpend - a.receivedSpend || a.supplierName.localeCompare(b.supplierName));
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
      // Migration 003 (db/migrations/003_audit_log.sql): audit trail — who
      // did what, when. Actor is the API key's role (no per-user identity in
      // this auth model); per-user audit is a Better Auth follow-up.
      await sql`CREATE TABLE IF NOT EXISTS audit_events (id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id), action TEXT NOT NULL, actor_role TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ DEFAULT now())`;
      await sql`CREATE INDEX IF NOT EXISTS idx_audit_org_action ON audit_events(org_id, action)`;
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
    const base = rows.map((r) => this.rowToProduct(r));
    // Stock + reservations for the whole page in TWO aggregate queries.
    // The old code ran withStock() per product (2 queries each, fired
    // concurrently with Promise.all) — with 29 products that is 58 Neon
    // requests in one burst and the list fails outright; with 8 it worked.
    // Three sequential queries total, however many products the org has.
    const stockRows = await sql`SELECT s.product_id, l.id AS location_id, l.name AS location_name, s.quantity FROM stock s JOIN locations l ON l.id = s.location_id JOIN products p ON p.id = s.product_id WHERE p.org_id = ${orgId}`;
    const stockByProduct = new Map<string, { locationId: string; locationName: string; quantity: number }[]>();
    for (const r of stockRows) {
      const list = stockByProduct.get(String(r.product_id)) ?? [];
      list.push({ locationId: String(r.location_id), locationName: String(r.location_name), quantity: Number(r.quantity) });
      stockByProduct.set(String(r.product_id), list);
    }
    const resRows = await sql`SELECT sku, COALESCE(SUM(qty), 0) AS reserved FROM orders WHERE org_id = ${orgId} AND status IN ('open', 'paid') GROUP BY sku`;
    const reservedBySku = new Map<string, number>(resRows.map((r) => [String(r.sku), Number(r.reserved ?? 0)]));
    let products: ProductWithStock[] = base.map((p) => {
      const locations = stockByProduct.get(p.id) ?? [];
      const totalStock = locations.reduce((n, l) => n + l.quantity, 0);
      const reserved = reservedBySku.get(p.sku) ?? 0;
      const available = totalStock - reserved;
      return { ...p, totalStock, reserved, available, isLow: totalStock < p.minQuantity, isOversold: available < 0, locations };
    });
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
    // Log the move like MemoryStore does (delta 0 — total stock unchanged):
    // without this, a move is invisible in stock history on Neon.
    const toRows = await sql`SELECT name FROM locations WHERE org_id = ${orgId} AND id = ${toLocationId} LIMIT 1`;
    const toName = toRows.length > 0 ? String(toRows[0].name) : toLocationId;
    await sql`INSERT INTO stock_movements (id, org_id, sku, delta, reason) VALUES (${`mov_${Math.random().toString(36).slice(2)}`}, ${orgId}, ${current.sku}, ${0}, ${`moved ${qty} to ${toName}`})`;
    const after = await this.getProduct(orgId, sku);
    if (!after) throw new StockroomError("Product could not be read back after move.", "conflict");
    return after;
  }


  async addLocation(orgId: string, name: string): Promise<Location> {
    const sql = this.client();
    const clean = name.trim();
    if (!clean) throw new StockroomError("Location name is required.", "validation");
    const dup = await sql`SELECT id FROM locations WHERE org_id = ${orgId} AND LOWER(name) = LOWER(${clean}) LIMIT 1`;
    if (dup.length > 0) throw new StockroomError(`Location "${clean}" already exists.`, "conflict");
    const id = `loc_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const wh = await sql`SELECT id FROM locations WHERE org_id = ${orgId} AND name = 'Main Warehouse' LIMIT 1`;
    const parentId = clean === "Main Warehouse" ? null : (wh.length > 0 ? String(wh[0].id) : null);
    await sql`INSERT INTO locations (id, org_id, name, parent_id) VALUES (${id}, ${orgId}, ${clean}, ${parentId})`;
    return { id, orgId, name: clean, parentId };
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


  async deleteSupplier(orgId: string, supplierId: string): Promise<{ id: string; name: string }> {
    const sql = this.client();
    const rows = await sql`SELECT * FROM suppliers WHERE org_id = ${orgId} AND id = ${supplierId} LIMIT 1`;
    if (rows.length === 0) throw new StockroomError(`No supplier with id ${supplierId}.`, "not_found");
    const usedByProduct = await sql`SELECT id FROM products WHERE org_id = ${orgId} AND supplier_id = ${supplierId} LIMIT 1`;
    if (usedByProduct.length > 0) throw new StockroomError(`${String(rows[0].name)} is still the preferred supplier of one or more products — reassign those first.`, "conflict");
    const usedByPo = await sql`SELECT id FROM purchase_orders WHERE org_id = ${orgId} AND supplier_id = ${supplierId} LIMIT 1`;
    if (usedByPo.length > 0) throw new StockroomError(`${String(rows[0].name)} still has purchase orders — cancel or receive those first.`, "conflict");
    await sql`DELETE FROM suppliers WHERE id = ${supplierId} AND org_id = ${orgId}`;
    return { id: supplierId, name: String(rows[0].name) };
  }

  async createPurchaseOrder(orgId: string, supplierId: string, items: { sku: string; qty: number; unitPrice: number }[], opts?: { draft?: boolean }): Promise<PurchaseOrder> {
    const sql = this.client();
    const sup = await sql`SELECT * FROM suppliers WHERE org_id = ${orgId} AND id = ${supplierId} LIMIT 1`;
    if (sup.length === 0) throw new StockroomError(`No supplier with id ${supplierId}.`, "not_found");
    if (items.length === 0) throw new StockroomError("A purchase order needs at least one item.", "validation");
    const poId = `po_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    const status = opts?.draft ? "draft" : "ordered";
    await sql`INSERT INTO purchase_orders (id, org_id, supplier_id, status) VALUES (${poId}, ${orgId}, ${supplierId}, ${status})`;
    const poItems: PurchaseOrderItem[] = [];
    for (const it of items) {
      const p = await this.getProduct(orgId, it.sku);
      if (!p) throw new StockroomError(`No product with SKU ${it.sku}.`, "not_found");
      await sql`INSERT INTO po_items (po_id, product_id, qty, unit_price) VALUES (${poId}, ${p.id}, ${it.qty}, ${it.unitPrice})`;
      poItems.push({ productId: p.id, sku: p.sku, qty: it.qty, unitPrice: it.unitPrice });
    }
    return { id: poId, orgId, supplierId, supplierName: String(sup[0].name), status, items: poItems, createdAt: new Date().toISOString() };
  }

  async submitPurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder> {
    const pos = await this.listPurchaseOrders(orgId);
    const po = pos.find((p) => p.id === poId);
    if (!po) throw new StockroomError(`No purchase order ${poId}.`, "not_found");
    if (po.status !== "draft") throw new StockroomError(`Purchase order ${poId} is ${po.status}, not a draft — only drafts can be submitted.`, "conflict");
    const sql = this.client();
    await sql`UPDATE purchase_orders SET status = 'ordered' WHERE id = ${poId} AND org_id = ${orgId}`;
    return { ...po, status: "ordered" };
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
    if (po.status === "draft") throw new StockroomError(`Purchase order ${poId} is still a draft — submit it first before receiving.`, "conflict");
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

  async deleteProduct(orgId: string, sku: string): Promise<{ sku: string; cancelledOrders: number }> {
    const p = await this.getProduct(orgId, sku);
    if (!p) throw new StockroomError(`No product with SKU ${sku}.`, "not_found");
    const sql = this.client();
    const blocking = await sql`SELECT po.id FROM po_items pi JOIN purchase_orders po ON po.id = pi.po_id WHERE po.org_id = ${orgId} AND pi.product_id = ${p.id} AND po.status IN ('draft', 'ordered') LIMIT 1`;
    if (blocking.length > 0) throw new StockroomError(`${p.sku} is on open purchase order ${String(blocking[0].id)} — cancel that purchase order first.`, "conflict");
    const cancelled = await sql`UPDATE orders SET status = 'cancelled' WHERE org_id = ${orgId} AND sku = ${p.sku} AND status IN ('open', 'paid') RETURNING id`;
    await sql`DELETE FROM stock WHERE product_id = ${p.id}`;
    await sql`DELETE FROM po_items WHERE product_id = ${p.id}`;
    await sql`DELETE FROM products WHERE id = ${p.id} AND org_id = ${orgId}`;
    return { sku: p.sku, cancelledOrders: cancelled.length };
  }

  async cancelPurchaseOrder(orgId: string, poId: string): Promise<PurchaseOrder> {
    const pos = await this.listPurchaseOrders(orgId);
    const po = pos.find((x) => x.id === poId);
    if (!po) throw new StockroomError(`No purchase order ${poId}.`, "not_found");
    if (po.status === "received") throw new StockroomError(`Purchase order ${poId} was already received and cannot be cancelled.`, "conflict");
    if (po.status === "cancelled") throw new StockroomError(`Purchase order ${poId} is already cancelled.`, "conflict");
    const sql = this.client();
    await sql`UPDATE purchase_orders SET status = 'cancelled' WHERE id = ${poId} AND org_id = ${orgId}`;
    return { ...po, status: "cancelled" };
  }

  async recordAudit(orgId: string, event: Omit<AuditEvent, "id" | "orgId" | "createdAt">): Promise<void> {
    const sql = this.client();
    const id = `aud_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
    await sql`INSERT INTO audit_events (id, org_id, action, actor_role, entity_type, entity_id, summary) VALUES (${id}, ${orgId}, ${event.action}, ${event.actorRole}, ${event.entityType}, ${event.entityId}, ${event.summary})`;
  }

  async listAuditEvents(orgId: string, opts?: { action?: string; limit?: number }): Promise<AuditEvent[]> {
    const sql = this.client();
    const limit = opts?.limit ?? 50;
    const rows = opts?.action
      ? await sql`SELECT * FROM audit_events WHERE org_id = ${orgId} AND action = ${opts.action} ORDER BY created_at DESC LIMIT ${limit}`
      : await sql`SELECT * FROM audit_events WHERE org_id = ${orgId} ORDER BY created_at DESC LIMIT ${limit}`;
    return rows.map((r) => ({
      id: String(r.id), orgId: String(r.org_id), action: String(r.action), actorRole: String(r.actor_role),
      entityType: String(r.entity_type), entityId: String(r.entity_id), summary: String(r.summary ?? ""),
      createdAt: String(r.created_at),
    }));
  }

  async getInventoryReport(orgId: string, periodDays: number): Promise<InventoryReport> {
    const { products, total } = await this.listProducts(orgId, { limit: 1000 });
    const totalUnits = products.reduce((n, p) => n + p.totalStock, 0);
    const totalStockValue = Math.round(products.reduce((n, p) => n + p.totalStock * p.price, 0) * 100) / 100;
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
    const sql = this.client();
    const moveRows = await sql`SELECT sku, delta FROM stock_movements WHERE org_id = ${orgId} AND created_at >= now() - INTERVAL '1 day' * ${periodDays}`;
    let inboundUnits = 0, outboundUnits = 0, netUnits = 0;
    const bySku = new Map<string, { unitsMoved: number; netDelta: number }>();
    for (const r of moveRows) {
      const delta = Number(r.delta);
      if (delta > 0) inboundUnits += delta;
      else outboundUnits += -delta;
      netUnits += delta;
      const agg = bySku.get(String(r.sku)) ?? { unitsMoved: 0, netDelta: 0 };
      agg.unitsMoved += Math.abs(delta);
      agg.netDelta += delta;
      bySku.set(String(r.sku), agg);
    }
    const nameBySku = new Map(products.map((p) => [p.sku, p.name]));
    const topMovers = [...bySku.entries()]
      .map(([sku, agg]) => ({ sku, name: nameBySku.get(sku) ?? sku, unitsMoved: agg.unitsMoved, netDelta: agg.netDelta }))
      .sort((a, b) => b.unitsMoved - a.unitsMoved)
      .slice(0, 5);
    // Lifetime spend (received POs carry no received timestamp — same
    // documented limitation as in MemoryStore).
    const spendRows = await sql`SELECT po.supplier_id AS supplier_id, s.name AS supplier_name, SUM(pi.qty * pi.unit_price) AS total_spend, COUNT(DISTINCT po.id) AS po_count FROM purchase_orders po JOIN po_items pi ON pi.po_id = po.id JOIN suppliers s ON s.id = po.supplier_id WHERE po.org_id = ${orgId} AND po.status = 'received' GROUP BY po.supplier_id, s.name ORDER BY total_spend DESC`;
    const supplierSpend = spendRows.map((r) => ({
      supplierId: String(r.supplier_id), supplierName: String(r.supplier_name),
      totalSpend: Math.round(Number(r.total_spend) * 100) / 100, poCount: Number(r.po_count),
    }));
    return {
      periodDays, totalProducts: total, totalUnits, totalStockValue, valueByCategory,
      movementSummary: { inboundUnits, outboundUnits, netUnits, count: moveRows.length },
      topMovers, supplierSpend,
    };
  }

  async getSupplierPerformance(orgId: string): Promise<SupplierPerformance[]> {
    const sql = this.client();
    const sups = await this.listSuppliers(orgId);
    const countRows = await sql`SELECT supplier_id, status, COUNT(*) AS n FROM purchase_orders WHERE org_id = ${orgId} GROUP BY supplier_id, status`;
    const spendRows = await sql`SELECT po.supplier_id AS supplier_id, SUM(pi.qty * pi.unit_price) AS spend, SUM(pi.qty) AS units FROM purchase_orders po JOIN po_items pi ON pi.po_id = po.id WHERE po.org_id = ${orgId} AND po.status = 'received' GROUP BY po.supplier_id`;
    const linkedRows = await sql`SELECT supplier_id, COUNT(*) AS n FROM products WHERE org_id = ${orgId} AND supplier_id IS NOT NULL GROUP BY supplier_id`;
    const lastRows = await sql`SELECT supplier_id, MAX(created_at) AS last_po FROM purchase_orders WHERE org_id = ${orgId} GROUP BY supplier_id`;
    const counts = new Map<string, Record<string, number>>();
    for (const r of countRows) {
      const m = counts.get(String(r.supplier_id)) ?? {};
      m[String(r.status)] = Number(r.n);
      counts.set(String(r.supplier_id), m);
    }
    const spend = new Map<string, { spend: number; units: number }>(
      spendRows.map((r) => [String(r.supplier_id), { spend: Number(r.spend), units: Number(r.units) }]),
    );
    const linked = new Map<string, number>(linkedRows.map((r) => [String(r.supplier_id), Number(r.n)]));
    const last = new Map<string, string>(lastRows.map((r) => [String(r.supplier_id), String(r.last_po)]));
    return sups.map((sup) => {
      const c = counts.get(sup.id) ?? {};
      const sp = spend.get(sup.id) ?? { spend: 0, units: 0 };
      return {
        supplierId: sup.id,
        supplierName: sup.name,
        totalPOs: (c.draft ?? 0) + (c.ordered ?? 0) + (c.received ?? 0) + (c.cancelled ?? 0),
        draftPOs: c.draft ?? 0,
        orderedPOs: c.ordered ?? 0,
        receivedPOs: c.received ?? 0,
        cancelledPOs: c.cancelled ?? 0,
        receivedSpend: Math.round(sp.spend * 100) / 100,
        itemsSupplied: sp.units,
        productsLinked: linked.get(sup.id) ?? 0,
        lastPoAt: last.get(sup.id) ?? null,
      };
    }).sort((a, b) => b.receivedSpend - a.receivedSpend || a.supplierName.localeCompare(b.supplierName));
  }
}
