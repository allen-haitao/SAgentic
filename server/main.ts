import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import {
  Controller,
  Module,
  Get,
  Post,
  Req,
  Res,
  Param,
  All,
} from "@nestjs/common";
import { static as files, json, type Request, type Response } from "express";
import { resolve } from "node:path";
import { randomUUID, createHmac } from "node:crypto";
import { z } from "zod";
import { actor, demo, Store, sampleProof } from "./store";
import { allow, Problem, ensure, hash, canonical } from "./engine";
import {
  callback,
  current,
  demoLogin,
  logout,
  origin,
  scopes,
  signIn,
  validate,
  verify,
  directory,
} from "./auth";
import { providers, target } from "./providers";
import { available, proposal, invoke, modelStatus } from "./modelGateway";
import { assist } from "./assist";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
const env = process.env;
const db = new Store(
  process.env.GUARD_TEST_MEMORY === "1" && demo ? "memory://" : undefined,
);
const iam = directory(db);
let models: ReturnType<typeof providers> = [];
const signKey = env.SIGNING_KEY || randomUUID();
const signed = (value: any) =>
  createHmac("sha256", signKey).update(canonical(value)).digest("hex");
const auditSink = env.AUDIT_BUCKET
  ? new S3Client({
      region: env.AWS_REGION || "us-east-1",
      endpoint: env.S3_ENDPOINT,
      forcePathStyle: !!env.S3_ENDPOINT,
    })
  : null;
let busy = false,
  lastTick = 0;
async function tick() {
  if (busy) return;
  busy = true;
  try {
    await iam.clean();
    for (const s of scopes) {
      await db.execute(
        actor("system", "scheduler", s),
        randomUUID(),
        "expiry",
        {},
      );
      if (auditSink || env.EVENT_WEBHOOK)
        await db.drain(s, async (ev) => {
          if (auditSink)
            await auditSink.send(
              new PutObjectCommand({
                Bucket: env.AUDIT_BUCKET,
                Key:
                  "audit/" + hash(s) + "/" + ev.seq + "-" + ev.chain + ".json",
                Body: JSON.stringify(ev),
                ContentType: "application/json",
                ServerSideEncryption: "AES256",
              }),
            );
          if (env.EVENT_WEBHOOK) {
            const resp = await fetch(env.EVENT_WEBHOOK, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                "X-Guard-Signature": signed(ev),
              },
              body: canonical(ev),
              redirect: "error",
              signal: AbortSignal.timeout(5000),
            });
            ensure(resp.ok, "回调失败");
          }
        });
    }
    lastTick = Date.now();
  } catch {
    console.error("后台检查或审计投递失败，下一轮重试");
  } finally {
    busy = false;
  }
}
const paths: Record<string, string> = {
  "deployments/:id/manifests": "manifests",
  "reviews/:id/decisions": "decisions",
  "incidents/:id/steps": "steps",
};
@Controller("api")
class Api {
  @Get("auth/start") async login(@Res() res: Response) {
    await signIn(iam, res);
  }
  @Get("auth/callback") async callback(
    @Req() req: Request,
    @Res() res: Response,
  ) {
    await callback(iam, req, res);
  }
  @Get("health") health() {
    return { ok: Date.now() - lastTick < 125000 };
  }
  @Get("identity") async identity(@Req() req: Request) {
    const a = await current(iam, req);
    ensure(a, "请登录", 401);
    return {
      ...(await iam.inspect(a)),
      issuer: demo ? "本地演示" : env.OIDC_ISSUER,
      claim: env.OIDC_GROUP_CLAIM || "groups",
      callback: origin + "/api/auth/callback",
    };
  }
  @Post("identity") async manage(@Req() req: Request) {
    ensure(
      !req.header("x-source") && req.header("origin") === origin,
      "只允许同源管理操作",
      403,
    );
    const a = await current(iam, req);
    ensure(a, "请登录", 401);
    await iam.change(a, req.body);
    return { ok: true };
  }
  @Get("session") async session(@Req() req: Request) {
    return { demo, user: (await current(iam, req)) || null };
  }
  @Get("v1/state") async state(@Req() req: Request) {
    const who = await current(iam, req);
    ensure(who, "请登录", 401);
    const state = await db.read(who.scope);
    return {
      ...state,
      modelTargets: state.deployments.flatMap((d) =>
        available(models, who.scope, d.id, demo).map((p) => ({
          ...target(p),
          deployment: d.id,
        })),
      ),
    };
  }
  @Post("auth/login") auth(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return demoLogin(iam, req, res);
  }
  @Post("auth/logout") async exit(
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    await logout(iam, req, res);
    return { ok: true };
  }
  @Post("v1/*path") async handle(@Req() req: Request) {
    const machine = !!req.header("x-source");
    let a = machine ? verify(req) : await current(iam, req);
    ensure(a, "需要登录", 401);
    const key = z.string().min(8).max(120).parse(req.header("idempotency-key"));
    let op = req.path.slice("/api/v1/".length),
      b = req.body;
    ensure(b && typeof b === "object" && !Array.isArray(b), "需要 JSON 对象");
    const match =
      /^(deployments|reviews|incidents)\/([\w-]+)\/(manifests|decisions|steps)$/.exec(
        op,
      );
    if (match) {
      op = paths[match[1] + "/:id/" + match[3]];
      ensure(op, "接口不存在", 404);
      b = {
        ...b,
        [op === "steps"
          ? "incident"
          : op === "decisions"
            ? "review"
            : "deployment"]: match[2],
      };
    }
    if (op.startsWith("model-")) {
      if (op === "model-call" || op === "model-status") {
        ensure(machine && !demo, "仅限签名运行时", 403);
        const result =
          op === "model-status"
            ? await modelStatus(db, a, b)
            : await invoke(db, a, b, models, false);
        return { result, signature: signed(result) };
      }
      ensure(
        !machine &&
          ["model-route", "model-approve", "model-pause"].includes(op),
        "模型接口未开放",
        403,
      );
      if (op === "model-route") b = proposal(a, b, models, demo);
    }
    if (op === "export" || op === "assist") {
      ensure(!machine, "仅供授权人员使用", 403);
      const snap = await db.read(a.scope, true);
      if (op === "export") {
        allow(a, "auditor", "owner", "reviewer", "admin");
        const data = { ...snap, exportedAt: Date.now(), exportedBy: a.id };
        await db.execute(a, key, "audit-export", { ref: hash(data) });
        return { data, signature: signed(data) };
      }
      const d = snap.deployments.find((x) => x.id === b.deployment);
      ensure(d, "部署不存在", 404);
      await db.execute(a, key, "analysis", { deployment: d.id });
      return assist(d);
    }
    if (op.startsWith("demo/")) {
      ensure(demo && !machine, "演示接口已关闭", 403);
      op = op.slice(5);
      if (["release-checks", "deployment-receipts"].includes(op))
        allow(a, "owner");
      else if (op === "outcomes") allow(a, "engineer", "responder");
      else allow(a, "engineer");
      const d = (await db.read(a.scope)).deployments.find(
        (x) => x.id === b.deployment,
      );
      ensure(d, "部署不存在", 404);
      if (op === "model-call") {
        const result = await invoke(
          db,
          {
            ...actor("runtime", "demo-runtime"),
            bound: d.id,
            work: d.manifests[0].workload,
          },
          b,
          [],
          true,
        );
        return { result };
      }
      const role = (
        {
          proof: "collector",
          "release-checks": "pipeline",
          "deployment-receipts": "observer",
          grants: "runtime",
          actions: "runtime",
          reserve: "runtime",
          outcomes: "observer",
        } as const
      )[op as "proof"];
      ensure(role, "不存在的模拟接口", 404);
      if (op === "proof") {
        b = sampleProof(d);
        op = "evidence-batches";
      }
      a = {
        ...actor(role, "demo-" + role),
        bound: d.id,
        work: d.manifests[0].workload,
      };
    }
    const v = req.header("if-match");
    const r = await db.execute(
      a,
      key,
      op,
      b,
      v === undefined ? undefined : z.coerce.number().int().parse(v),
    );
    return { ...r, signature: signed(r) };
  }
}
@Module({ controllers: [Api] })
class App {}
async function main() {
  validate();
  models = providers(env.MODEL_PROVIDERS, demo);
  if (demo)
    ensure(
      !env.EVENT_WEBHOOK && !env.AUDIT_BUCKET,
      "演示实例不向外部审计系统投递事件",
    );
  if (env.EVENT_WEBHOOK)
    ensure(env.EVENT_WEBHOOK.startsWith("https://"), "审计回调需要 HTTPS");
  await db.init();
  for (const s of scopes) await db.initScope(s);
  const server = await NestFactory.create(App, {
    bodyParser: false,
    logger: ["error", "warn"],
  });
  server.useGlobalFilters({
    catch(e: any, host: any) {
      const res = host.switchToHttp().getResponse();
      const status =
        e instanceof Problem
          ? e.status
          : e instanceof z.ZodError
            ? 400
            : e?.getStatus?.() || 500;
      if (status >= 500) console.error("请求失败", e?.name, e?.code || "");
      res.status(status).json({
        message:
          e instanceof Problem
            ? e.message
            : e instanceof z.ZodError
              ? "参数无效 · " +
                e.issues[0]?.path.join(".") +
                " " +
                e.issues[0]?.message
              : status === 404
                ? "路径不存在"
                : "服务暂时不可用",
      });
    },
  });
  const rates = new Map<string, { n: number; at: number }>();
  server.use((req: Request, res: Response, next: () => void) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'",
    );
    if (demo && req.headers.host !== new URL(origin).host)
      return res.status(403).send("Open " + origin);
    if (req.path.startsWith("/api/")) {
      res.setHeader("Cache-Control", "no-store");
      if (
        req.method === "POST" &&
        (!req.is("application/json") ||
          ((req.path.startsWith("/api/auth/") || !req.header("x-source")) &&
            req.header("origin") !== origin))
      )
        return res.status(403).json({ message: "需要同源 JSON 请求" });
      const ip = req.ip || "local",
        t = Date.now(),
        r = rates.get(ip);
      if (!r || t - r.at > 60000) rates.set(ip, { at: t, n: 1 });
      else if (++r.n > 1200)
        return res.status(429).json({ message: "请求过于频繁" });
    }
    next();
  });
  server.use(json({ limit: "400kb" }));
  server.use(files(resolve("out"), { index: "index.html" }));
  await server.listen(
    Number(env.PORT || 4317),
    demo ? "127.0.0.1" : env.BIND || "127.0.0.1",
  );
  await tick();
  const interval = setInterval(tick, 30000);
  for (const sig of ["SIGINT", "SIGTERM"])
    process.once(sig, async () => {
      clearInterval(interval);
      await server.close();
      await db.close();
      process.exit(0);
    });
  console.log("Agent Guard · " + origin);
}
main().catch(async (e) => {
  await db.close().catch(() => {});
  console.error(e.message);
  process.exit(1);
});
