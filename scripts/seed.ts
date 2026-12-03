/**
 * Builds data/demo.sqlite: a small, fully synthetic retail dataset
 * (stores, products, customers, orders, order_items).
 * Deterministic: the same seed always produces the same database.
 */
import Database from "better-sqlite3";
import { mkdirSync, rmSync, existsSync } from "node:fs";
import { dirname } from "node:path";

const OUT = process.argv[2] ?? "data/demo.sqlite";

let state = 20261203;
const rand = () => {
  // mulberry32
  state |= 0;
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const int = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));

mkdirSync(dirname(OUT), { recursive: true });
if (existsSync(OUT)) rmSync(OUT);
const db = new Database(OUT);

db.exec(`
CREATE TABLE stores (
  store_id    INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  city        TEXT NOT NULL,
  region      TEXT NOT NULL,
  opened_on   TEXT NOT NULL
);
CREATE TABLE products (
  product_id  INTEGER PRIMARY KEY,
  sku         TEXT NOT NULL UNIQUE,
  name        TEXT NOT NULL,
  category    TEXT NOT NULL,
  unit_cost   REAL NOT NULL,
  list_price  REAL NOT NULL
);
CREATE TABLE customers (
  customer_id INTEGER PRIMARY KEY,
  segment     TEXT NOT NULL,
  city        TEXT NOT NULL,
  signed_up   TEXT NOT NULL
);
CREATE TABLE orders (
  order_id    INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(customer_id),
  store_id    INTEGER NOT NULL REFERENCES stores(store_id),
  ordered_at  TEXT NOT NULL,
  channel     TEXT NOT NULL,
  status      TEXT NOT NULL
);
CREATE TABLE order_items (
  order_id    INTEGER NOT NULL REFERENCES orders(order_id),
  line_no     INTEGER NOT NULL,
  product_id  INTEGER NOT NULL REFERENCES products(product_id),
  quantity    INTEGER NOT NULL,
  unit_price  REAL NOT NULL,
  discount    REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (order_id, line_no)
);
CREATE INDEX idx_orders_date ON orders(ordered_at);
CREATE INDEX idx_items_product ON order_items(product_id);
`);

const regions = {
  North: ["Hanoi", "Hai Phong", "Bac Ninh"],
  Central: ["Da Nang", "Hue"],
  South: ["Ho Chi Minh City", "Can Tho", "Bien Hoa"],
} as const;
const cities = Object.values(regions).flat();

const insStore = db.prepare("INSERT INTO stores VALUES (?,?,?,?,?)");
let sid = 1;
for (const [region, cs] of Object.entries(regions)) {
  for (const city of cs) {
    insStore.run(sid, `${city} Store`, city, region, `20${int(18, 23)}-0${int(1, 9)}-1${int(0, 9)}`);
    sid++;
  }
}
const storeCount = sid - 1;

const catalog: Record<string, [string, number][]> = {
  Furniture: [["Oak desk", 180], ["Office chair", 95], ["Bookshelf", 70], ["Standing desk", 260]],
  Electronics: [["27-inch monitor", 210], ["Mechanical keyboard", 60], ["Wireless mouse", 18], ["USB-C dock", 85]],
  Stationery: [["Notebook pack", 6], ["Gel pens (10)", 4], ["Desk organizer", 12]],
  Lighting: [["LED desk lamp", 28], ["Floor lamp", 55]],
};
const insProduct = db.prepare("INSERT INTO products VALUES (?,?,?,?,?,?)");
const products: { id: number; price: number }[] = [];
let pid = 1;
for (const [cat, items] of Object.entries(catalog)) {
  for (const [name, cost] of items) {
    const price = Math.round(cost * (1.35 + rand() * 0.4) * 100) / 100;
    insProduct.run(pid, `SKU-${String(pid).padStart(4, "0")}`, name, cat, cost, price);
    products.push({ id: pid, price });
    pid++;
  }
}

const insCustomer = db.prepare("INSERT INTO customers VALUES (?,?,?,?)");
const CUSTOMERS = 400;
for (let c = 1; c <= CUSTOMERS; c++) {
  insCustomer.run(c, pick(["Consumer", "Consumer", "Small business", "Enterprise"]), pick(cities), `2025-${String(int(1, 12)).padStart(2, "0")}-${String(int(1, 28)).padStart(2, "0")}`);
}

const insOrder = db.prepare("INSERT INTO orders VALUES (?,?,?,?,?,?)");
const insItem = db.prepare("INSERT INTO order_items VALUES (?,?,?,?,?,?)");
const ORDERS = 3000;
db.transaction(() => {
  for (let o = 1; o <= ORDERS; o++) {
    const month = int(1, 12);
    const day = int(1, 28);
    const status = rand() < 0.06 ? "cancelled" : rand() < 0.04 ? "returned" : "completed";
    insOrder.run(o, int(1, CUSTOMERS), int(1, storeCount), `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}T${String(int(8, 21)).padStart(2, "0")}:${String(int(0, 59)).padStart(2, "0")}:00`, pick(["store", "store", "online", "phone"]), status);
    const lines = int(1, 4);
    for (let l = 1; l <= lines; l++) {
      const p = pick(products);
      const discount = rand() < 0.2 ? pick([0.05, 0.1, 0.15]) : 0;
      insItem.run(o, l, p.id, int(1, 3), p.price, discount);
    }
  }
})();

db.close();
console.log(`Wrote ${OUT}: ${storeCount} stores, ${products.length} products, ${CUSTOMERS} customers, ${ORDERS} orders`);
