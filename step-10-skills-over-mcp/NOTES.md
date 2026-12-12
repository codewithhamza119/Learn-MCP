https://learn-mcp-step-10.codewithhamza119.workers.dev/mcp

# NOTES.md — Step 10: Skills over MCP

**Live MCP URL:** `https://learn-mcp-step-10.codewithhamza119.workers.dev/mcp` (deployed 12 Dec 2026, Workers Scripts API; `/health` + `skills/list` live verified)

## Kya banaya

- Shared `monthly-sales-review` skill: har company ke liye aik hi playbook, is mein kisi company ka data nahi, sirf company-scoped tools ke naam hain.
- Per-company `company-playbook` skill: company ki settings (monthly target, product terms, sign-off steps) se banti hai, sirf usi company ko list/serve hoti hai.
- `skills/list` + `skills/get` extension methods, aur wohi skills `skill://` resources ke tor par un clients ke liye jin mein extension nahi.
- Har per-company jawab `cacheScope: "private"` — shared cache aik company ki skill doosri ko nahi de sakta.
- `update_company_playbook` admin/manager only; content hash (version) badal jata hai taake client dobara approval maange.
- `sales_summary` company-scoped tool jisay skill istemal karti hai.

## Tests

`npm test` — 6/6 pass: skills list + private cache, tenant isolation (playbook alag, shared skill saaf), resources/read isolation, staff update refused, version change, company-scoped summary. Typecheck saaf.

## Client support status

Skills over MCP (`io.modelcontextprotocol/skills`) Beta extension hai. README ke mutabiq Claude/Claude Code mein public beta (Pro/Max/Ultra default on, Team admin-enabled), ChatGPT partial. Live client check abhi pending hai; extension na ho to bhi resources + `list_skills` tool se sab kaam karta hai.

## Pending — sachai (not done yet)

- **Screenshots pending:** `claude.png` / `chatgpt.png` abhi nahi liye gaye — Partner ke Claude/ChatGPT account se live check ke baad hi lagenge. Koi fake screenshot nahi.
- **Git push / tag pending:** code local hai; push aur `step-NN-done` tag Partner ke kehne par hoga.
- **Auth:** API-key per company (`STOCKROOM_API_KEYS` secret) production shape hai; bina keys ke demo headers (`x-org-id`/`x-user-id`/`x-role`) chalte hain jo sirf local/test ke liye hain. Live worker par abhi keys set nahi, is liye demo mode hai — asal users se pehle keys set karna lazmi hai.
- **Storage:** business records isolate memory mein hain (seeded demo data). Production shape Neon tables hain (`org_id` har row par), capstone step-21 pattern par. Isolate badalne par in-memory state kho sakta hai.

- **Project defence (milestone 10) pending:** Partner ki awaz/video abhi record nahi hui — link yahan tab lagega.

## Reflection

- Seekha: tools batate hain kya ho sakta hai, skills batati hain kaam theek se kaise ho — aur per-company skill woh cheez hai jo installed plugin nahi kar sakta.
- Mushkil: private caching aur tenant isolation ko har surface (list, get, resources) par barqarar rakhna; tests se har surface check kiya.
- Agla: client support matrix dekh kar asal Claude mein skill approval flow live test karna.
