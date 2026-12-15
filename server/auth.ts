import {
  createHmac,
  randomBytes,
  createHash,
  timingSafeEqual,
} from "node:crypto";
import { type Request, type Response } from "express";
import { type Actor, roles } from "./model";
import { canonical, ensure } from "./engine";
import { Identity } from "./identity";
import { actor, demo } from "./store";
const env = process.env;
export const origin = env.PUBLIC_ORIGIN || "http://127.0.0.1:4317";
export const human = roles.slice(0, 6);
type Key = Actor & { secret: string };
export const machines: Key[] = JSON.parse(env.AGENT_KEYS || "[]");
export const people: Actor[] = JSON.parse(env.GUARD_MEMBERS || "[]");
export const scopes = demo
  ? ["northstar/service"]
  : [...new Set(people.map((p) => p.scope))];
export function validate() {
  if (demo)
    ensure(
      env.NODE_ENV !== "production" &&
        /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin) &&
        !env.DATABASE_URL &&
        !machines.length,
      "演示模式仅允许本地实例",
    );
  else {
    ensure(
      env.DATABASE_URL?.startsWith("postgres") &&
        origin.startsWith("https://") &&
        people.length &&
        env.OIDC_ID &&
        env.OIDC_SECRET &&
        env.SIGNING_KEY &&
        env.SIGNING_KEY.length >= 32,
      "企业模式请配置数据库、HTTPS、OIDC、签名密钥与成员",
    );
    ensure(
      [env.OIDC_AUTH, env.OIDC_TOKEN, env.OIDC_ISSUER, env.OIDC_JWKS].every(
        (x) => x?.startsWith("https://"),
      ),
      "OIDC 端点必须使用 HTTPS",
    );
    ensure(
      new Set([...people, ...machines].map((k) => k.id)).size ===
        machines.length + people.length,
      "身份必须唯一",
    );
    ensure(
      new Set(machines.map((m) => m.secret)).size === machines.length,
      "服务密钥不可复用",
    );
    for (const p of people)
      ensure(
        p.id && human.includes(p.role) && p.scope && p.name,
        "成员配置无效",
      );
    for (const k of machines)
      ensure(
        roles.slice(6, -1).includes(k.role) &&
          scopes.includes(k.scope) &&
          k.secret?.length >= 32 &&
          k.id &&
          (k.role === "discovery" || k.bound) &&
          (k.role !== "runtime" || k.work),
        "服务身份缺少权限约束",
      );
  }
}
export function directory(db: import("./store").Store) {
  return new Identity(
    db,
    demo ? human.map((r) => actor(r)) : people,
    machines.map((k) => k.id),
    scopes,
    JSON.stringify([
      env.OIDC_ISSUER,
      env.OIDC_ID,
      env.OIDC_GROUP_CLAIM,
      origin,
    ]),
  );
}
const rand = () => randomBytes(32).toString("base64url");
const opts = {
  httpOnly: true,
  secure: !demo,
  sameSite: "lax" as const,
  path: "/",
};
const cookie = (req: Request, key: string) =>
  req.headers.cookie
    ?.split("; ")
    .find((v) => v.startsWith(key + "="))
    ?.slice(key.length + 1) || "";
export async function demoLogin(i: Identity, req: Request, res: Response) {
  ensure(demo && human.includes(req.body?.role), "不允许演示登录", 403);
  const { key } = await i.login(
    req.body.role,
    [],
    Date.now() + 3600000,
    cookie(req, "guard_session"),
  );
  res.cookie("guard_session", key, { ...opts, maxAge: 3600000 });
  return { ok: true };
}
export function current(i: Identity, req: Request) {
  return i.current(cookie(req, "guard_session"));
}
export async function logout(i: Identity, req: Request, res: Response) {
  await i.logout(cookie(req, "guard_session"));
  res.clearCookie("guard_session", opts);
}
export function verify(req: Request) {
  const clock = Number(req.header("x-time")),
    key = machines.find((k) => k.id === req.header("x-source"));
  ensure(
    key && Math.abs(Date.now() - clock) < 120000,
    "服务身份无效或请求过期",
    401,
  );
  ensure(
    Math.abs(Date.now() - clock) < 30000 || key.role !== "runtime",
    "实时授权请求过期",
    401,
  );
  const signature = createHmac("sha256", key.secret)
    .update(
      canonical([
        clock,
        key.id,
        req.path,
        req.header("idempotency-key"),
        req.body,
      ]),
    )
    .digest();
  const observed = Buffer.from(req.header("x-signature") || "", "hex");
  ensure(
    observed.length === signature.length &&
      timingSafeEqual(signature, observed),
    "签名无效",
    401,
  );
  if (
    key.role === "runtime" &&
    ["/api/v1/grants", "/api/v1/reserve"].includes(req.path)
  ) {
    const service = machines.find(
      (k) =>
        k.id === req.header("x-authority") &&
        k.role === "observer" &&
        k.scope === key.scope &&
        k.bound === key.bound &&
        k.secret !== key.secret,
    );
    ensure(service, "缺少独立业务授权", 403);
    const proof = createHmac("sha256", service.secret)
      .update(
        canonical([
          "approved",
          clock,
          key.id,
          req.path,
          req.header("idempotency-key"),
          req.body,
        ]),
      )
      .digest();
    const actual = Buffer.from(
      req.header("x-authority-signature") || "",
      "hex",
    );
    ensure(
      actual.length === proof.length && timingSafeEqual(actual, proof),
      "业务授权已失效",
      403,
    );
  }
  const { secret, ...a } = key;
  return a;
}
const cb = origin + "/api/auth/callback";
export async function signIn(i: Identity, res: Response) {
  ensure(!demo, "请使用本地登录");
  const verifier = rand(),
    nonce = rand();
  const state = await i.flow({ nonce, verifier });
  res.cookie("guard_state", state, { ...opts, maxAge: 300000 });
  const params = new URLSearchParams({
    response_type: "code",
    client_id: env.OIDC_ID!,
    redirect_uri: cb,
    scope: ["openid", env.OIDC_SCOPES].filter(Boolean).join(" "),
    state,
    nonce,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  res.redirect(env.OIDC_AUTH + "?" + params);
}
export async function callback(i: Identity, req: Request, res: Response) {
  const state = cookie(req, "guard_state");
  ensure(
    !demo &&
      state &&
      state === req.query.state &&
      typeof req.query.code === "string",
    "登录校验失败",
    401,
  );
  const f = await i.consume(state);
  res.clearCookie("guard_state", opts);
  ensure(f, "登录请求过期", 401);
  const resp = await fetch(env.OIDC_TOKEN!, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: req.query.code,
      redirect_uri: cb,
      client_id: env.OIDC_ID!,
      client_secret: env.OIDC_SECRET!,
      code_verifier: f.verifier,
    }),
  });
  ensure(resp.ok, "单点登录失败", 401);
  const { jwtVerify, createRemoteJWKSet } = await import("jose");
  const { payload: p } = await jwtVerify(
    (await resp.json()).id_token,
    createRemoteJWKSet(new URL(env.OIDC_JWKS!)),
    {
      issuer: env.OIDC_ISSUER,
      audience: env.OIDC_ID,
      algorithms: ["RS256", "ES256"],
      requiredClaims: ["sub", "iat", "exp", "nonce"],
    },
  );
  ensure(
    p.sub &&
      p.exp &&
      p.nonce === f.nonce &&
      (!p.azp || p.azp === env.OIDC_ID) &&
      (!Array.isArray(p.aud) || p.aud.length === 1 || p.azp === env.OIDC_ID),
    "用户未授权",
    403,
  );
  const groups = p[env.OIDC_GROUP_CLAIM || "groups"] ?? [];
  ensure(
    Array.isArray(groups) && groups.every((v) => typeof v === "string"),
    "用户组格式无效",
    403,
  );
  const { key, until } = await i.login(
    p.sub,
    groups,
    p.exp * 1000,
    cookie(req, "guard_session"),
  );
  res.cookie("guard_session", key, { ...opts, maxAge: until - Date.now() });
  res.redirect("/");
}
