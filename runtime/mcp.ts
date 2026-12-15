import { createInterface } from "node:readline";
import { AgentGuard } from "../sdk/client";
import { effect, grant, field } from "./protocol";
import { z } from "zod";
const client = new AgentGuard(
  process.env.GATEWAY_URL!,
  process.env.GATEWAY_TOKEN!,
);
const str = { type: "string" },
  op = {
    type: "string",
    enum: ["ticket.read", "draft.create", "message.send"],
  };
const tools = [
  {
    name: "guard_grant",
    description: "Request a scoped task for an assigned ticket",
    inputSchema: {
      type: "object",
      properties: {
        resource: str,
        ops: { type: "array", items: op },
        limit: { type: "integer", minimum: 1 },
      },
      required: ["resource", "ops", "limit"],
      additionalProperties: false,
    },
  },
  {
    name: "guard_execute",
    description:
      "Execute a frozen task. Only 已接受 means accepted. Use the same requestKey after human approval.",
    inputSchema: {
      type: "object",
      properties: {
        task: str,
        requestKey: str,
        resource: str,
        version: str,
        op,
        text: str,
      },
      required: ["task", "requestKey", "resource", "version", "op"],
      additionalProperties: false,
    },
  },
  {
    name: "guard_reconcile",
    description: "Check an uncertain receipt without repeating the effect",
    inputSchema: {
      type: "object",
      properties: { requestKey: str },
      required: ["requestKey"],
      additionalProperties: false,
    },
  },
];
async function call(name: string, args: unknown) {
  if (name === "guard_grant") {
    const g = grant.parse(args);
    return client.grant(g.resource, g.ops, g.limit);
  }
  if (name === "guard_execute") return client.execute(effect.parse(args));
  const r = z.object({ requestKey: field }).strict().parse(args);
  return client.reconcile(r.requestKey);
}
async function main() {
  let state = 0;
  for await (const line of createInterface({ input: process.stdin })) {
    let msg: any;
    const emit = (data: object) =>
      process.stdout.write(
        JSON.stringify({ jsonrpc: "2.0", id: msg?.id ?? null, ...data }) + "\n",
      );
    const error = (code: number, message: string) =>
      emit({ error: { code, message } });
    try {
      msg = JSON.parse(line);
    } catch {
      error(-32700, "Parse error");
      continue;
    }
    if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      error(-32600, "Invalid request");
      continue;
    }
    const { method, params } = msg;
    if (msg.id === undefined) {
      if (method === "notifications/initialized" && state === 1) state = 2;
      continue;
    }
    if (method === "initialize" && !state) {
      state = 1;
      emit({
        result: {
          protocolVersion: "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "sagentic", version: "1.1.0" },
        },
      });
    } else if (method === "ping") emit({ result: {} });
    else if (state !== 2) error(-32600, "Initialize first");
    else if (method === "tools/list") emit({ result: { tools } });
    else if (method === "tools/call") {
      if (!tools.some((t) => t.name === params?.name)) {
        error(-32602, "Unknown tool");
        continue;
      }
      try {
        const data = await call(params.name, params.arguments);
        emit({
          result: { content: [{ type: "text", text: JSON.stringify(data) }] },
        });
      } catch {
        emit({
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: "Rejected or unavailable. Reconcile uncertain effects before retry.",
              },
            ],
          },
        });
      }
    } else error(-32601, "Method not found");
  }
}
void main();
