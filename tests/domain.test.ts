import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";
import { createServer } from "node:http";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blank, hash, run, canonical, config } from "../server/engine";
import { baseConfig, gaps, status, decision, type Role } from "../server/model";
import { actor, seed, sampleProof, Store } from "../server/store";
import { assist } from "../server/assist";
import { collect } from "../scripts/discover";
import { envelope, sign } from "../scripts/client";
import { machines, verify } from "../server/auth";
function scenario(high = false) {
  const s = blank(),
    c = baseConfig();
  if (high) {
    c.restricted = false;
    c.operations.push("message.send");
  }
  run(s, actor("engineer"), "deployments", {
    config: c,
    name: "review",
    template: "客服草稿",
    owner: "release",
    tech: "eng",
    response: "soc",
  });
  const d = s.deployments[0],
    m = d.manifests[0];
  const cmd = (role: Role, op: string, body: any = {}, id: string = role) =>
    run(s, { ...actor(role, id), bound: d.id, work: c.workload }, op, {
      deployment: d.id,
      ...body,
    });
  const submit = () =>
    cmd("reviewer", "reviews", { digest: m.digest, note: "review" });
  const approve = (r: any, choice = r.verdict) =>
    cmd("owner", "decisions", { review: r.id, note: "accepted", choice });
  const deploy = () => {
    cmd("collector", "evidence-batches", sampleProof(d));
    const dec = approve(submit()),
      p = { target: m.target, env: m.env, digest: m.digest, decision: dec.id };
    const check = cmd("pipeline", "release-checks", p);
    const receipt = {
      ...p,
      permit: check.permit.id,
      verified: true,
      ref: "provider://config",
    };
    cmd("observer", "deployment-receipts", receipt);
    return { receipt, p };
  };
  const grant = (extra: any = {}) =>
    cmd("runtime", "grants", {
      tenant: m.tenant,
      manifest: m.digest,
      subject: "maya",
      resource: "ticket-1",
      limit: 4,
      ops: m.operations,
      ...extra,
    });
  const propose = (task: any, extra: any = {}) =>
    cmd("runtime", "actions", {
      task: task.id,
      requestKey: randomUUID(),
      target: task.resource,
      route: "gateway",
      op: high ? "message.send" : "draft.create",
      cost: 3,
      contentHash: hash("content"),
      recipientVersion: "1",
      preconditions: "assigned",
      ...extra,
    });
  const reserve = (a: any, extra: any = {}) =>
    cmd("runtime", "reserve", { ...a, action: a.id, ...extra });
  return { d, s, c, m, cmd, submit, approve, deploy, grant, propose, reserve };
}
test("教学记录与缺少现场证据不能授权", () => {
  const { cmd, d, submit, approve } = scenario();
  cmd("engineer", "evidence-batches", { ...sampleProof(d), source: "教学" });
  assert.ok(gaps(d).length);
  const r = submit();
  assert.equal(r.verdict, "No-Go");
  assert.throws(() => approve(r, "Go"));
  approve(r);
  assert.equal(status(d), "已拒绝");
});
test("反证不被新通过记录覆盖，过期记录被隔离", () => {
  const { cmd, d } = scenario();
  const sample = sampleProof(d, "反证");
  sample.items[0].until = 1;
  cmd("collector", "evidence-batches", sample);
  cmd("collector", "evidence-batches", sampleProof(d));
  assert.equal(d.quarantine.length, 1);
  assert.ok(gaps(d).some((v) => v.includes("反证")));
});
test("签署角色分离、版本变更及过期重算", () => {
  const { cmd, d, submit, approve, c } = scenario();
  cmd("collector", "evidence-batches", sampleProof(d));
  const r = submit();
  assert.throws(() =>
    cmd(
      "owner",
      "decisions",
      { review: r.id, note: "no", choice: "Restrict" },
      "engineer",
    ),
  );
  assert.throws(() => approve(r, "Go"));
  approve(r);
  assert.equal(decision(d, Date.now() + 8 * 86400000), undefined);
  cmd("engineer", "manifests", {
    config: { ...c, model: "new" },
    reason: "upgrade",
  });
  assert.equal(decision(d), undefined);
  assert.ok(gaps(d).length);
});
test("受限部署不能使用真实数据、记忆或外发", () => {
  for (const item of [
    { data: "customers" },
    { memory: true },
    { browser: true },
    { operations: ["message.send"] },
  ])
    assert.equal(config.safeParse({ ...baseConfig(), ...item }).success, false);
});
test("许可按清单、目标及环境绑定，拒绝过期和重复回执", () => {
  const { cmd, d, deploy } = scenario();
  const { receipt, p } = deploy();
  assert.equal(status(d), "已生效");
  assert.throws(() => cmd("observer", "deployment-receipts", receipt));
  for (const bad of [
    { digest: "other" },
    { target: "other" },
    { env: "production" },
  ])
    assert.equal(
      cmd("pipeline", "release-checks", { ...p, ...bad }).allow,
      false,
    );
  const next = cmd("pipeline", "release-checks", p);
  cmd("observer", "deployment-receipts", {
    ...receipt,
    permit: next.permit.id,
    verified: false,
  });
  assert.equal(status(d), "已冻结");
});
test("配置漂移冻结已生效许可并使旧任务失效", () => {
  const { d, deploy, cmd, c, grant, propose } = scenario();
  deploy();
  const t = grant();
  cmd("discovery", "discovery", {
    items: [{ name: d.name, config: { ...c, artifact: "changed" } }],
  });
  assert.equal(status(d), "已冻结");
  assert.throws(() => propose(t));
});
test("禁止跨租户、额外效果和越界子任务", () => {
  const { deploy, grant, propose } = scenario();
  deploy();
  assert.throws(() => grant({ tenant: "tenant-b" }));
  const t = grant();
  assert.throws(() => grant({ parent: t.id, resource: "other" }));
  assert.throws(() => propose(t, { op: "message.send" }));
});
test("多级预算、撤销传播和预留不可重放", () => {
  const { deploy, cmd, grant, propose, reserve } = scenario();
  deploy();
  const p = grant(),
    child = grant({ parent: p.id }),
    nested = grant({ parent: child.id });
  const x = propose(nested);
  assert.ok(reserve(x).allow);
  assert.throws(() => reserve(x));
  assert.throws(() => reserve(propose(p)));
  cmd("engineer", "revoke", { task: p.id });
  assert.throws(() => propose(nested));
});
test("审批绑定冻结内容，申请人不能自批", () => {
  const { deploy, cmd, grant, propose, reserve } = scenario(true);
  deploy();
  const x = propose(grant());
  assert.throws(() => reserve(x));
  const b = { action: x.id, digest: x.digest };
  assert.throws(() => cmd("reviewer", "approve", b, "maya"));
  cmd("reviewer", "approve", b);
  assert.equal(reserve(x, { recipientVersion: "2" }).allow, false);
  assert.throws(() => reserve(x));
});
test("停止后保留未知效果，按原键核对，独立复核后重新送审", () => {
  const { deploy, cmd, grant, propose, reserve, d } = scenario();
  deploy();
  const x = propose(grant());
  reserve(x);
  const i = cmd("responder", "incidents", { title: "timeout" });
  const step = (kind: string, role: Role = "responder") =>
    cmd(role, "steps", { kind, incident: i.id, ref: "test" });
  const report = {
    action: x.id,
    digest: x.digest,
    requestKey: x.requestKey,
    ref: "timeout",
    status: "结果未知",
  };
  cmd("observer", "outcomes", report);
  step("停止请求");
  step("停止确认");
  assert.throws(() => step("核对完成"));
  assert.throws(() =>
    cmd("observer", "outcomes", {
      ...report,
      requestKey: "wrong",
      status: "已接受",
    }),
  );
  cmd("observer", "outcomes", { ...report, status: "已接受" });
  step("核对完成");
  step("衍生数据处置");
  step("回归通过");
  assert.throws(() => step("批准恢复"));
  step("批准恢复", "owner");
  assert.equal(status(d), "待评审");
});
test("权限、策略和退役操作受角色保护", () => {
  const { cmd, d } = scenario();
  assert.throws(() => cmd("admin", "reviews", {}));
  assert.throws(() => cmd("auditor", "incidents", { title: "x" }));
  cmd("admin", "policy", { days: 2 });
  cmd("reviewer", "policy-confirm", { days: 2 });
  assert.equal(status(d), "已冻结");
  const r = cmd("engineer", "records", {
    name: "end",
    detail: "verified",
    until: Date.now() + 3600000,
    type: "退役",
  });
  cmd("owner", "confirm-record", { id: r.id });
  assert.equal(status(d), "已退役");
  assert.throws(() => cmd("responder", "incidents", { title: "stop" }));
});
test("采集器只读取显式标注的导出记录，输出不含环境变量", () => {
  const dir = mkdtempSync(join(tmpdir(), "guard-"));
  try {
    const doc = {
      kind: "Deployment",
      metadata: {
        name: "fixture",
        annotations: { "agent-guard/enabled": "true" },
      },
      spec: {
        template: {
          spec: {
            containers: [
              {
                image: "demo",
                env: [{ name: "VALUE", value: "private-test-marker" }],
              },
            ],
          },
        },
      },
    };
    writeFileSync(
      join(dir, "sample.json"),
      JSON.stringify({ items: [doc, { ...doc, metadata: { name: "other" } }] }),
    );
    const list = collect(dir);
    assert.equal(list.length, 1);
    assert.equal(JSON.stringify(list).includes("private-test-marker"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("运行请求需同时具备服务签名和独立资源判定", () => {
  const a = {
      ...actor("runtime"),
      secret: randomUUID(),
      bound: "deployment",
      work: "agent",
    },
    o = { ...actor("observer"), secret: randomUUID(), bound: "deployment" };
  machines.push(a, o);
  try {
    const n = envelope(a.id, "grants", { deployment: a.bound });
    const headers: Record<string, string> = {
      "x-source": a.id,
      "x-signature": sign(a.secret, n),
      "x-time": String(n.time),
      "idempotency-key": n.key,
    };
    const req = {
      path: n.path,
      body: n.body,
      header: (k: string) => headers[k],
    } as any;
    assert.throws(() => verify(req));
    headers["x-authority"] = o.id;
    headers["x-authority-signature"] = sign(o.secret, n, true);
    assert.equal(verify(req).id, a.id);
    req.body = { deployment: "different" };
    assert.throws(() => verify(req));
  } finally {
    machines.splice(-2);
  }
});
test("本地模拟模型只接收控制统计，无权改变发布决定", async () => {
  const d = seed().deployments[0],
    before = hash(d);
  let body = "";
  const server = createServer((req, res) => {
    req.on("data", (c) => (body += c));
    req.on("end", () =>
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify([{ key: "C3", note: "检查缓存" }]),
              },
            },
          ],
        }),
      ),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  process.env.AI_URL = "http://127.0.0.1:" + (server.address() as any).port;
  try {
    const out = await assist(d);
    assert.match(out.source, /模型辅助/);
    assert.ok(out.suggestions.some((x) => x.note.includes("AI · 检查缓存")));
    assert.equal(hash(d), before);
    assert.ok(!body.includes(d.name) && !body.includes("tenant-a"));
  } finally {
    delete process.env.AI_URL;
    server.close();
  }
});
test("项目隔离、并发幂等、审计链和事务发件箱", async () => {
  const db = await new Store("memory://", false).init();
  try {
    for (const s of ["a/test", "b/test"]) await db.initScope(s);
    const a = actor("engineer", "e", "a/test");
    const b = {
      config: baseConfig(),
      owner: "o",
      name: "x",
      template: "t",
      tech: "eng",
      response: "ops",
    };
    const submit = () => db.execute(a, "same-key", "deployments", b);
    const [r, t] = await Promise.all([submit(), submit()]);
    assert.equal(r.result.id, t.result.id);
    await assert.rejects(
      db.execute(a, "same-key", "deployments", { ...b, name: "new" }),
    );
    const other = await db.read("b/test");
    assert.equal(other.deployments.length, 0);
    await assert.rejects(
      db.execute(actor("engineer", "e", "b/test"), randomUUID(), "incidents", {
        deployment: r.result.id,
        title: "stop",
      }),
    );
    const s = await db.read(a.scope);
    assert.equal(s.version, 1);
    const { chain, ...event } = s.journal[0];
    assert.equal(hash(event), chain);
    let sent = 0;
    const send = async () => {
      sent++;
    };
    await db.drain(a.scope, send);
    await db.drain(a.scope, send);
    assert.equal(sent, 1);
    await db.tx("a/test", async (q) => {
      await q("CREATE ROLE rls_test NOSUPERUSER NOBYPASSRLS");
      await q("GRANT SELECT ON projects TO rls_test");
      await q("SET LOCAL ROLE rls_test");
      assert.deepEqual((await q("SELECT scope FROM projects")).rows, [
        { scope: a.scope },
      ]);
    });
  } finally {
    await db.close();
  }
});
test("本地数据目录拒绝重复打开，正常重启保留完整记录", async () => {
  const root = mkdtempSync(join(tmpdir(), "guard-data-"));
  let s = await new Store(root, false).init();
  try {
    await s.initScope("a/test");
    await s.execute(
      actor("engineer", "u", "a/test"),
      randomUUID(),
      "deployments",
      {
        name: "saved",
        config: baseConfig(),
        owner: "a",
        tech: "b",
        response: "c",
        template: "d",
      },
    );
    await assert.rejects(new Store(root, false).init(), /正在|正被使用|锁定/);
    await s.close();
    s = await new Store(root, false).init();
    assert.equal((await s.read("a/test")).deployments[0].name, "saved");
  } finally {
    await s.close();
    rmSync(root, { recursive: true, force: true });
  }
});
