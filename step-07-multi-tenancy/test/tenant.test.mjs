import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveTenant, routeTenant, companiesForUser } from "../src/tenant.ts";
import { DEMO_USERS } from "../src/identity.ts";

test("tenant context carries org/user/role/tier; route reports backend honestly", () => {
  const ctx = resolveTenant({ ...DEMO_USERS.user_ayesha, via: "demo" });
  assert.deepEqual([ctx.orgId, ctx.userId, ctx.role, ctx.tier], ["org_acme", "user_ayesha", "admin", "shared"]);
  assert.match(routeTenant(ctx, {}).backend, /in-memory demo/);
  const g = resolveTenant({ ...DEMO_USERS.user_clara, via: "demo" });
  assert.match(routeTenant(g, {}).backend, /dedicated Neon not provisioned/);
  assert.equal(companiesForUser("user_clara")[0].tier, "enterprise");
});
