import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { actor, Store } from "../server/store";
import { Identity } from "../server/identity";
import { secrets } from "../server/secrets";
import { migrate } from "../server/migrations";

test("迁移可重复，登录流程只能消费一次，跨实例撤销会话及停权", async () => {
  const db = await new Store("memory://", false).init();
  try {
    await db.tx("bootstrap", migrate);
    const admin = actor("admin"),
      cfg = () => new Identity(db, [admin], ["machine"], [admin.scope], "test");
    const a = cfg(),
      b = cfg(),
      exp = Date.now() + 60000;
    const key = await a.flow({ nonce: "one", verifier: "two" });
    assert.equal((await b.consume(key))?.nonce, "one");
    assert.equal(await a.consume(key), undefined);
    const adminSession = await a.login(admin.id, [], exp);
    await assert.rejects(a.change(actor("engineer"), {}));
    await assert.rejects(b.login("unknown", [], exp));
    const rules = [
      { group: "Eng", role: "engineer" },
      { group: "Sec", role: "reviewer" },
    ];
    await a.change(admin, { op: "map", rules, revision: 0 });
    await assert.rejects(a.change(admin, { op: "map", rules, revision: 0 }));
    await assert.rejects(
      a.change(admin, {
        op: "map",
        rules: [{ group: "Eng", role: "admin" }],
        revision: 1,
      }),
    );
    await assert.rejects(b.login("machine", ["Eng"], exp));
    await assert.rejects(b.login("member", ["Eng", "Sec"], exp));
    const user = await a.login("member", ["Eng"], exp);
    assert.equal((await b.current(user.key))?.role, "engineer");
    await b.change(admin, { op: "map", rules, revision: 1 });
    assert.equal(await a.current(user.key), undefined);
    assert.equal((await a.current(adminSession.key))?.role, "admin");
    const next = await a.login("member", ["Sec"], exp);
    await b.change(admin, { op: "suspend", subject: "member", revision: 2 });
    assert.equal(await a.current(next.key), undefined);
    await assert.rejects(a.login("member", ["Sec"], exp));
    await b.change(admin, { op: "restore", subject: "member", revision: 3 });
    const final = await a.login("member", ["Sec"], exp);
    await b.change(admin, { op: "revoke", subject: "member", revision: 4 });
    assert.equal(await a.current(final.key), undefined);
    assert.equal((await a.inspect(admin)).log.length, 5);
    await b.logout(adminSession.key);
    assert.equal(await a.current(adminSession.key), undefined);
  } finally {
    await db.close();
  }
});
test("密钥文件按进程隔离，拒绝多来源和明文 Vault", async () => {
  const dir = await mkdtemp(join(tmpdir(), "secret-"));
  try {
    const path = join(dir, "key");
    await writeFile(path, "demo-value\n");
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      OIDC_SECRET_FILE: path,
      OBSERVER_SECRET_FILE: path,
    };
    delete env.OIDC_SECRET;
    delete env.OBSERVER_SECRET;
    delete env.VAULT_KV_URL;
    await secrets("control", env);
    assert.equal(env.OIDC_SECRET, "demo-value");
    assert.equal(env.OBSERVER_SECRET, undefined);
    await assert.rejects(secrets("control", env));
    await assert.rejects(
      secrets("control", {
        ...process.env,
        VAULT_KV_URL: "http://example.invalid",
      }),
    );
  } finally {
    await rm(dir, { recursive: true });
  }
});
test("Vault KV v2 加载限定服务的字段，拒绝跨进程密钥", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "vault-"));
  try {
    const path = join(dir, "token");
    await writeFile(path, "example-token\n");
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      VAULT_KV_URL: "https://vault.example.invalid/v1/kv/data/connector",
      VAULT_TOKEN_FILE: path,
    };
    t.mock.method(globalThis, "fetch", async (_url: URL, opt: RequestInit) => {
      assert.equal(
        (opt.headers as Record<string, string>)["X-Vault-Token"],
        "example-token",
      );
      assert.equal(opt.redirect, "error");
      return Response.json({
        data: { data: { OBSERVER_SECRET: "fixture-key" } },
      });
    });
    await secrets("connector", env);
    assert.equal(env.OBSERVER_SECRET, "fixture-key");
    await assert.rejects(secrets("gateway", env));
  } finally {
    await rm(dir, { recursive: true });
  }
});
