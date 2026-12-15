import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Store, actor } from "../server/store";
import { invoke, proposal, modelStatus } from "../server/modelGateway";
import { complete, providers, type Provider } from "../server/providers";

const deployment = "SOC-006",
  scope = "northstar/service";
const p: Provider = {
  id: "primary",
  scope,
  deployment,
  kind: "openai",
  origin: "https://example.invalid",
  model: "local-model",
  key: "fake-provider-token",
};
const output = (
  text = "model-output",
  usage: any = { prompt_tokens: 6, completion_tokens: 2, total_tokens: 8 },
) =>
  Response.json({
    choices: [
      { finish_reason: "stop", message: { role: "assistant", content: text } },
    ],
    usage,
  });
const service = { ...actor("runtime"), bound: deployment, work: "soc-reader" };
test("模型目录 · 拒绝不安全的地址、重复标识、跨项目配置及演示外联", () => {
  const list = (v: object[], demo = false) =>
    providers(JSON.stringify(v), demo);
  assert.deepEqual(list([p]), [p]);
  for (const origin of [
    "http://example.invalid",
    "https://example.invalid/redirect",
    "https://user@example.invalid",
  ])
    assert.throws(() => list([{ ...p, origin }]));
  assert.throws(() => providers("not-json-sensitive", false), /配置格式无效/);
  assert.throws(() => list([p, p]));
  assert.throws(() => list([p], true));
  assert.throws(() =>
    proposal(
      actor("admin"),
      {
        provider: p.id,
        manifest: "a".repeat(64),
        deployment,
        dailyCalls: 1,
        dailyTokens: 1000,
        maxOutput: 20,
        maxBytes: 64,
      },
      [{ ...p, scope: "other" }],
      false,
    ),
  );
});
test("三种模型接口 · 固定路径、密钥隔离、输出限制与完整用量", async () => {
  for (const kind of ["openai", "anthropic", "gemini"] as const) {
    const r = await complete(
      { ...p, kind },
      "synthetic",
      30,
      async (url, opts) => {
        const headers = new Headers(opts?.headers),
          b = JSON.parse(String(opts?.body));
        assert.equal(opts?.redirect, "error");
        assert.ok(opts?.signal);
        assert.ok(
          !String(url).includes(p.key) && !String(opts?.body).includes(p.key),
        );
        if (kind === "openai") {
          assert.equal(url, p.origin + "/v1/chat/completions");
          assert.equal(headers.get("authorization"), "Bearer " + p.key);
          assert.equal(b.max_completion_tokens, 30);
          return output();
        }
        if (kind === "anthropic") {
          assert.equal(url, p.origin + "/v1/messages");
          assert.equal(headers.get("x-api-key"), p.key);
          assert.equal(b.max_tokens, 30);
          return Response.json({
            role: "assistant",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "model-output" }],
            usage: {
              input_tokens: 3,
              cache_creation_input_tokens: 1,
              cache_read_input_tokens: 2,
              output_tokens: 2,
            },
          });
        }
        assert.equal(
          url,
          p.origin + "/v1beta/models/local-model:generateContent",
        );
        assert.equal(headers.get("x-goog-api-key"), p.key);
        assert.equal(b.generationConfig.maxOutputTokens, 30);
        return Response.json({
          candidates: [
            {
              finishReason: "STOP",
              content: { role: "model", parts: [{ text: "model-output" }] },
            },
          ],
          usageMetadata: {
            promptTokenCount: 6,
            candidatesTokenCount: 1,
            thoughtsTokenCount: 1,
            totalTokenCount: 8,
          },
        });
      },
    );
    assert.deepEqual(r, { text: "model-output", input: 6, output: 2 });
  }
});
test("模型响应 · 不接受工具动作、异常用量、重定向或超大正文", async () => {
  for (const response of [
    Response.redirect(p.origin),
    output("x", { prompt_tokens: 5, completion_tokens: 3, total_tokens: 2 }),
    Response.json({
      choices: [{ finish_reason: "tool_calls", message: { tool_calls: [{}] } }],
    }),
    Response.json("x".repeat(530000)),
  ]) {
    await assert.rejects(complete(p, "x", 16, async () => response));
  }
});
test("模型网关 · 事务预留、独立审批和撤权", async (t) => {
  const db = await new Store("memory://").init();
  t.after(() => db.close());
  await db.initScope(scope);
  const state = async () =>
    (await db.read(scope)).deployments.find((d) => d.id === deployment)!;
  const m = (await state()).manifests[0],
    manifest = m.digest;
  const admin = actor("admin");
  const policy = {
    deployment,
    manifest,
    provider: p.id,
    maxBytes: 64,
    maxOutput: 20,
    dailyTokens: 170,
    dailyCalls: 15,
  };
  const command = async (a: typeof admin, op: string, b: object) =>
    (await db.execute(a, randomUUID(), op, { deployment, ...b })).result;
  const task = (
    await command(service, "grants", {
      manifest,
      ops: [m.operations[0]],
      resource: "case-1",
      tenant: m.tenant,
      subject: "analyst",
      limit: 1,
    })
  ).id;
  const body = {
    deployment,
    task,
    manifest,
    tenant: m.tenant,
    subject: "analyst",
    alias: m.model,
    prompt: "synthetic-input",
    maxOutput: 20,
  };
  let count = 0;
  const call = (
    v: object = {},
    transport: typeof fetch = async () => {
      count++;
      return output();
    },
    list = [p],
  ) =>
    invoke(
      db,
      service,
      { ...body, requestKey: randomUUID(), ...v },
      list,
      false,
      transport,
    );
  const propose = async (opts: object = {}) =>
    (
      await command(
        admin,
        "model-route",
        proposal(admin, { ...policy, ...opts }, [p], false),
      )
    ).id;
  const approve = (digest: string) =>
    command(actor("reviewer"), "model-approve", { digest });
  let digest = await propose();
  await t.test("提交人不能审批，未批准或请求越权时不得外发", async () => {
    await assert.rejects(call(), /路由/);
    await assert.rejects(
      command(actor("reviewer", admin.id), "model-approve", { digest }),
      /独立/,
    );
    await approve(digest);
    for (const fields of [
      { subject: "other" },
      { tenant: "other" },
      { task: "other" },
      { alias: "other" },
      { manifest: "b".repeat(64) },
      { prompt: "a@b.test" },
      { prompt: "语".repeat(22) },
      { maxOutput: 21 },
      { stream: true },
      { url: p.origin },
    ]) {
      await assert.rejects(call(fields));
    }
    await assert.rejects(call({}, undefined, [{ ...p, model: "changed" }]));
    assert.equal(count, 0);
  });
  await t.test("同键并发仅一次，使用量可信才结算", async () => {
    const requestKey = randomUUID();
    const pair = await Promise.allSettled([
      call({ requestKey }),
      call({ requestKey }),
    ]);
    assert.equal(pair.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(count, 1);
    assert.equal((await state()).modelCalls![0].charge, 8);
    await assert.rejects(call({ requestKey }), /重放/);
    await assert.rejects(call(), /预算/);
  });
  await t.test("更换路由不重置当日额度，独立键并发不能透支", async () => {
    digest = await propose({ dailyTokens: 180 });
    await approve(digest);
    let release!: () => void;
    const wait = new Promise<void>((resolve) => (release = resolve));
    const pending = call({}, async () => {
      await wait;
      return output();
    });
    try {
      for (let i = 0; i < 20 && (await state()).modelCalls!.length < 2; i++)
        await new Promise((r) => setTimeout(r, 5));
      assert.equal((await state()).modelCalls![0].state, "预留中");
      await assert.rejects(call(), /预算/);
    } finally {
      release();
      await pending;
    }
  });
  await t.test("异常计量和超时保留预留，禁止重试，拦截敏感输出", async () => {
    digest = await propose({ dailyTokens: 2000 });
    await approve(digest);
    for (const bad of [
      async () => output("x", {}),
      async () =>
        output("x", {
          prompt_tokens: 6,
          completion_tokens: 21,
          total_tokens: 27,
        }),
      async () => {
        throw Error("timeout");
      },
    ]) {
      const requestKey = randomUUID();
      await assert.rejects(call({ requestKey }, bad), /结果未知/);
      const c = (await state()).modelCalls![0];
      assert.equal(c.state, "结果未知");
      assert.equal(c.charge, 163);
      const lookup = {
        task,
        requestKey,
        deployment,
        manifest,
        tenant: m.tenant,
        subject: body.subject,
      };
      assert.equal((await modelStatus(db, service, lookup)).state, "结果未知");
      await assert.rejects(
        modelStatus(db, service, { ...lookup, subject: "wrong" }),
      );
      await assert.rejects(call({ requestKey }), /重放/);
    }
    await assert.rejects(
      call({}, async () => output("Bearer secret-token")),
      /拦截/,
    );
    assert.equal((await state()).modelCalls![0].state, "已拦截");
  });
  await t.test(
    "在途停用与任务撤销都阻止返回，审计记录不落正文或凭据",
    async () => {
      await assert.rejects(
        call({}, async () => {
          await command(admin, "model-pause", { digest });
          return output();
        }),
        /拦截/,
      );
      await assert.rejects(call(), /路由/);
      await approve(await propose({ dailyTokens: 2000 }));
      await assert.rejects(
        call({}, async () => {
          await command(actor("responder"), "revoke", { task });
          return output();
        }),
        /拦截/,
      );
      await assert.rejects(call(), /任务/);
      const raw = JSON.stringify(await db.read(scope, true));
      for (const v of [
        p.key,
        body.prompt,
        "model-output",
        "secret-token",
        "a@b.test",
      ])
        assert.ok(!raw.includes(v));
    },
  );
});
