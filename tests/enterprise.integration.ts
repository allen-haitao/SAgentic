import { verifyRuntime } from "./connection.integration";
import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:https";
import { createServer as tcp } from "node:net";
import { createHash, randomUUID } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { generateKeyPair, exportJWK, SignJWT } from "jose";

test(
  "PostgreSQL · 两个企业节点共享 OIDC 登录流程、组映射与停权状态",
  { timeout: 60000 },
  async (t) => {
    const database = process.env.TEST_PG_URL;
    assert.ok(database, "requires a disposable PostgreSQL database");
    const dir = await mkdtemp(join(tmpdir(), "guard-oidc-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const key = join(dir, "tls.key"),
      cert = join(dir, "tls.crt");
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" },
    );
    const keys = await generateKeyPair("RS256");
    const jwk = await exportJWK(keys.publicKey);
    let nonce = "",
      challenge = "",
      issuer = "",
      subject = "admin";
    const secret = randomUUID();
    const idp = createServer(
      { cert: await readFile(cert), key: await readFile(key) },
      async (req, res) => {
        res.setHeader("Content-Type", "application/json");
        if (
          req.url === "/v1/chat/completions" &&
          req.headers.authorization === "Bearer mock-provider-key"
        ) {
          let body = "";
          for await (const part of req) body += part;
          const input = JSON.parse(body);
          if (
            input.model !== "test-model" ||
            input.messages[0].content !== "test-private-input"
          ) {
            res.statusCode = 400;
            return res.end();
          }
          return res.end(
            JSON.stringify({
              choices: [
                {
                  finish_reason: "stop",
                  message: {
                    role: "assistant",
                    content: "test-private-output",
                  },
                },
              ],
              usage: {
                prompt_tokens: 7,
                completion_tokens: 3,
                total_tokens: 10,
              },
            }),
          );
        }
        if (req.url === "/keys")
          return res.end(
            JSON.stringify({ keys: [{ ...jwk, kid: "test", alg: "RS256" }] }),
          );
        if (req.url !== "/token") {
          res.statusCode = 404;
          return res.end();
        }
        let raw = "";
        for await (const part of req) raw += part;
        const p = new URLSearchParams(raw);
        if (
          p.get("client_secret") !== secret ||
          createHash("sha256")
            .update(p.get("code_verifier") || "")
            .digest("base64url") !== challenge
        ) {
          res.statusCode = 400;
          return res.end();
        }
        const jwt = await new SignJWT({ nonce, groups: ["Sec"] })
          .setProtectedHeader({ alg: "RS256", kid: "test" })
          .setSubject(subject)
          .setAudience("guard")
          .setIssuer(issuer)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(keys.privateKey);
        res.end(JSON.stringify({ id_token: jwt }));
      },
    );
    idp.listen(0, "127.0.0.1");
    await once(idp, "listening");
    t.after(() => {
      idp.close();
      idp.closeAllConnections();
    });
    issuer = "https://127.0.0.1:" + (idp.address() as { port: number }).port;
    const origin = "https://guard.example.invalid",
      signing = randomUUID();
    async function instance(identities: object[] = [], models: object[] = []) {
      const s = tcp().listen(0, "127.0.0.1");
      await once(s, "listening");
      const port = (s.address() as { port: number }).port;
      await new Promise<void>((r) => s.close(() => r()));
      const base = "http://127.0.0.1:" + port;
      const child = spawn(
        process.execPath,
        ["--import", "tsx", "server/boot.ts"],
        {
          stdio: ["ignore", "ignore", "inherit"],
          env: {
            PATH: process.env.PATH,
            NODE_ENV: "production",
            AGENT_KEYS: JSON.stringify(identities),
            MODEL_PROVIDERS: JSON.stringify(models),
            GUARD_ENTERPRISE: "1",
            NODE_EXTRA_CA_CERTS: cert,
            PUBLIC_ORIGIN: origin,
            DATABASE_URL: database,
            SIGNING_KEY: signing,
            PORT: String(port),
            OIDC_AUTH: issuer + "/start",
            OIDC_TOKEN: issuer + "/token",
            OIDC_JWKS: issuer + "/keys",
            OIDC_ISSUER: issuer,
            OIDC_ID: "guard",
            OIDC_SECRET: secret,
            GUARD_MEMBERS: JSON.stringify([
              {
                id: "admin",
                name: "Admin",
                role: "admin",
                scope: "ci/support",
              },
            ]),
          },
        },
      );
      t.after(() => {
        child.kill();
      });
      for (let n = 0; n < 120; n++) {
        if (child.exitCode !== null)
          throw Error("Enterprise node failed to start");
        if (
          await fetch(base + "/api/session")
            .then((r) => r.ok)
            .catch(() => false)
        )
          return base;
        await wait(100);
      }
      throw Error("Enterprise node timeout");
    }
    const [a, b] = await Promise.all([instance(), instance()]);
    async function login(status = 302) {
      const begin = await fetch(a + "/api/auth/start", { redirect: "manual" });
      assert.equal(begin.status, 302);
      const query = new URL(begin.headers.get("location")!).searchParams;
      nonce = query.get("nonce")!;
      challenge = query.get("code_challenge")!;
      const cookie = begin.headers.getSetCookie()[0].split(";")[0];
      const callback =
        "/api/auth/callback?code=fixture&state=" + query.get("state");
      const finish = await fetch(b + callback, {
        redirect: "manual",
        headers: { cookie },
      });
      assert.equal(finish.status, status);
      assert.equal(
        (await fetch(a + callback, { redirect: "manual", headers: { cookie } }))
          .status,
        401,
      );
      return (
        finish.headers
          .getSetCookie()
          .find((s) => s.startsWith("guard_session="))
          ?.split(";")[0] || ""
      );
    }
    const admin = await login();
    const change = (input: object) =>
      fetch(a + "/api/identity", {
        method: "POST",
        headers: { origin, cookie: admin, "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
    assert.equal(
      (
        await change({
          op: "map",
          rules: [{ group: "Sec", role: "reviewer" }],
          revision: 0,
        })
      ).status,
      201,
    );
    subject = "user1";
    const cookie = await login();
    assert.equal(
      (await (await fetch(a + "/api/session", { headers: { cookie } })).json())
        .user.role,
      "reviewer",
    );
    assert.equal(
      (await fetch(b + "/api/identity", { headers: { cookie } })).status,
      403,
    );
    assert.equal(
      (await change({ op: "suspend", subject, revision: 1 })).status,
      201,
    );
    assert.equal(
      (await fetch(b + "/api/v1/state", { headers: { cookie } })).status,
      401,
    );
    await login(403);
    await t.test("PostgreSQL · 网关和连接器跨进程执行与核对", (ctx) =>
      verifyRuntime(ctx, database, dir, instance, issuer),
    );
  },
);
