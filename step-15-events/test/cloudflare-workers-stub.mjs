// Local stand-in for the Workers runtime module, used only by tests.
// In production (wrangler deploy / Workers runtime) the real
// "cloudflare:workers" WorkflowEntrypoint is used.
export class WorkflowEntrypoint {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}
export class DurableObject {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}
