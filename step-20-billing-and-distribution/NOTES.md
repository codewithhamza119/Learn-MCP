https://learn-mcp-step-20.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 20: Billing and Distribution

**Live MCP URL:** `https://learn-mcp-step-20.codewithhamza119.workers.dev/mcp` (deployed 12 Dec 2026; live `get_my_plan` + checkout fallback verified)

## Kya banaya

- Teen plans: Free (100 tool calls/month), Pro ($19, 5,000), Business ($49, unlimited).
- Per-company usage counting har tool call par (plan/upgrade tools exempt taake capped company upgrade kar sake); limit par saaf error + upgrade rasta. Aik company ki usage doosri par kabhi nahi parti (test: 100 calls ke baad block, doosri company theek).
- `UsageCounter` Durable Object class (naam `org:<orgId>`) strongly consistent counting ke liye; `wrangler.jsonc` mein binding + migration declare.
- `get_my_plan`: plan, is mahine ki usage, remaining, upgrade hidayat. `list_plans`.
- `create_checkout_session` admin/manager only: Stripe Checkout link chat ke bahar khulta hai.
- Webhook `/webhooks/stripe`: signature verify (HMAC) jab secret set ho; duplicate events ignore, out-of-order ignore, session sirf apni company ka plan badalta hai, cancellation par plan Free + queued work cancelled flag.
- `request_costly_action`: paisay wala action pehle confirmation maangta hai (elicitation pattern); payment hamesha Stripe URL par, form mein kabhi nahi.
- `DISTRIBUTION.md`: directory checklist + Claude/ChatGPT submission materials.

## Stripe — sachai

**Asal Stripe key NAHI hai.** Live deployment mein `STRIPE_SECRET_KEY` set nahi, is liye `create_checkout_session` sachai se `configured: false, checkoutUrl: null` + setup steps deta hai — koi fake payment link nahi, koi fake "paid" state nahi, plan unchanged rehta hai. Webhook secret na ho to webhook 501 se unverified events refuse karta hai. Test-mode keys (`sk_test_…`, price IDs, webhook secret) Worker secrets mein set karne par wohi code asal Stripe API call karega; live test-mode checkout abhi pending hai.

## Sachai — live binding

- **Binding deploy baqi hai:** ye deploy Workers Scripts API helper se hua hai jo sirf plain-text bindings bhejta hai, is liye live worker mein asal binding NAHI hai. Code aur `wrangler.jsonc` mein binding/migration/queue/DLQ sab declare hai; `wrangler deploy` chalane se asal binding attach hogi. Tab tak runtime fallback chalta hai aur har result + `/health` mode sachai se batata hai.

- Fallback usage counter isolate memory mein hai; isolate badalne par count reset ho sakta hai. Asal DO attach hone par counting durable aur strongly consistent hogi — concurrent calls limit se aage nahi ja sakengi.

## Tests

`npm test` — 7/7 pass: plans/usage, checkout honest fallback + staff refused, limit enforcement per company, webhook duplicate/out-of-order/tenant/cancel, webhook 501/400 signature paths, costly-action confirmation, health sachai.

## Pending — sachai (not done yet)

- **Screenshots pending:** `claude.png` / `chatgpt.png` abhi nahi liye gaye — Partner ke Claude/ChatGPT account se live check ke baad hi lagenge. Koi fake screenshot nahi.
- **Git push / tag pending:** code local hai; push aur `step-NN-done` tag Partner ke kehne par hoga.
- **Auth:** API-key per company (`STOCKROOM_API_KEYS` secret) production shape hai; bina keys ke demo headers (`x-org-id`/`x-user-id`/`x-role`) chalte hain jo sirf local/test ke liye hain. Live worker par abhi keys set nahi, is liye demo mode hai — asal users se pehle keys set karna lazmi hai.
- **Storage:** business records isolate memory mein hain (seeded demo data). Production shape Neon tables hain (`org_id` har row par), capstone step-21 pattern par. Isolate badalne par in-memory state kho sakta hai.

## Reflection

- Seekha: plan check server karta hai, model ya widget nahi; aur webhook ko duplicate/out-of-order ke liye pehle din se tayyar rakhna parta hai.
- Mushkil: Stripe key ke baghair bhi pura flow sachai se banana — fake link dena sab se aasan ghalti hoti.
- Agla: test-mode Stripe keys set karke asal checkout + webhook live verify karna, phir directory submission.
