https://learn-mcp-step-13.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 13: Cloudflare Workflows

**Live MCP URL:** `https://learn-mcp-step-13.codewithhamza119.workers.dev/mcp` (deployed 12 Dec 2026; 13 Dec 2026 ko Workflow binding live ho gayi — live run asal Workflow se complete verified)

## Kya banaya

- `SalesReportWorkflow` asal class (`WorkflowEntrypoint` extend karti hai): saal ka sales data 3 pages mein `step.do` se, `summarize` step, `step.sleep`, phir `step.waitForEvent("report-approval")`, aakhir mein publish step.
- Tools: `start_sales_report` (run ID), `get_report_status` (current step + report), `approve_report` (approval event, manager/admin).
- Har run tenant envelope `{orgId, userId}` rakhta hai; status/approval doosri company ke run ko refuse karte hain.
- **Authority publish time par:** approver approval aur publish ke darmiyan demote ho jaye to report publish NAHI hoti — test isay prove karta hai.
- `wrangler.jsonc` mein Workflow binding `REPORT_WORKFLOW` declare hai.

## Sachai — live binding

- **Binding live hai (13 Dec 2026):** `REPORT_WORKFLOW` asal Cloudflare Workflow bound hai, `/health` `workflow: "bound"` batata hai, aur live run asal Workflow se complete verified hua — steps ab durable hain, crash/redeploy par resume hote hain.

- Code mein fallback runner ab bhi hai (local/test ke liye, wohi `runReportLogic` shared function — `WorkflowEntrypoint` ko Workers mein manually construct nahi kiya ja sakta, ye live test mein seekha), lekin live deploy asal Workflow use karta hai jahan instance ID platform deta hai. Mode har result + `/health` mein sachai se bataya jata hai.

## Tests

`npm test` — 5/5 pass: full lifecycle, tenant isolation, staff approve refused, demoted approver publish refused, health sachai.

## Pending — sachai (not done yet)

- **Screenshots pending:** `claude.png` / `chatgpt.png` abhi nahi liye gaye — Partner ke Claude/ChatGPT account se live check ke baad hi lagenge. Koi fake screenshot nahi.
- **Git push / tag pending:** code local hai; push aur `step-NN-done` tag Partner ke kehne par hoga.
- **Auth:** API-key per company (`STOCKROOM_API_KEYS` secret) production shape hai; bina keys ke demo headers (`x-org-id`/`x-user-id`/`x-role`) chalte hain jo sirf local/test ke liye hain. Live worker par abhi keys set nahi, is liye demo mode hai — asal users se pehle keys set karna lazmi hai.
- **Storage:** business records isolate memory mein hain (seeded demo data). Production shape Neon tables hain (`org_id` har row par), capstone step-21 pattern par. Isolate badalne par in-memory state kho sakta hai.

## Reflection

- Seekha: Workflow aik job hai jis ke steps, waits aur status hain; queue bohat se independent kaamon ke liye hai — ye farq ab saaf hai.
- Mushkil: approval ke waqt ki authority par bharosa nahi karna, publish ke waqt dobara check karna.
- Agla: asal Workflow live hai (13 Dec) aur live run complete verified hai; ab approval wait ke darmiyan redeploy karke durable resume live test karna.
