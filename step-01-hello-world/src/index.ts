// Step 01 — Hello World: a minimal remote MCP server on Cloudflare Workers.
//
// Stockroom's first ask: proof that a customer can reach this server from
// Claude and ChatGPT. Two tools — `greet` and `get_time` — so the model has
// to choose between them from their names and descriptions.
//
// Stateless by design (MCP spec 2026-07-28): the handler is created ONCE at
// module level, and its factory builds a FRESH McpServer for every request.
// Nothing about a request is kept in module scope, so any copy of the Worker
// can answer any request and concurrent users can never see each other's
// data (proven by the 20-concurrent-calls test in test/server.test.ts).

import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";

const SERVER_NAME = "learn-mcp-step-01";
const SERVER_VERSION = "1.0.0";

export function buildServer(): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  );

  server.registerTool(
    "greet",
    {
      title: "Greet",
      description:
        "Greet a person by name with a friendly hello from Stockroom. Use this when the user asks to be greeted, says hello, or wants a welcome message for someone. Do NOT use it for questions about the time — that is get_time.",
      inputSchema: {
        name: z
          .string()
          .trim()
          .min(1, "name must not be empty")
          .max(100)
          .describe("The name of the person to greet, e.g. 'Hamza'"),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom — this greeting came from a remote MCP server running on Cloudflare Workers (step 01). Ask me what time it is anywhere in the world and I will use the get_time tool.`;
      return {
        content: [{ type: "text" as const, text: greeting }],
        structuredContent: { greeting, name },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get Time",
      description:
        "Get the current date and time, optionally in a specific IANA timezone such as 'Asia/Karachi', 'Europe/London' or 'America/New_York'. Use this whenever the user asks what time or date it is, here or anywhere else. Defaults to UTC when no timezone is given.",
      inputSchema: {
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("IANA timezone name, e.g. 'Asia/Karachi'. Omit for UTC."),
      },
      annotations: { readOnlyHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ timezone }) => {
      const tz = timezone ?? "UTC";
      const now = new Date();
      let formatted: string;
      try {
        formatted = new Intl.DateTimeFormat("en-GB", {
          timeZone: tz,
          weekday: "long",
          year: "numeric",
          month: "long",
          day: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
          timeZoneName: "shortOffset",
        }).format(now);
      } catch {
        // Recoverable error: tell the model how to fix its input instead of
        // failing the whole call, so it can retry with a valid timezone.
        return {
          content: [
            {
              type: "text" as const,
              text: `'${tz}' is not a valid IANA timezone. Try a name like 'Asia/Karachi', 'Europe/London' or 'America/New_York', or omit the timezone for UTC.`,
            },
          ],
          isError: true as const,
        };
      }
      return {
        content: [{ type: "text" as const, text: `It is currently ${formatted} (${tz}).` }],
        structuredContent: {
          timezone: tz,
          formatted,
          isoUtc: now.toISOString(),
          unixSeconds: Math.floor(now.getTime() / 1000),
        },
      };
    },
  );

  return server;
}

// Created once at module level; the factory runs per request.
const handler = createMcpHandler(() => buildServer());

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: SERVER_NAME, version: SERVER_VERSION });
    }
    if (url.pathname === "/") {
      return Response.json({
        service: SERVER_NAME,
        version: SERVER_VERSION,
        mcp: "/mcp",
        tools: ["greet", "get_time"],
        note: "Add the /mcp URL as a custom connector in Claude or a custom MCP server in ChatGPT.",
      });
    }
    if (url.pathname !== "/mcp") {
      return Response.json({ error: "Not found. The MCP endpoint is /mcp." }, { status: 404 });
    }
    return handler.fetch(request);
  },
};
