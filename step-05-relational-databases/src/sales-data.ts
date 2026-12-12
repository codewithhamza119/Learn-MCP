// Deterministic demo sales dataset: one flat spreadsheet row per order line
// (the staging shape), for two companies. The normalized 3NF tables are
// DERIVED from these rows by normalize() — the same transform the SQL
// migration performs with INSERT ... SELECT DISTINCT. When DATABASE_URL is
// set the tools query Neon instead (see neon.ts); this dataset is the
// in-memory fallback so the server runs with zero accounts.

export interface FlatRow {
  orgId: string; orderId: string; orderDate: string;
  customerId: string; customerName: string; customerCity: string; customerEmail: string;
  productId: string; productName: string; category: string; unitPrice: number;
  quantity: number;
}

function rows(orgId: string, prefix: string, scale: number): FlatRow[] {
  const customers = [
    [`${prefix}-C1`, "Karachi Wholesale", "Karachi"], [`${prefix}-C2`, "Lahore Mart", "Lahore"],
    [`${prefix}-C3`, "Islamabad Stores", "Islamabad"], [`${prefix}-C4`, "Faisalabad Foods", "Faisalabad"],
  ] as const;
  const products = [
    [`${prefix}-P1`, "Cooking Oil 5L", "Grocery", 1450], [`${prefix}-P2`, "Basmati Rice 10kg", "Grocery", 3200],
    [`${prefix}-P3`, "LED Bulb 12W", "Electrical", 450], [`${prefix}-P4`, "Ceiling Fan 56in", "Electrical", 8900],
    [`${prefix}-P5`, "Detergent 3kg", "Household", 1150], [`${prefix}-P6`, "Shampoo 500ml", "Household", 620],
  ] as const;
  const out: FlatRow[] = [];
  let n = 0;
  for (let month = 1; month <= 12; month++) {
    for (let k = 0; k < 4; k++) {
      if (prefix === "GLBX" && month % 3 === 0 && k === 3) continue; // Globex trades less
      n++;
      const orderId = `${prefix}-ORD-${String(n).padStart(3, "0")}`;
      const date = `2026-${String(month).padStart(2, "0")}-${String(3 + k * 6).padStart(2, "0")}`;
      const cust = customers[(month + k) % customers.length];
      const lines = 1 + ((month + k) % 3);
      for (let l = 0; l < lines; l++) {
        const prod = products[(month * 2 + k + l) % products.length];
        out.push({
          orgId, orderId, orderDate: date,
          customerId: cust[0], customerName: cust[1], customerCity: cust[2],
          customerEmail: `${cust[0].toLowerCase()}@example.com`,
          productId: prod[0], productName: prod[1], category: prod[2], unitPrice: prod[3],
          quantity: Math.max(1, Math.round(scale * (2 + ((month + k * 3 + l * 5) % 18)))),
        });
      }
    }
  }
  return out;
}

export const FLAT_ROWS: FlatRow[] = [
  ...rows("org_acme", "ACME", 1),
  ...rows("org_globex", "GLBX", 0.6),
];

export interface Normalized {
  customers: { id: string; orgId: string; name: string; city: string; email: string }[];
  categories: { id: string; orgId: string; name: string }[];
  products: { id: string; orgId: string; name: string; categoryId: string; unitPrice: number }[];
  orders: { id: string; orgId: string; customerId: string; orderDate: string }[];
  orderItems: { orderId: string; productId: string; quantity: number; unitPrice: number }[];
}

/** Flat -> 3NF. Customer facts depend only on customer_id, product facts only
 *  on product_id, category name only on category_id: no transitive deps. */
export function normalize(flat: FlatRow[]): Normalized {
  const customers = new Map<string, Normalized["customers"][number]>();
  const categories = new Map<string, Normalized["categories"][number]>();
  const products = new Map<string, Normalized["products"][number]>();
  const orders = new Map<string, Normalized["orders"][number]>();
  const orderItems: Normalized["orderItems"] = [];
  for (const r of flat) {
    const catId = `${r.orgId}:${r.category}`;
    if (!customers.has(r.customerId)) customers.set(r.customerId, { id: r.customerId, orgId: r.orgId, name: r.customerName, city: r.customerCity, email: r.customerEmail });
    if (!categories.has(catId)) categories.set(catId, { id: catId, orgId: r.orgId, name: r.category });
    if (!products.has(r.productId)) products.set(r.productId, { id: r.productId, orgId: r.orgId, name: r.productName, categoryId: catId, unitPrice: r.unitPrice });
    if (!orders.has(r.orderId)) orders.set(r.orderId, { id: r.orderId, orgId: r.orgId, customerId: r.customerId, orderDate: r.orderDate });
    orderItems.push({ orderId: r.orderId, productId: r.productId, quantity: r.quantity, unitPrice: r.unitPrice });
  }
  return { customers: [...customers.values()], categories: [...categories.values()], products: [...products.values()], orders: [...orders.values()], orderItems };
}

export const DB = normalize(FLAT_ROWS);
