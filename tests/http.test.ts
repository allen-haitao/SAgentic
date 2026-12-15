import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "node:net";
import { verifyExport } from "../scripts/verify";
test("HTTP · 多角色取证、受限签署、拒绝错配、部署及审计导出", async () => {
  const socket = createServer();
  await new Promise<void>((r) => socket.listen(0, "127.0.0.1", r));
  const port = (socket.address() as any).port;
  await new Promise<void>((r) => socket.close(() => r()));
  const base = "http://127.0.0.1:" + port;
  const signing = randomUUID();
  const srv = spawn(process.execPath, ["--import", "tsx", "server/main.ts"], {
    env: {
      NODE_ENV: "test",
      PATH: process.env.PATH,
      PORT: String(port),
      PUBLIC_ORIGIN: base,
      GUARD_TEST_MEMORY: "1",
      SIGNING_KEY: signing,
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  try {
    for (let n = 0; n < 100; n++) {
      if (
        await fetch(base + "/api/session")
          .then((x) => x.ok)
          .catch(() => false)
      )
        break;
      await delay(100);
    }
    let cookie = "";
    const call = async (
      path: string,
      body?: any,
      status = 201,
      origin = base,
    ) => {
      const r = await fetch(base + "/api/" + path, {
        headers: {
          cookie,
          origin,
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        ...(body ? { method: "POST", body: JSON.stringify(body) } : {}),
      });
      const out = await r.json();
      assert.equal(r.status, status, path + " " + (out.message || ""));
      if (r.headers.get("set-cookie"))
        cookie = r.headers.get("set-cookie")!.split(";")[0];
      return out;
    };
    await call("v1/state", undefined, 401);
    await call(
      "auth/login",
      { role: "engineer" },
      403,
      "https://invalid.example",
    );
    await call("auth/login", { role: "engineer" });
    const d = (await call("v1/state", undefined, 200)).deployments[0],
      deployment = d.id,
      m = d.manifests[0];
    await call("v1/decisions", { deployment }, 403);
    await call("v1/demo/proof", { deployment });
    await call("auth/login", { role: "reviewer" });
    const r = (
      await call("v1/reviews", {
        deployment,
        digest: m.digest,
        note: "根据模拟现场记录评审",
      })
    ).result;
    assert.equal(r.verdict, "Restrict");
    await call("auth/login", { role: "owner" });
    const dec = (
      await call("v1/reviews/" + r.id + "/decisions", {
        deployment,
        note: "allow synthetic only",
        choice: "Restrict",
      })
    ).result;
    const packet = {
      deployment,
      digest: m.digest,
      decision: dec.id,
      target: m.target,
      env: m.env,
    };
    const deny = await call("v1/demo/release-checks", {
      ...packet,
      target: "other",
    });
    assert.equal(deny.result.allow, false);
    const p = (await call("v1/demo/release-checks", packet)).result.permit;
    const ok = await call("v1/demo/deployment-receipts", {
      ...packet,
      permit: p.id,
      verified: true,
      ref: "fixture://config",
    });
    assert.equal(ok.result.active, true);
    const result = await call("v1/export", {});
    assert.equal(verifyExport(result, signing).verifiedSignature, true);
    result.data.deployments[0].owner = "changed";
    assert.throws(() => verifyExport(result));
    await call("auth/logout", {});
    await call("v1/state", undefined, 401);
  } finally {
    srv.kill("SIGTERM");
  }
});
