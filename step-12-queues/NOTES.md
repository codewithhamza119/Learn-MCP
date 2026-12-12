https://learn-mcp-step-12.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 12: Queues

**Live MCP URL:** `https://learn-mcp-step-12.codewithhamza119.workers.dev/mcp` (deployed 12 Dec 2026; 13 Dec 2026 ko Queue + DLQ binding live ho gayi — `/health` + live import queue mode se done verified)

## Kya banaya

- `bulk_import_orders`: CSV header validate (`sku,qty,customer_name`), 50k char limit, rows 10-10 ke batches mein `learn-mcp-step-12-order-imports` queue par, foran import ID wapas.
- Worker ka `queue()` consumer asal code mein: har batch insert, `(importId, rowNumber)` key se idempotent — redelivery dobara nahi likhti.
- `get_import_status`: rows done/failed + wajah. Doosri company ka import ID kuch nahi batata.
- Tenant envelope har message mein; consumer write se pehle envelope AUR membership dobara check karta hai — user mid-import remove ho to baqi batches refused (test hai).
- `wrangler.jsonc`: producer binding, consumer config, `max_retries: 3`, dead-letter queue `learn-mcp-step-12-order-imports-dlq` declare.

## Sachai — live binding

- **Binding live hai (13 Dec 2026):** asal Queue `learn-mcp-step-12-order-imports` aur dead-letter queue `learn-mcp-step-12-order-imports-dlq` dono bound hain; `/health` `queue: "bound"` batata hai. Live import queue mode se chala aur status `done` verified hua — ab import inline fallback se nahi, asal queue consumer se process hota hai.

- Code mein inline fallback ab bhi hai (local/test ke liye, result mein `mode: "fallback-inline"`), lekin live deploy asal queue use karta hai aur mode sachai se bataya jata hai. Import status ka record ab bhi self-describing handle se milta hai; production mein ye record Neon `imports` table se aayega.

## File uploads (looking ahead)

Abhi CSV tool call ke text mein aati hai, model context se guzarti hai, is liye size limit rakhi hai. MCP File Uploads extension (experimental draft) support aane par `bulk_import_orders` badal jayega: server pre-signed upload URL dega (Cloudflare R2, key `org:<orgId>:` prefix ke saath), client file seedha HTTPS par bhejega, bytes model se nahi guzrenge, phir queue wahi batches process karegi.

## Tests

`npm test` — 7/7 pass: import + invalid row report, tenant isolation, header validation, idempotent redelivery, mid-import removal refusal, envelope mismatch refusal, health sachai.

## Pending — sachai (not done yet)

- **Screenshots pending:** `claude.png` / `chatgpt.png` abhi nahi liye gaye — Partner ke Claude/ChatGPT account se live check ke baad hi lagenge. Koi fake screenshot nahi.
- **Git push / tag pending:** code local hai; push aur `step-NN-done` tag Partner ke kehne par hoga.
- **Auth:** API-key per company (`STOCKROOM_API_KEYS` secret) production shape hai; bina keys ke demo headers (`x-org-id`/`x-user-id`/`x-role`) chalte hain jo sirf local/test ke liye hain. Live worker par abhi keys set nahi, is liye demo mode hai — asal users se pehle keys set karna lazmi hai.
- **Storage:** business records isolate memory mein hain (seeded demo data). Production shape Neon tables hain (`org_id` har row par), capstone step-21 pattern par. Isolate badalne par in-memory state kho sakta hai.

## Reflection

- Seekha: queue at-least-once hai, is liye har write idempotent hona lazmi hai — key design hi asal kaam hai.
- Mushkil: authority ko enqueue time par nahi, write time par check karna; consumer mein dobara membership check lagaya.
- Agla: asal queue + DLQ live hain (13 Dec) aur live import done verified hai; ab jaan boojh kar fail honay walay batch ka retry/DLQ behaviour live dekhna.
