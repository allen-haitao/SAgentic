import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { type Server } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, writeFile, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import express from "express";
import { actor, sampleProof } from "../server/store";
import { blank, run, Problem } from "../server/engine";
import { baseConfig, type Role } from "../server/model";
import { machines, verify } from "../server/auth";
import { gateway } from "../runtime/gateway";
import { businessAPI, connector, sandbox } from "../runtime/connector";
import { service } from "../runtime/protocol";
import { AgentGuard } from "../sdk/client";

function deployment() {
  const state = blank(),
    config = baseConfig();
  config.restricted = false;
  config.operations.push("message.send");
  run(state, actor("engineer"), "deployments", {
    config,
    name: "test",
    template: "test",
    owner: "release",
    tech: "eng",
    response: "soc",
  });
  const d = state.deployments[0],
    m = d.manifests[0];
  function cmd(role: Role, op: string, b: object) {
    return run(state, { ...actor(role), bound: d.id, work: m.workload }, op, {
      deployment: d.id,
      ...b,
    });
  }
  cmd("collector", "evidence-batches", sampleProof(d));
  const r = cmd("reviewer", "reviews", { digest: m.digest, note: "test" });
  const dec = cmd("owner", "decisions", {
    review: r.id,
    choice: r.verdict,
    note: "test",
  });
  const packet = {
    digest: m.digest,
    target: m.target,
    env: m.env,
    decision: dec.id,
  };
  const gate = cmd("pipeline", "release-checks", packet);
  cmd("observer", "deployment-receipts", {
    ...packet,
    permit: gate.permit.id,
    verified: true,
    ref: "test",
  });
  return { state, d, m, cmd };
}
async function child(
  command: string,
  args: string[],
  input: string,
  base: string,
  token: string,
) {
  const p = spawn(command, args, {
    env: {
      NODE_ENV: "test",
      PATH: process.env.PATH,
      GATEWAY_URL: base,
      GATEWAY_TOKEN: token,
      PYTHONDONTWRITEBYTECODE: "1",
    },
  });
  let output = "",
    error = "";
  p.stdout.on("data", (c) => (output += c));
  p.stderr.on("data", (c) => (error += c));
  p.stdin.end(input);
  const [code] = await once(p, "close");
  assert.equal(code, 0, error);
  return output;
}
test("网关、业务授权、双签、冻结审批、撤销、幂等与独立回执核对", async (t) => {
  const servers: Server[] = [];
  const serve = async (app: express.Express) => {
    const s = app.listen(0, "127.0.0.1");
    servers.push(s);
    await once(s, "listening");
    return "http://127.0.0.1:" + (s.address() as { port: number }).port;
  };
  const { d, m, cmd, state } = deployment();
  const runtimeKey = randomUUID(),
    observerKey = randomUUID(),
    token = randomUUID(),
    businessToken = randomUUID();
  machines.push(
    { ...actor("runtime"), bound: d.id, work: m.workload, secret: runtimeKey },
    { ...actor("observer"), bound: d.id, secret: observerKey },
  );
  t.after(() => {
    machines.splice(-2);
    for (const s of servers) {
      s.close();
      s.closeAllConnections();
    }
  });
  const control = express();
  control.use(express.json());
  control.post("/api/v1/:op", (req, res) => {
    try {
      res.json({ result: run(state, verify(req), req.params.op, req.body) });
    } catch (e) {
      res
        .status(e instanceof Problem ? e.status : 400)
        .json({ message: "rejected" });
    }
  });
  const c = {
    guard: await serve(control),
    tenant: m.tenant,
    subject: "alex",
    manifest: m.digest,
    deployment: d.id,
    runtime: "runtime",
    bridge: randomUUID(),
  };
  const observer = { ...c, observer: "observer", key: observerKey };
  const records = new Map<string, any>();
  let writes = 0,
    owner = "alex",
    corrupt = false;
  const provider = await serve(
    service(businessToken, {
      "/access": async () => ({
        tenant: c.tenant,
        subject: owner,
        resource: "ticket-1",
        version: "7",
        ops: m.operations,
        limit: 5,
      }),
      "/execute": async (body: any) => {
        writes++;
        const { digest, effect } = body;
        const record = {
          requestKey: effect.requestKey,
          digest,
          status: "已接受",
          ref: "provider://" + writes,
        };
        records.set(record.requestKey, record);
        if (effect.text === "lost") throw Error("lost acknowledgement");
        return record;
      },
      "/receipt": async (body: any) => ({
        ...records.get(body.requestKey),
        ...(corrupt ? { digest: "0".repeat(64) } : {}),
      }),
    }),
  );
  const url = await serve(
    connector(observer, businessAPI(observer, provider, businessToken)),
  );
  const base = await serve(
    gateway({ ...c, connector: url, key: runtimeKey, token }),
  );
  const api = new AgentGuard(base, token);
  await assert.rejects(
    new AgentGuard(base, randomUUID()).grant("ticket-1", ["ticket.read"]),
  );
  await assert.rejects(api.grant("ticket-2", ["ticket.read"]));
  await assert.rejects(api.grant("ticket-1", ["ticket.read"], 6));
  const task = await api.grant("ticket-1", ["draft.create", "message.send"], 5);
  const draft = {
    task: task.id,
    resource: "ticket-1",
    version: "7",
    requestKey: "draft1",
    text: "hello",
    op: "draft.create" as const,
  };
  await assert.rejects(
    api.execute({ ...draft, requestKey: "changed", version: "6" }),
  );
  owner = "other";
  await assert.rejects(api.execute(draft));
  assert.equal(writes, 0);
  owner = "alex";
  const [first, second] = await Promise.allSettled([
    api.execute(draft),
    api.execute(draft),
  ]);
  assert.ok(
    [first, second].some(
      (a) => a.status === "fulfilled" && a.value.status === "已接受",
    ),
  );
  assert.equal((await api.execute(draft)).status, "已接受");
  await assert.rejects(api.execute({ ...draft, text: "changed" }));
  assert.equal(writes, 1);
  const send = { ...draft, op: "message.send" as const, requestKey: "send1" };
  const pending = await api.execute(send);
  assert.equal(pending.status, "待审批");
  assert.equal(writes, 1);
  cmd("reviewer", "approve", {
    action: pending.action,
    digest: pending.digest,
  });
  await assert.rejects(api.execute({ ...send, text: "changed" }));
  assert.equal((await api.execute(send)).status, "已接受");
  const lost = { ...draft, text: "lost", requestKey: "lost" };
  assert.equal((await api.execute(lost)).status, "结果未知");
  assert.equal((await api.execute(lost)).status, "结果未知");
  corrupt = true;
  await assert.rejects(api.reconcile(lost.requestKey));
  corrupt = false;
  assert.equal((await api.reconcile(lost.requestKey)).status, "已接受");
  assert.equal((await api.reconcile(lost.requestKey)).status, "已接受");
  assert.equal(writes, 3);
  cmd("responder", "revoke", { task: task.id });
  await assert.rejects(api.execute({ ...draft, requestKey: "stop" }));
  assert.equal(writes, 3);

  await t.test("MCP stdio 仅暴露授权工具并调用网关", async () => {
    const lines =
      [
        {
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        },
        { method: "notifications/initialized" },
        { id: 2, method: "tools/list" },
        {
          id: 3,
          method: "tools/call",
          params: {
            name: "guard_grant",
            arguments: { resource: "ticket-1", ops: ["ticket.read"], limit: 1 },
          },
        },
        { id: 4, method: "tools/call", params: { name: "unknown" } },
      ]
        .map((m) => JSON.stringify({ jsonrpc: "2.0", ...m }))
        .join("\n") + "\n";
    const out = await child(
      process.execPath,
      ["--import", "tsx", "runtime/mcp.ts"],
      lines,
      base,
      token,
    );
    const messages = out
      .trim()
      .split("\n")
      .map((v) => JSON.parse(v));
    assert.equal(messages[1].result.tools.length, 3);
    assert.equal(
      JSON.parse(messages[2].result.content[0].text).resource,
      "ticket-1",
    );
    assert.equal(messages[3].error.code, -32602);
  });
  await t.test(
    "Python SDK 发起真实 HTTP 请求",
    { skip: !!spawnSync("python3", ["--version"]).error },
    async () => {
      const script = `import os
from sdk.agent_guard import AgentGuard
api=AgentGuard(os.environ['GATEWAY_URL'],os.environ['GATEWAY_TOKEN'])
task=api.grant('ticket-1',['ticket.read'])
result=api.execute(task=task['id'],resource='ticket-1',version='7',op='ticket.read',request_key='python1')
assert result['status']=='已接受'
assert api.reconcile('python1')['status']=='已接受'
`;
      await child("python3", ["-c", script], "", base, token);
    },
  );
});
test("沙箱草稿落盘后不可重复写入，禁止真实发送", async () => {
  const dir = await mkdtemp(join(tmpdir(), "draft-"));
  try {
    const file = join(dir, "ticket.json");
    await writeFile(
      file,
      JSON.stringify({
        tenant: "a",
        subject: "alex",
        resource: "T1",
        version: "1",
        title: "Issue",
        ops: ["ticket.read", "draft.create", "message.send"],
        limit: 3,
      }),
    );
    const b = sandbox(file, join(dir, "effects"));
    const e = {
      requestKey: "r1",
      resource: "T1",
      task: "task",
      version: "1",
      op: "draft.create" as const,
      text: "draft",
    };
    await b.execute(e, "a".repeat(64), Date.now() + 15000);
    await assert.rejects(b.execute(e, "a".repeat(64), Date.now() + 15000));
    await assert.rejects(
      b.execute(
        { ...e, requestKey: "r2", op: "message.send" },
        "a".repeat(64),
        Date.now() + 15000,
      ),
    );
    assert.equal((await b.receipt(e.requestKey)).status, "已接受");
    assert.equal((await readdir(join(dir, "effects"))).length, 1);
  } finally {
    await rm(dir, { recursive: true });
  }
});
