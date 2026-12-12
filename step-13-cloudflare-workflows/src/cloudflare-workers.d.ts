// Minimal local types for the Workers runtime module (the real types ship
// with @cloudflare/workers-types; this keeps the step dependency-light).
declare module "cloudflare:workers" {
  export class WorkflowEntrypoint<Env = unknown, Params = unknown> {
    constructor(ctx: unknown, env: Env);
    ctx: unknown;
    env: Env;
    run(event: { payload: Params }, step: unknown): Promise<unknown>;
  }
  export class DurableObject<Env = unknown> {
    constructor(ctx: unknown, env: Env);
    ctx: unknown;
    env: Env;
  }
}
