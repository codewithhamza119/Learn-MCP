https://learn-mcp-step-15.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 15: Events

**Live MCP URL:** `https://learn-mcp-step-15.codewithhamza119.workers.dev/mcp` (deployed 12 Dec 2026; live `create_order` → `order.created` verified, mode `fallback-inline`)

## Kya banaya

- Do events: `order.created` (orderId, totalUsd, customerName) aur `sales.threshold_reached` (month, totalUsd, thresholdUsd = 10,000). Payload chhota, IDs + totals, full record ya personal data nahi.
- Har event ki unique ID; consumer ID se dedupe karta hai — dobara delivery nuqsan nahi karti (test hai).
- Threshold event har company ke liye mahine mein sirf aik dafa.
- Subscriptions per company-user: `subscribe_events`, `list_subscriptions`, `unsubscribe_events` tools + `events/subscribe` / `events/unsubscribe` / `events/list` extension methods.
- `list_recent_events` polling fallback un clients ke liye jin mein extension nahi.
- `UserState` DO class (subscriptions + last threshold) aur Queue producer/consumer + DLQ `wrangler.jsonc` mein declare; events queue se jate hain taake slow client `create_order` ko na roke.

## Support status — sachai

Events extension naya hai aur client support partial/roll-out mein hai (MCP client support matrix se confirm karna baqi hai). Is server ne subscription surface + polling fallback dono diye hain, is liye feature aaj har client mein kaam karta hai aur jahan push support aayega wahan upgrade ho jayega. `get_event_support` tool yehi status sachai se batata hai. Live Claude/ChatGPT event check pending hai.

## Sachai — live binding

- **Binding deploy baqi hai:** ye deploy Workers Scripts API helper se hua hai jo sirf plain-text bindings bhejta hai, is liye live worker mein asal binding NAHI hai. Code aur `wrangler.jsonc` mein binding/migration/queue/DLQ sab declare hai; `wrangler deploy` chalane se asal binding attach hogi. Tab tak runtime fallback chalta hai aur har result + `/health` mode sachai se batata hai.

- Fallback mein subscriptions/event log isolate memory mein hain aur delivery inline hoti hai; isolate badalne par purane events/subscriptions kho sakte hain. Asal DO + Queue attach hone par ye durable honge.

## Tests

`npm test` — 6/6 pass: event payload minimal, threshold aik dafa, tenant isolation (events + subscriptions), extension methods + dedupe, support status sachai, health modes.

## Pending — sachai (not done yet)

- **Screenshots pending:** `claude.png` / `chatgpt.png` abhi nahi liye gaye — Partner ke Claude/ChatGPT account se live check ke baad hi lagenge. Koi fake screenshot nahi.
- **Git push / tag pending:** code local hai; push aur `step-NN-done` tag Partner ke kehne par hoga.
- **Auth:** API-key per company (`STOCKROOM_API_KEYS` secret) production shape hai; bina keys ke demo headers (`x-org-id`/`x-user-id`/`x-role`) chalte hain jo sirf local/test ke liye hain. Live worker par abhi keys set nahi, is liye demo mode hai — asal users se pehle keys set karna lazmi hai.
- **Storage:** business records isolate memory mein hain (seeded demo data). Production shape Neon tables hain (`org_id` har row par), capstone step-21 pattern par. Isolate badalne par in-memory state kho sakta hai.

- **Project defence (milestone 15) pending:** Partner ki awaz/video abhi record nahi hui — link yahan tab lagega.

## Reflection

- Seekha: event design mein payload chhota aur ID-based rakhna, aur dedupe ko pehle din se sochna.
- Mushkil: extension support partial hone par bhi feature ko fallback se har client tak pohanchana.
- Agla: asal DO + Queue attach karke push delivery aur subscription persistence live verify karna.
