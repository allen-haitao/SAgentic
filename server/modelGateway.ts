import { randomUUID } from "node:crypto";
import { z } from "zod";
import { allow, ensure, hash } from "./engine";
import {
  effective,
  status,
  type Actor,
  type Deployment,
  type State,
} from "./model";
import { complete, target, type Provider } from "./providers";
import type { Store } from "./store";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
const limits = z
  .object({
    deployment: id,
    manifest: sha,
    provider: id,
    dailyCalls: z.number().int().min(1).max(10000),
    dailyTokens: z.number().int().min(1).max(100000000),
    maxOutput: z.number().int().min(1).max(4096),
    maxBytes: z.number().int().min(1).max(16384),
  })
  .strict();
export const modelInput = z
  .object({
    task: id,
    requestKey: id,
    alias: z.string().min(1).max(96),
    prompt: z
      .string()
      .min(1)
      .max(16384)
      .refine((v) => !!v.trim()),
    maxOutput: z.number().int().min(1).max(4096),
  })
  .strict();
const invocation = modelInput.extend({
  deployment: id,
  manifest: sha,
  tenant: z.string().min(1).max(96),
  subject: z.string().min(1).max(96),
});
const decision = z.object({ deployment: id, digest: sha }).strict();
export type Route = z.infer<typeof limits> & {
  target: ReturnType<typeof target>;
  alias: string;
  digest: string;
  author: string;
  at: number;
  revision: string;
  approvedBy?: string;
  pausedBy?: string;
};
export type Call = {
  id: string;
  task: string;
  at: number;
  route: string;
  by: string;
  request: string;
  charge: number;
  state: "预留中" | "已结算" | "结果未知" | "已拦截";
  input?: number;
  output?: number;
};
const synthetic = {
  id: "offline",
  kind: "openai" as const,
  origin: "https://offline.invalid",
  model: "fixture",
  key: "",
  scope: "",
  deployment: "",
};
export function available(
  list: Provider[],
  scope: string,
  deployment: string,
  demo: boolean,
) {
  return demo
    ? [synthetic]
    : list.filter((p) => p.scope === scope && p.deployment === deployment);
}
export function proposal(
  a: Actor,
  raw: unknown,
  list: Provider[],
  demo: boolean,
) {
  allow(a, "admin");
  const b = limits.parse(raw);
  const p = available(list, a.scope, b.deployment, demo).find(
    (p) => p.id === b.provider,
  );
  ensure(p, "未配置该部署的模型目标", 403);
  return { ...b, target: target(p) };
}
function live(d: Deployment, a: Actor, task: string, now: number) {
  const t = d.tasks.find((t) => t.id === task),
    m = d.manifests[0];
  return effective(d) &&
    status(d, now) === "已生效" &&
    t &&
    !t.revoked &&
    t.until > now &&
    t.by === a.id &&
    t.worker === a.work &&
    m.workload === a.work &&
    t.digest === m.digest &&
    t.tenant === m.tenant
    ? t
    : undefined;
}
// Only metadata enters the project transaction. The HTTP controller never exposes hold/close.
export function modelCommand(s: State, a: Actor, op: string, b: any) {
  const d = s.deployments.find((v) => v.id === b.deployment);
  ensure(d, "部署不存在", 404);
  const now = Date.now(),
    m = d.manifests[0],
    r = d.modelRoute;
  if (op === "model-route") {
    allow(a, "admin");
    ensure(
      !d.retired && b.manifest === m.digest && m.routes.includes("gateway"),
      "清单未匹配网关路径",
      409,
    );
    ensure(b.dailyTokens >= b.maxOutput + 129, "每日额度不足以调用一次");
    const candidate = {
      ...b,
      alias: m.model,
      author: a.id,
      at: now,
      revision: randomUUID(),
    };
    const digest = hash([a.scope, candidate]);
    if (r) (d.modelRouteHistory ??= []).unshift(r);
    d.modelRoute = { ...candidate, digest };
    return { id: digest };
  }
  if (op === "model-approve" || op === "model-pause") {
    const v = decision.parse(b);
    ensure(r && v.digest === r.digest && !r.pausedBy, "路由已变更或停用", 409);
    if (op === "model-pause") {
      allow(a, "admin", "reviewer", "responder");
      r.pausedBy = a.id;
    } else {
      allow(a, "reviewer");
      ensure(
        !r.approvedBy &&
          !d.retired &&
          r.manifest === m.digest &&
          r.author !== a.id,
        "需要独立复核当前路由",
        403,
      );
      r.approvedBy = a.id;
    }
    return { id: r.digest };
  }
  allow(a, "runtime");
  ensure(a.bound === d.id, "部署不匹配", 403);
  const calls = (d.modelCalls ??= []);
  if (op === "model-hold") {
    const t = live(d, a, b.task, now);
    ensure(
      t &&
        t.subject === b.subject &&
        t.tenant === b.tenant &&
        m.digest === b.manifest,
      "任务无效或身份不匹配",
      403,
    );
    ensure(
      r &&
        r.approvedBy &&
        !r.pausedBy &&
        r.manifest === m.digest &&
        r.alias === b.alias &&
        r.digest === b.route &&
        hash(r.target) === b.target,
      "路由未批准或配置已变化",
      403,
    );
    ensure(!b.sensitive, "输入疑似包含敏感数据", 403);
    ensure(
      b.bytes <= r.maxBytes && b.maxOutput <= r.maxOutput,
      "超出单次调用限制",
      403,
    );
    const today = calls.filter(
      (c) => Math.floor(c.at / 86400000) === Math.floor(now / 86400000),
    );
    const charge = b.bytes + 128 + b.maxOutput;
    ensure(
      today.length < r.dailyCalls &&
        today.reduce((n, c) => n + c.charge, 0) + charge <= r.dailyTokens,
      "模型日预算不足",
      429,
    );
    const call: Call = {
      id: randomUUID(),
      task: t.id,
      at: now,
      by: a.id,
      request: b.request,
      route: r.digest,
      charge,
      state: "预留中",
    };
    calls.unshift(call);
    return { id: call.id };
  }
  ensure(op === "model-close", "操作不存在", 404);
  const c = calls.find((c) => c.id === b.id && c.by === a.id);
  ensure(c && c.state === "预留中", "没有对应预留", 409);
  if (!b.usage) c.state = "结果未知";
  else {
    c.input = b.usage.input;
    c.output = b.usage.output;
    c.charge = b.usage.input + b.usage.output;
    c.state =
      b.blocked ||
      !live(d, a, c.task, now) ||
      r?.digest !== c.route ||
      r.pausedBy
        ? "已拦截"
        : "已结算";
  }
  return {
    id: c.id,
    state: c.state,
    charge: c.charge,
    allow: c.state === "已结算",
  };
}
export const statusInput = modelInput.pick({ task: true, requestKey: true });
const lookup = invocation.omit({ alias: true, prompt: true, maxOutput: true });
export async function modelStatus(db: Store, a: Actor, raw: unknown) {
  allow(a, "runtime");
  const b = lookup.parse(raw);
  ensure(a.bound === b.deployment, "部署不匹配", 403);
  const d = (await db.read(a.scope)).deployments.find(
    (d) => d.id === b.deployment,
  );
  const t = d?.tasks.find((t) => t.id === b.task);
  ensure(
    t &&
      t.by === a.id &&
      t.worker === a.work &&
      t.digest === b.manifest &&
      t.tenant === b.tenant &&
      t.subject === b.subject,
    "任务不匹配",
    403,
  );
  const request = hash([a.scope, b.deployment, b.requestKey]);
  const c = d?.modelCalls?.find(
    (c) => c.task === b.task && c.by === a.id && c.request === request,
  );
  ensure(c, "未找到调用记录", 404);
  return { id: c.id, state: c.state, charge: c.charge, at: c.at };
}
function sensitive(value: string) {
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-|AIza|AKIA)[\w-]{12,}|\bbearer\s+\S{8,}|\b(?:password|api[_-]?key|secret)\s*["']?\s*[:=]\s*\S+|[\w.+-]{1,64}@[\w.-]{1,255}\.[a-z]{2,}/i.test(
    value.normalize("NFKC"),
  );
}
export async function invoke(
  db: Store,
  a: Actor,
  raw: unknown,
  list: Provider[],
  demo: boolean,
  transport = fetch,
) {
  allow(a, "runtime");
  const { prompt, requestKey, ...b } = invocation.parse(raw);
  ensure(a.bound === b.deployment, "部署不匹配", 403);
  const d = (await db.read(a.scope)).deployments.find(
    (v) => v.id === b.deployment,
  );
  const route = d?.modelRoute;
  const p = available(list, a.scope, b.deployment, demo).find(
    (v) => v.id === route?.provider,
  );
  ensure(p && route, "未配置模型路由", 403);
  const bytes = Buffer.byteLength(prompt);
  const request = hash([a.scope, b.deployment, requestKey]);
  const hold = await db.execute(a, "model:" + request, "model-hold", {
    ...b,
    request,
    bytes,
    route: route.digest,
    target: hash(target(p)),
    sensitive: sensitive(prompt),
  });
  const id = hold.result.id;
  let answer: Awaited<ReturnType<typeof complete>> | undefined;
  try {
    answer = demo
      ? { text: "离线模拟", input: bytes, output: 1 }
      : await complete(p, prompt, b.maxOutput, transport);
  } catch {
    // A transport failure does not prove that the provider did not bill.
  }
  const excess =
    !!answer && (answer.input > bytes + 128 || answer.output > b.maxOutput);
  const usage =
    answer && !excess
      ? { input: answer.input, output: answer.output }
      : undefined;
  const result = await db.execute(a, randomUUID(), "model-close", {
    deployment: b.deployment,
    id,
    usage,
    blocked:
      excess ||
      (!!answer &&
        (sensitive(answer.text) || (!demo && answer.text.includes(p.key)))),
  });
  ensure(
    usage && answer && result.result.state === "已结算",
    usage ? "输出已拦截" : "模型调用结果未知，禁止自动重试",
    usage ? 403 : 502,
  );
  return { id, alias: b.alias, text: answer.text, usage, untrusted: true };
}
