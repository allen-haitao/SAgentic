import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { actor, Store, sampleProof } from "../server/store";
import { baseConfig, type Role } from "../server/model";
import { AgentGuard } from "../sdk/client";

export async function verifyRuntime(
  t: TestContext,
  database: string,
  dir: string,
  instance: (identities: object[]) => Promise<string>,
) {
  const db = await new Store(database, false).init();
  t.after(() => db.close());
  const scope = "ci/support";
  const config = baseConfig();
  await db.execute(actor("engineer", "eng", scope), randomUUID(), "deployments", {
    config,
    name: "Agent",
    template: "support",
    owner: "release",
    tech: "eng",
    response: "soc",
  });
  const d = (await db.read(scope)).deployments[0];
  const deployment = d.id;
  const digest = d.manifests[0].digest;
  const who = (role: Role) => ({
    ...actor(role, role, scope),
    bound: deployment,
    work: config.workload,
  });
  async function command(role: Role, op: string, data: object) {
    const r = await db.execute(who(role), randomUUID(), op, {
      deployment,
      ...data,
    });
    return r.result;
  }
  await command("collector", "evidence-batches", sampleProof(d));
  const review = await command("reviewer", "reviews", { digest, note: "CI" });
  const decision = await command("owner", "decisions", {
    review: review.id,
    choice: "Restrict",
    note: "test",
  });
  const release = {
    env: config.env,
    target: config.target,
    digest,
    decision: decision.id,
  };
  const { permit } = await command("pipeline", "release-checks", release);
  await command("observer", "deployment-receipts", {
    ...release,
    permit: permit.id,
    verified: true,
    ref: "test-only",
  });
  const runtime = randomUUID(),
    observer = randomUUID(),
    token = randomUUID();
  const guard = await instance([
    { ...who("runtime"), secret: runtime },
    { ...who("observer"), secret: observer },
  ]);
  const ticket = join(dir, "ticket.json");
  const effects = join(dir, "effects");
  const resource = "T1",
    subject = "analyst";
  await writeFile(
    ticket,
    JSON.stringify({
      resource,
      tenant: config.tenant,
      subject,
      title: "Integration",
      version: "v1",
      ops: config.operations,
      limit: 2,
    }),
  );
  const bridge = randomUUID();
  async function service(mode: string, fields: Record<string, string>) {
    const s = createServer().listen(0, "127.0.0.1");
    await once(s, "listening");
    const port = (s.address() as { port: number }).port;
    await new Promise<void>((r) => s.close(() => r()));
    const url = "http://127.0.0.1:" + port;
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "server/boot.ts", mode],
      {
        stdio: ["ignore", "ignore", "inherit"],
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          GUARD_URL: guard,
          DEPLOYMENT: deployment,
          MANIFEST: digest,
          TENANT: config.tenant,
          SUBJECT: subject,
          RUNTIME_ID: "runtime",
          CONNECTOR_TOKEN: bridge,
          PORT: String(port),
          ...fields,
        },
      },
    );
    t.after(() => {
      child.kill();
    });
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error(mode + " stopped");
      if (await fetch(url).then((r) => r.status === 401).catch(() => false))
        return url;
      await delay(100);
    }
    throw Error(mode + " failed to start");
  }
  const connector = await service("connector", {
    OBSERVER_ID: "observer",
    OBSERVER_SECRET: observer,
    SANDBOX_TICKET: ticket,
    SANDBOX_DIR: effects,
  });
  const gateway = await service("gateway", {
    GATEWAY_TOKEN: token,
    RUNTIME_SECRET: runtime,
    CONNECTOR_URL: connector,
  });
  const api = new AgentGuard(gateway, token);
  const task = await api.grant(resource, ["draft.create"], 2);
  const draft = {
    task: task.id,
    resource,
    text: "Synthetic draft",
    version: "v1",
    op: "draft.create" as const,
    requestKey: randomUUID(),
  };
  const result = await api.execute(draft);
  assert.equal(result.status, "已接受");
  assert.equal((await api.execute(draft)).action, result.action);
  assert.equal((await api.reconcile(draft.requestKey)).ref, result.ref);
  await command("responder", "revoke", { task: task.id });
  await assert.rejects(api.execute({ ...draft, requestKey: randomUUID() }));
  assert.equal((await readdir(effects)).length, 1);
  const audit = await db.read(scope);
  assert.equal(audit.deployments[0].actions[0].status, "已接受");
  assert.ok(!JSON.stringify(audit).includes(draft.text));
}
