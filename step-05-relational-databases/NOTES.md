https://learn-mcp-step-05.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 05: Relational Databases and Normal Forms with Neon

**Live MCP URL:** https://learn-mcp-step-05.codewithhamza119.workers.dev/mcp
(deployed 12 Dec 2026 as Worker `learn-mcp-step-05`; `/health`, tools/list and a live `answer_business_question` for both demo companies verified by curl.)

## What is actually built and live

- Migrations: `001_staging_flat.sql` (flat spreadsheet, one row per order
  line) and `002_normalized_3nf.sql` (`organizations`, `customers`,
  `categories`, `products`, `orders`, `order_items`, every row with
  `org_id`, company in every uniqueness rule) including the
  staging → 3NF transform (`INSERT ... SELECT DISTINCT`).
- Tools: `describe_schema`, `answer_business_question` (ten named questions,
  each a fixed parameterized query with `org_id = $1` — the model never
  writes SQL), `compare_designs` (same question flat vs normalized + the
  update/insert/delete anomalies with real row counts), `whoami`.
- Neon path: with `DATABASE_URL` set, tools query Neon over its HTTPS
  serverless endpoint with parameterized SQL (`src/neon.ts`). Without it,
  the in-memory fallback serves the same normalized dataset derived from the
  flat rows by `normalize()` and every answer states its data source.
- Tests: 4 passing — transform loses no rows/revenue, 3NF spot-checks, all
  ten questions tenant-scoped and company-different, anomalies, MCP calls.

## 1NF / 2NF / 3NF walkthrough

- **1NF** — atomic values, no repeating groups: the flat file already has
  one value per cell; one row per order line.
- **2NF** — no partial dependency on a composite key: order lines are keyed
  by (order_id, product_id), but customer name depended only on the order
  and product price only on the product, so customers/products/orders moved
  to their own tables and `order_items` keeps only line facts.
- **3NF** — no transitive dependency: category name reached the flat row
  through the product, and customer city/email through the customer; both
  now live exactly once (`categories`, `customers`). `order_items.unit_price`
  is the price charged at sale time, deliberately frozen, while
  `products.unit_price` is today's catalogue price.

## ER diagram

```
organizations 1───* customers 1───* orders 1───* order_items *───1 products *───1 categories
      │                                                              (org_id on every table)
      └──────────── org_id on customers, categories, products, orders
staging.sales_flat  ──(INSERT SELECT DISTINCT)──▶  the five tables above
```

The same schema as a Mermaid ER diagram (from `db/migrations/002_normalized_3nf.sql`;
`org_id` is on customers, categories, products and orders — `order_items` inherits
tenancy through its order):

```mermaid
erDiagram
    organizations ||--o{ customers : "org_id"
    organizations ||--o{ categories : "org_id"
    organizations ||--o{ products : "org_id"
    organizations ||--o{ orders : "org_id"
    customers ||--o{ orders : "customer_id"
    categories ||--o{ products : "category_id"
    orders ||--o{ order_items : "order_id"
    products ||--o{ order_items : "product_id"
    organizations {
        text id PK
        text name
        timestamptz created_at
    }
    customers {
        text id PK
        text org_id FK
        text name
        text city
        text email "unique per org"
    }
    categories {
        text id PK
        text org_id FK
        text name "unique per org"
    }
    products {
        text id PK
        text org_id FK
        text name
        text category_id FK
        numeric unit_price "catalogue price today"
    }
    orders {
        text id PK
        text org_id FK
        text customer_id FK
        date order_date
    }
    order_items {
        text order_id PK, FK
        text product_id PK, FK
        int quantity
        numeric unit_price "price charged, frozen at sale time"
    }
```

## Pending — honest status (not done, not claimed)

- Migrations have **not yet been run on a fresh Neon branch** (`step-05`)
  and no `DATABASE_URL` is set on the deployed Worker, so the live server is
  serving the in-memory demo dataset (it says so in every answer). The SQL
  is written and the transform logic is tested in-memory; running it against
  Neon and setting the secret is the remaining step.
- Screenshots (`claude.png`, `chatgpt.png`): **pending** — not taken yet; they must show this step working in Claude and ChatGPT. I will not claim them until the files exist in this folder.
- Works in claude.ai / Claude Desktop and in ChatGPT (custom MCP server): **pending live client check** — the `/mcp` endpoint is verified by curl (initialize/tools/list/tools/call) but not yet connected inside either client.
- Git tag + push + submission form: **pending** — done by me in GitHub Desktop after review (tag name in the README checklist). No tag is claimed here.

## Reflection

What I learned: normal forms are not theory for exams — each one removes a concrete way the flat spreadsheet can contradict itself when data changes.
What was hard: keeping the SQL transform and the in-memory `normalize()` telling exactly the same story, so demo answers match what Neon will return.
What I will learn next on my own: run the migrations on a fresh Neon branch, set `DATABASE_URL`, and compare live Neon answers against the demo dataset.
