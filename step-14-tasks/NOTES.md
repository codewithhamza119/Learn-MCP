https://learn-mcp-step-14.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 14: Tasks

**Live MCP URL:** `https://learn-mcp-step-14.codewithhamza119.workers.dev/mcp` (deployed 12 Dec 2026; live create → input_required → tasks/get → approve → completed verified, mode `fallback-runner`)

## Kya banaya

- Step-13 sales-report Workflow MCP task ke tor par: `create_report_task` handle deta hai, `tasks/get` progress + result, `tasks/cancel` run terminate karta hai, `tasks/list` sirf apni company ke tasks.
- Lifecycle mapping: running → `working`, approval wait → `input_required`, complete → `completed`, error → `failed`, terminated → `cancelled`. Progress % har step par.
- Plain tools bhi: `get_task_status`, `cancel_task`, `approve_task`, aur step-13 fallback pair `start_sales_report` / `get_report_status` un clients ke liye jin mein Tasks support nahi.
- `TaskStatus` widget resource (`ui://task-status`): progress bar, phir finished report.
- Ownership har jagah: doosri company ka task ID `tasks/get`/cancel dono refuse karte hain. User `input_required` ke darmiyan remove ho to task cancel ho jata hai, continue nahi karta (test hai).
- `wrangler.jsonc` mein Workflow binding declare hai.

## Sachai — live binding + client support

- **Binding deploy baqi hai:** ye deploy Workers Scripts API helper se hua hai jo sirf plain-text bindings bhejta hai, is liye live worker mein asal binding NAHI hai. Code aur `wrangler.jsonc` mein binding/migration/queue/DLQ sab declare hai; `wrangler deploy` chalane se asal binding attach hogi. Tab tak runtime fallback chalta hai aur har result + `/health` mode sachai se batata hai.

- Fallback runner wohi step logic chalata hai; handle self-describing hai taake `tasks/get` isolate badalne par bhi jawab de. Asal Workflow mein task ID = Workflow instance ID hoga.
- Tasks extension ka client support abhi roll out ho raha hai — live Claude/ChatGPT check pending hai; fallback tools har client mein kaam karte hain.

## Tests

`npm test` — 6/6 pass: lifecycle, tenant isolation (get/cancel/list), cancel, removal par cancellation, fallback tools + widget, health sachai.

## Pending — sachai (not done yet)

- **Screenshots pending:** `claude.png` / `chatgpt.png` abhi nahi liye gaye — Partner ke Claude/ChatGPT account se live check ke baad hi lagenge. Koi fake screenshot nahi.
- **Git push / tag pending:** code local hai; push aur `step-NN-done` tag Partner ke kehne par hoga.
- **Auth:** API-key per company (`STOCKROOM_API_KEYS` secret) production shape hai; bina keys ke demo headers (`x-org-id`/`x-user-id`/`x-role`) chalte hain jo sirf local/test ke liye hain. Live worker par abhi keys set nahi, is liye demo mode hai — asal users se pehle keys set karna lazmi hai.
- **Storage:** business records isolate memory mein hain (seeded demo data). Production shape Neon tables hain (`org_id` har row par), capstone step-21 pattern par. Isolate badalne par in-memory state kho sakta hai.

## Reflection

- Seekha: task handle woh ID hai jo request se zyada jeeta hai; usay Workflow instance se jodna stateless Worker ko bhi jawab dene ke qabil banata hai.
- Mushkil: har tasks/get par ownership check aur input_required mein authority ka dobara jaiza.
- Agla: asal client mein Tasks support live check karna aur widget ko host ke data se jodna.
