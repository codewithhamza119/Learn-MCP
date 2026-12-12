https://learn-mcp-step-11.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 11: Durable Objects

**Live MCP URL:** `https://learn-mcp-step-11.codewithhamza119.workers.dev/mcp` (deployed 12 Dec 2026; `/health` live verified, mode `fallback-in-memory`)

## Kya banaya

- `UserState` Durable Object class asal code mein: draft order + rate-limit counter, `alarm()` aik din purana draft saaf karta hai.
- Object ka naam hamesha `org:<orgId>:user:<userId>` — verified credentials se, tool input se kabhi nahi.
- Tools: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` (order banata hai, draft saaf), `create_order`, `list_my_orders`. Har write tool pehle rate limit check karta hai (default 30/min, `RATE_LIMIT_PER_MIN`).
- `wrangler.jsonc` mein DO binding `USER_STATE` + migration (`new_sqlite_classes: ["UserState"]`) declare hai.

## Sachai — live binding

- **Binding deploy baqi hai:** ye deploy Workers Scripts API helper se hua hai jo sirf plain-text bindings bhejta hai, is liye live worker mein asal binding NAHI hai. Code aur `wrangler.jsonc` mein binding/migration/queue/DLQ sab declare hai; `wrangler deploy` chalane se asal binding attach hogi. Tab tak runtime fallback chalta hai aur har result + `/health` mode sachai se batata hai.

- Fallback mein wohi `UserState` class in-memory storage ke saath chalti hai (same interface). Isolate badalne par draft kho sakta hai — ye fallback ki hadd hai, asal DO mein ye masla nahi hoga kyunke storage durable hai.

## Tests

`npm test` — 6/6 pass: draft kai calls mein banta + submit hota hai, tenant/user isolation, rate-limit error, alarm fresh draft nahi urata, khaali draft submit refused, health mode sachai.

## Pending — sachai (not done yet)

- **Screenshots pending:** `claude.png` / `chatgpt.png` abhi nahi liye gaye — Partner ke Claude/ChatGPT account se live check ke baad hi lagenge. Koi fake screenshot nahi.
- **Git push / tag pending:** code local hai; push aur `step-NN-done` tag Partner ke kehne par hoga.
- **Auth:** API-key per company (`STOCKROOM_API_KEYS` secret) production shape hai; bina keys ke demo headers (`x-org-id`/`x-user-id`/`x-role`) chalte hain jo sirf local/test ke liye hain. Live worker par abhi keys set nahi, is liye demo mode hai — asal users se pehle keys set karna lazmi hai.
- **Storage:** business records isolate memory mein hain (seeded demo data). Production shape Neon tables hain (`org_id` har row par), capstone step-21 pattern par. Isolate badalne par in-memory state kho sakta hai.

## Reflection

- Seekha: Durable Object per-key strongly consistent state ke liye hai — draft aur rate counter bilkul wahi cheez hain, business records Neon mein rehne chahiye.
- Mushkil: binding na hone par bhi wohi interface rakhna taake code jhoota na lage; fallback ko har jagah label kiya.
- Agla: `wrangler deploy` se asal DO attach karke alarm aur persistence live verify karna.
