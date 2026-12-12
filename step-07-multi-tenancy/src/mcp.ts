// Minimal stateless MCP-over-HTTP core (JSON-RPC 2.0), shared pattern copied
// into each step so every step folder is self-contained (no cross-folder
// imports). Implements initialize / ping / tools/list / tools/call /
// resources/list / resources/read / prompts/list. The capstone (step 21)
// uses the official SDK; these step servers keep zero runtime dependencies
// so they bundle and test anywhere with plain Node + esbuild.

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnly?: boolean;
  handler: (args: Record<string, unknown>) => Promise<unknown> | unknown;
}

export interface ResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read: () => Promise<string> | string;
}

export class ToolError extends Error {}

export function textResult(value: unknown): Record<string, unknown> {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return {
    content: [{ type: "text", text }],
    ...(typeof value === "object" && value !== null ? { structuredContent: value } : {}),
  };
}

interface RpcRequest { jsonrpc?: string; id?: number | string | null; method?: string; params?: Record<string, unknown> }

export async function handleMcp(
  request: Request,
  serverInfo: { name: string; version: string },
  tools: ToolDef[],
  resources: ResourceDef[] = [],
): Promise<Response> {
  if (request.method === "GET") {
    // Streamable-HTTP servers may refuse the optional SSE stream; clients
    // then use plain POST request/response, which is what we implement.
    return new Response("Method Not Allowed: use POST for MCP JSON-RPC.", { status: 405, headers: { Allow: "POST" } });
  }
  let body: RpcRequest;
  try {
    body = (await request.json()) as RpcRequest;
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const id = body.id ?? null;
  const method = body.method ?? "";
  const params = body.params ?? {};
  const reply = (result: unknown) => Response.json({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => Response.json({ jsonrpc: "2.0", id, error: { code, message } });

  if (method.startsWith("notifications/")) return new Response(null, { status: 202 });
  switch (method) {
    case "initialize":
      return reply({
        protocolVersion: typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-03-26",
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo,
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({
        tools: tools.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.inputSchema,
          annotations: { readOnlyHint: t.readOnly === true, openWorldHint: false },
        })),
      });
    case "tools/call": {
      const tool = tools.find((t) => t.name === params.name);
      if (!tool) return fail(-32602, `Unknown tool: ${String(params.name)}`);
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      try {
        return reply(textResult(await tool.handler(args)));
      } catch (e) {
        const message = e instanceof ToolError ? e.message : "Something went wrong. Please try again.";
        return reply({ content: [{ type: "text", text: message }], isError: true });
      }
    }
    case "resources/list":
      return reply({ resources: resources.map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType })) });
    case "resources/read": {
      const res = resources.find((r) => r.uri === params.uri);
      if (!res) return fail(-32602, `Unknown resource: ${String(params.uri)}`);
      try {
        return reply({ contents: [{ uri: res.uri, mimeType: res.mimeType, text: await res.read() }] });
      } catch (e) {
        return fail(-32002, e instanceof ToolError ? e.message : "Resource unavailable");
      }
    }
    case "prompts/list":
      return reply({ prompts: [] });
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}

export function health(service: string, extra: Record<string, unknown> = {}): Response {
  return Response.json({ ok: true, service, version: "1.0.0", ...extra });
}

export function unauthorized(resourceUrl: string): Response {
  return Response.json(
    { error: "Unauthorized. Sign in, then send Authorization: Bearer <token>." },
    {
      status: 401,
      headers: {
        "WWW-Authenticate": `Bearer resource_metadata="${resourceUrl}/.well-known/oauth-protected-resource"`,
      },
    },
  );
}

/** RFC 9728 protected-resource metadata: tells MCP clients where to sign in. */
export function protectedResourceMetadata(resourceUrl: string, authServerUrl: string): Response {
  return Response.json({
    resource: `${resourceUrl}/mcp`,
    authorization_servers: [authServerUrl],
    bearer_methods_supported: ["header"],
    scopes_supported: ["notes:read", "notes:write", "admin"],
  });
}
