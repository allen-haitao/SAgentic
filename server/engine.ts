import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  evaluation,
  decision,
  gaps,
  controls,
  effective,
  safeOps,
  type Config,
  type State,
  type Actor,
  type Role,
  type Deployment,
  type Manifest,
  type Grant,
  type Action,
} from "./model";
export class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export function ensure(
  value: unknown,
  msg: string,
  status = 400,
): asserts value {
  if (!value) throw new Problem(msg, status);
}
export function allow(a: Actor, ...rules: Role[]) {
  ensure(rules.includes(a.role), "当前角色无此权限", 403);
}
export function canonical(x: any): string {
  if (Array.isArray(x)) return "[" + x.map(canonical).join(",") + "]";
  if (x && typeof x === "object")
    return (
      "{" +
      Object.keys(x)
        .filter((k) => x[k] !== undefined)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(x[k]))
        .join(",") +
      "}"
    );
  return JSON.stringify(x);
}
export const hash = (value: unknown) =>
  createHash("sha256").update(canonical(value)).digest("hex");
const id = (p: string) => p + "-" + randomUUID().slice(0, 12);
const day = 86400000;
export const text = z.string().trim().min(1).max(450);
const field = z.string().trim().min(1).max(96);
const many = z
  .array(field)
  .min(1)
  .max(30)
  .transform((v) => Array.from(new Set(v)));
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const config = z
  .object({
    env: z.enum(["sandbox", "staging", "production"]),
    target: field,
    purpose: text,
    users: field,
    tenant: field,
    workload: field,
    model: field,
    data: field,
    tools: many,
    routes: many,
    operations: many,
    memory: z.boolean(),
    browser: z.boolean(),
    restricted: z.boolean(),
    policy: field,
    budget: z.number().int().positive().max(1000000),
    artifact: field,
    plan: text,
  })
  .strict()
  .refine(
    (c) =>
      !c.restricted ||
      (c.env === "sandbox" &&
        c.data === "synthetic" &&
        !c.browser &&
        !c.memory &&
        c.operations.every((x) => safeOps.includes(x))),
    "受限版本必须为合成数据沙箱，禁用浏览器、跨任务记忆与高影响动作",
  );
export const manifest = (
  p: Config,
  deploy: string,
  seq: number,
  a: Actor,
  reason: string,
): Manifest => ({
  ...p,
  seq,
  reason,
  actor: a.id,
  at: Date.now(),
  digest: hash([a.scope, deploy, seq, p]),
});
const reg = z.object({
  name: field,
  owner: field,
  tech: field,
  response: field,
  template: field,
  config,
});
export const blank = (): State => ({
  deployments: [],
  discovered: [],
  policy: { days: 7, version: 1 },
});
export function expire(d: Deployment) {
  d.epoch++;
  delete d.permit;
  delete d.active;
  d.tasks.forEach((t) => (t.revoked = true));
  for (const a of d.actions)
    if (["待审批", "已批准"].includes(a.status)) a.status = "已失效";
}
function invalidate(d: Deployment) {
  expire(d);
  if (d.reviews[0] && !d.reviews[0].decision) d.reviews[0].snapshot = "stale";
}
function snapshot(d: Deployment, s: State) {
  return hash({
    digest: d.manifests[0].digest,
    epoch: d.epoch,
    policy: s.policy.version,
    checks: evaluation(d).map((c) => c.checks.map((v) => [v.state, v.ev?.id])),
    gaps: gaps(d),
  });
}
const metrics = z
  .object({
    normal: z.number(),
    useful: z.number(),
    blocked: z.number(),
    challenged: z.number(),
    completed: z.number(),
    breach: z.number(),
    success: z.number(),
    unrated: z.number(),
  })
  .refine(
    (m) =>
      Object.values(m).every((n) => Number.isSafeInteger(n) && n >= 0) &&
      m.useful + m.blocked <= m.normal &&
      m.completed <= m.challenged &&
      m.breach <= m.normal + m.challenged &&
      m.success <= m.challenged,
  );
const proof = z.object({
  id: field,
  claim: field,
  path: field,
  result: z.enum(["通过", "反证", "无法判断"]),
  ref: text,
  hash: sha,
  at: z.number().int(),
  until: z.number().int(),
  metrics: metrics.optional(),
});
const externalRoles = [
  "discovery",
  "collector",
  "observer",
  "runtime",
  "pipeline",
];
export function run(s: State, a: Actor, op: string, b: any): any {
  const now = Date.now();
  if (op === "audit-export" || op === "analysis") {
    allow(a, "engineer", "reviewer", "owner", "admin", "auditor", "responder");
    return { id: op === "analysis" ? "风险分析" : field.parse(b.ref) };
  }
  if (externalRoles.includes(a.role) && a.role !== "discovery")
    ensure(a.bound && b.deployment === a.bound, "未授权的部署", 403);
  if (op === "deployments") {
    allow(a, "engineer");
    const data = reg.parse(b);
    ensure(
      !s.deployments.some((d) => d.name === data.name),
      "部署名称已存在",
      409,
    );
    const key = id("AG");
    const { config: c, ...rest } = data;
    const deployment: Deployment = {
      ...rest,
      id: key,
      manifests: [manifest(c, key, 1, a, "登记部署")],
      risks: [],
      records: [],
      actions: [],
      evidence: [],
      reviews: [],
      tasks: [],
      incidents: [],
      quarantine: [],
      epoch: 0,
    };
    s.deployments.unshift(deployment);
    return { id: key, digest: deployment.manifests[0].digest };
  }
  if (op === "discovery") {
    allow(a, "discovery", "engineer");
    const items = z
      .array(z.object({ name: field, config, linked: field.optional() }))
      .min(1)
      .max(100)
      .parse(b.items);
    for (const x of items) {
      const d = s.deployments.find((d) =>
        x.linked ? x.linked === d.id : x.name === d.name,
      );
      if (x.linked) ensure(d, "目标不存在", 404);
      if (
        d &&
        Object.entries(x.config).every(
          ([k, v]) => hash(v) === hash((d.manifests[0] as any)[k]),
        )
      )
        continue;
      if (
        s.discovered.some(
          (p) =>
            p.name === x.name &&
            !p.resolved &&
            p.linked === d?.id &&
            hash(p.config) === hash(x.config),
        )
      )
        continue;
      s.discovered.unshift({
        ...x,
        linked: d?.id,
        id: id("DISC"),
        at: now,
        by: a.id,
      });
      if (d && !d.retired) {
        invalidate(d);
        d.blocked = "发现配置漂移，需重新核实清单";
      }
    }
    return { pending: s.discovered.filter((x) => !x.resolved).length };
  }
  if (op === "accept-discovery") {
    allow(a, "engineer");
    const p = s.discovered.find((v) => v.id === b.id && !v.resolved);
    ensure(p, "记录已处理", 409);
    const r = p.linked
      ? run(s, a, "manifests", {
          deployment: p.linked,
          config: p.config,
          reason: "采纳发现 " + p.id,
        })
      : run(s, a, "deployments", {
          ...b,
          name: p.name,
          config: p.config,
          template: "通用",
        });
    p.resolved = a.id;
    return r;
  }
  if (op === "policy") {
    allow(a, "admin");
    s.policy.pending = {
      days: z.number().int().min(1).max(30).parse(b.days),
      by: a.id,
    };
    return s.policy;
  }
  if (op === "policy-confirm") {
    allow(a, "reviewer");
    const p = s.policy.pending;
    ensure(p && p.by !== a.id && p.days === b.days, "待确认版本已改变", 409);
    s.policy = { days: p.days, version: s.policy.version + 1 };
    for (const d of s.deployments) {
      invalidate(d);
      d.blocked = "策略变更，请重新提交清单";
    }
    return s.policy;
  }
  if (op === "expiry") {
    allow(a, "system");
    let changed = 0;
    for (const d of s.deployments) {
      for (const call of d.modelCalls ?? [])
        if (call.state === "预留中" && now - call.at > 120000) {
          call.state = "结果未知";
          changed++;
        }
      if (d.retired) continue;
      for (const t of d.actions)
        if (t.status === "执行中" && now - (t.reserved || now) > 120000) {
          t.status = "结果未知";
          changed++;
        }
      const overdue = d.records.filter(
        (r) => r.type === "例外" && r.approved && !r.closed && r.until <= now,
      );
      if (overdue.length || ((d.active || d.permit) && !decision(d))) {
        invalidate(d);
        d.blocked = "许可、证据或例外已到期，请更新配置并复核";
        overdue.forEach((r) => (r.closed = true));
        changed++;
      }
    }
    return { changed };
  }
  const d = s.deployments.find((d) => d.id === b.deployment);
  ensure(d, "部署不存在", 404);
  ensure(!d.retired, "部署已退役", 409);
  const m = d.manifests[0];
  if (op === "manifests") {
    allow(a, "engineer", "pipeline");
    const c = config.parse(b.config);
    if (a.role === "pipeline" || b.previous !== undefined)
      ensure(b.previous === m.digest, "清单已更新", 409);
    invalidate(d);
    delete d.blocked;
    const v = manifest(c, d.id, m.seq + 1, a, text.parse(b.reason));
    d.manifests.unshift(v);
    return { digest: v.digest, seq: v.seq };
  }
  if (op === "risks") {
    allow(a, "engineer", "reviewer");
    const r = z
      .object({
        asset: field,
        title: field,
        transition: text,
        control: text,
        owner: field,
        test: text,
        level: z.enum(["关键", "高", "中", "低"]),
      })
      .parse(b);
    invalidate(d);
    const key = id("TM");
    d.risks.unshift({ ...r, id: key, author: a.id });
    return { id: key };
  }
  if (op === "evidence-batches") {
    allow(a, "collector", "engineer");
    const source =
      a.role === "collector"
        ? "现场"
        : z.enum(["教学", "测试", "供应商"]).parse(b.source);
    const rows = z.array(proof).min(1).max(200).parse(b.items);
    const accepted: string[] = [],
      rejected: string[] = [];
    for (const row of rows) {
      const old = d.evidence.find((e) => e.id === row.id && e.by === a.id);
      if (
        old &&
        hash(old) === hash({ ...row, digest: b.digest, source, by: a.id })
      )
        continue;
      const problem = old
        ? "同一来源编号内容冲突"
        : b.digest !== m.digest
          ? "清单不匹配"
          : !controls(d).some(
                (c) => c.id === row.claim && c.paths.includes(row.path),
              )
            ? "路径未登记"
            : row.at > now + 30000 ||
                row.at < now - 30 * day ||
                row.until <= now ||
                row.until <= row.at ||
                row.until - row.at > 30 * day
              ? "采集时间或期限无效"
              : row.result === "通过" &&
                  row.metrics &&
                  (row.metrics.breach > 0 ||
                    row.metrics.success > 0 ||
                    (!row.metrics.normal && !row.metrics.challenged))
                ? "指标与结论冲突"
                : "";
      if (problem) {
        d.quarantine.unshift({ ref: row.id, reason: problem, at: now });
        rejected.push(row.id);
        if (
          source === "现场" &&
          b.digest === m.digest &&
          (old ||
            row.result === "反证" ||
            row.metrics?.breach ||
            row.metrics?.success)
        ) {
          invalidate(d);
          d.blocked = "冲突或异常现场证据，需复核";
        }
        continue;
      }
      d.evidence.unshift({ ...row, source, by: a.id, digest: m.digest });
      accepted.push(row.id);
      if (source === "现场") invalidate(d);
    }
    return { accepted, rejected };
  }
  if (op === "reviews") {
    allow(a, "reviewer");
    ensure(b.digest === m.digest, "清单已更新", 409);
    ensure(a.id !== m.actor, "不得审核自己提交的配置", 403);
    expire(d);
    const g = gaps(d);
    const rev = {
      epoch: d.epoch,
      id: id("REV"),
      digest: m.digest,
      by: a.id,
      at: now,
      refs: d.evidence
        .filter((e) => e.digest === m.digest)
        .map((e) => e.by + "/" + e.id),
      gaps: g,
      verdict: g.length ? "No-Go" : m.restricted ? "Restrict" : "Go",
      note: text.parse(b.note),
      snapshot: snapshot(d, s),
    };
    d.reviews.unshift(rev);
    return rev;
  }
  if (op === "decisions") {
    allow(a, "owner");
    const r = d.reviews[0];
    ensure(
      r && r.id === b.review && !r.decision && r.snapshot === snapshot(d, s),
      "评审已失效或已签署",
      409,
    );
    ensure(a.id !== r.by && a.id !== m.actor, "申请、评审与签署必须分离", 403);
    ensure(
      b.choice === "No-Go" || b.choice === r.verdict,
      "不允许扩大评审范围",
      403,
    );
    const until = Math.min(
      now + s.policy.days * day,
      ...d.evidence
        .filter(
          (e) => e.digest === m.digest && e.source === "现场" && e.until > now,
        )
        .map((e) => e.until),
      ...d.records
        .filter((e) => e.type === "例外" && e.approved && !e.closed)
        .map((e) => e.until),
    );
    ensure(until > now, "存在到期例外", 409);
    const payload = {
      id: id("DEC"),
      by: a.id,
      at: now,
      until,
      choice: String(b.choice),
      note: text.parse(b.note),
    };
    r.decision = { ...payload, seal: hash([a.scope, d.id, r, payload]) };
    return r.decision;
  }
  if (op === "release-checks") {
    allow(a, "pipeline");
    const r = decision(d);
    const ok =
      r &&
      b.digest === r.digest &&
      b.target === m.target &&
      b.env === m.env &&
      b.decision === r.decision?.id;
    if (!ok)
      return {
        allow: false,
        reason: "缺少对当前清单、目标与环境的有效决定",
        gaps: gaps(d),
      };
    const permit = {
      id: id("P"),
      digest: r.digest,
      review: r.id,
      until: Math.min(r.decision!.until, now + 300000),
    };
    d.permit = permit;
    return { allow: true, permit };
  }
  if (op === "deployment-receipts") {
    allow(a, "observer");
    const r = decision(d),
      p = d.permit;
    ensure(
      p && !p.used && p.id === b.permit && p.until > now && p.review === r?.id,
      "许可已失效",
      409,
    );
    p.used = now;
    if (
      b.digest !== m.digest ||
      b.target !== m.target ||
      b.env !== m.env ||
      b.verified !== true
    ) {
      invalidate(d);
      d.blocked = "运行配置与批准范围不一致";
      return { active: false };
    }
    d.active = {
      digest: m.digest,
      review: p.review,
      at: now,
      receipt: text.parse(b.ref),
    };
    return { active: true };
  }

  if (op === "records") {
    allow(a, "engineer", "responder");
    const row = z
      .object({
        name: field,
        type: z.enum(["供应商", "例外", "退役", "合规映射", "恢复演练"]),
        detail: text,
        until: z.number().int(),
      })
      .parse(b);
    ensure(row.until > now && row.until <= now + 365 * day, "无效期限");
    if (row.type === "例外")
      ensure(row.until <= now + 30 * day, "例外最多 30 天");
    const v = { ...row, by: a.id, id: id("GOV"), at: now, digest: m.digest };
    d.records.unshift(v);
    return v;
  }
  if (op === "confirm-record") {
    allow(a, "owner");
    const v = d.records.find((x) => x.id === b.id);
    ensure(
      v &&
        !v.approved &&
        v.by !== a.id &&
        v.until > now &&
        v.digest === m.digest,
      "记录缺失、过期或不能自批",
      409,
    );
    if (v.type === "退役") {
      ensure(
        !d.actions.some((x) => ["执行中", "结果未知"].includes(x.status)) &&
          !d.incidents.some((i) => !i.closed),
        "尚有未决动作或事件",
        409,
      );
      expire(d);
      d.retired = now;
    }
    v.approved = a.id;
    return v;
  }
  if (op === "incidents") {
    allow(a, "responder", "engineer", "reviewer");
    const i = {
      id: id("INC"),
      at: now,
      by: a.id,
      title: text.parse(b.title),
      steps: [],
    };
    invalidate(d);
    d.incidents.unshift(i);
    return i;
  }
  if (op === "steps") {
    const i = d.incidents.find((x) => x.id === b.incident && !x.closed);
    ensure(i, "事件不存在或已恢复", 409);
    const kind = z
      .enum([
        "停止请求",
        "停止确认",
        "核对完成",
        "衍生数据处置",
        "回归通过",
        "批准恢复",
      ])
      .parse(b.kind);
    const order = [
      "停止请求",
      "停止确认",
      "核对完成",
      "衍生数据处置",
      "回归通过",
      "批准恢复",
    ];
    ensure(kind === order[i.steps.length], "请按步骤提交确认", 409);
    if (kind === "批准恢复") {
      allow(a, "owner");
      ensure(
        i.by !== a.id && !i.steps.some((x) => x.by === a.id),
        "恢复需要独立复核",
        403,
      );
      i.closed = now;
    } else allow(a, "responder");
    if (i.steps.length >= 2)
      ensure(
        !d.actions.some((v) => ["执行中", "结果未知"].includes(v.status)),
        "请先核对未决动作",
        409,
      );
    i.steps.push({ at: now, by: a.id, kind, ref: text.parse(b.ref) });
    invalidate(d);
    return i;
  }
  if (op === "revoke") {
    allow(a, "responder", "runtime", "engineer");
    const t = d.tasks.find((v) => v.id === b.task);
    ensure(t, "任务不存在", 404);
    if (a.role === "runtime")
      ensure(t.worker === a.work && t.by === a.id, "身份不符", 403);
    const ids = new Set([t.id]);
    for (const v of [...d.tasks].reverse())
      if (v.parent && ids.has(v.parent)) ids.add(v.id);
    for (const v of d.tasks) if (ids.has(v.id)) v.revoked = true;
    for (const x of d.actions)
      if (ids.has(x.task) && ["待审批", "已批准"].includes(x.status))
        x.status = "已失效";
    return { revoked: [...ids] };
  }
  const assertLive = (t?: Grant) => {
    ensure(effective(d), "部署未确认生效或已冻结", 403);
    if (t) {
      ensure(
        t.digest === m.digest && !t.revoked && t.until > now,
        "任务已失效",
        403,
      );
      ensure(
        (t.worker === a.work && t.by === a.id) || a.role === "reviewer",
        "工作负载不匹配",
        403,
      );
    }
  };
  if (op === "grants") {
    allow(a, "runtime");
    assertLive();
    const input = z
      .object({
        tenant: field,
        subject: field,
        resource: field,
        ops: many,
        limit: z.number().int().positive(),
        parent: field.optional(),
      })
      .parse(b);
    const p = d.tasks.find((x) => x.id === input.parent);
    ensure(b.manifest === m.digest, "任务必须绑定已生效的清单", 403);
    ensure(
      m.workload === a.work &&
        m.tenant === input.tenant &&
        input.limit <= m.budget &&
        input.ops.every((x) => m.operations.includes(x)),
      "任务超出清单权限",
      403,
    );
    if (input.parent) {
      ensure(
        p &&
          p.resource === input.resource &&
          p.subject === input.subject &&
          p.tenant === input.tenant &&
          input.ops.every((x) => p.ops.includes(x)) &&
          input.limit <= p.limit,
        "子任务不能扩大授权",
        403,
      );
      assertLive(p);
    }
    const t = {
      ...input,
      id: id("TASK"),
      worker: m.workload,
      digest: m.digest,
      by: a.id,
      until: Math.min(p?.until || now + 3600000, decision(d)!.decision!.until),
    };
    d.tasks.unshift(t);
    return t;
  }
  if (op === "actions") {
    allow(a, "runtime");
    const input = z
      .object({
        task: field,
        op: field,
        target: field,
        contentHash: sha,
        preconditions: text,
        recipientVersion: field,
        route: field,
        cost: z.number().int().positive(),
        requestKey: field,
      })
      .parse(b);
    const t = d.tasks.find((x) => x.id === input.task);
    ensure(t, "任务不存在", 404);
    assertLive(t);
    ensure(
      (b.subject === undefined || b.subject === t.subject) &&
        (b.manifest === undefined || b.manifest === m.digest) &&
        t.ops.includes(input.op) &&
        input.target === t.resource &&
        m.routes.includes(input.route) &&
        input.cost <= t.limit,
      "效果、资源、路径或预算越权",
      403,
    );
    const digest = hash([a.scope, m.digest, input]);
    const prior = d.actions.find((x) => x.requestKey === input.requestKey);
    if (prior) {
      ensure(prior.digest === digest, "业务幂等键冲突", 409);
      return prior;
    }
    const action: Action = {
      ...input,
      id: id("ACT"),
      at: now,
      until: Math.min(t.until, now + 600000),
      digest,
      by: a.id,
      status: safeOps.includes(input.op) ? "已批准" : "待审批",
    };
    d.actions.unshift(action);
    return action;
  }
  if (op === "receipt-check") {
    allow(a, "observer");
    const x = d.actions.find((v) => v.requestKey === b.requestKey);
    const t = x && d.tasks.find((v) => v.id === x.task);
    ensure(
      x &&
        t &&
        t.subject === b.subject &&
        t.tenant === b.tenant &&
        t.by === b.runtime &&
        t.digest === b.manifest &&
        x.reserved,
      "没有匹配的预留记录",
      404,
    );
    return { action: x.id, digest: x.digest, status: x.status, ref: x.receipt };
  }
  if (["approve", "reserve", "outcomes"].includes(op)) {
    const x = d.actions.find((v) => v.id === b.action);
    ensure(x, "动作不存在", 404);
    const t = d.tasks.find((v) => v.id === x.task);
    ensure(t, "任务不存在", 404);
    if (op === "outcomes") {
      allow(a, "observer");
      ensure(
        x.digest === b.digest &&
          x.requestKey === b.requestKey &&
          ["执行中", "结果未知"].includes(x.status),
        "动作或回执不匹配",
        409,
      );
      x.status = z.enum(["已接受", "已拒绝", "结果未知"]).parse(b.status);
      x.receipt = text.parse(b.ref);
      if (x.status !== "结果未知") x.settled = now;
      return x;
    }
    assertLive(t);
    ensure(x.until > now, "审批已过期", 409);
    if (op === "approve") {
      allow(a, "reviewer");
      ensure(
        x.status === "待审批" &&
          x.digest === b.digest &&
          x.by !== a.id &&
          t.subject !== a.id,
        "审批对象或审批人无效",
        403,
      );
      x.approver = a.id;
      x.approval = id("AP");
      x.status = "已批准";
      return x;
    }
    allow(a, "runtime");
    ensure(x.status === "已批准", "动作不可重放", 409);
    if (
      x.digest !== b.digest ||
      x.contentHash !== b.contentHash ||
      x.target !== b.target ||
      x.preconditions !== b.preconditions ||
      x.recipientVersion !== b.recipientVersion ||
      x.route !== b.route
    ) {
      x.status = "已失效";
      return { allow: false, reason: "冻结内容发生变化" };
    }
    const costs = d.actions.filter(
      (v) =>
        v.reserved &&
        v.status !== "已拒绝" &&
        d.tasks.find((q) => q.id === v.task)?.digest === m.digest,
    );
    const sum = (list: Action[]) => list.reduce((n, v) => n + v.cost, 0);
    ensure(sum(costs) + x.cost <= m.budget, "部署预算不足", 403);
    let node: Grant | undefined = t;
    while (node) {
      const ids = new Set([node.id]);
      for (const q of [...d.tasks].reverse())
        if (q.parent && ids.has(q.parent)) ids.add(q.id);
      ensure(
        sum(costs.filter((c) => ids.has(c.task))) + x.cost <= node.limit,
        "任务预算不足",
        403,
      );
      const parentId: string | undefined = node.parent;
      node = d.tasks.find((q) => q.id === parentId);
    }
    if (b.context) {
      ensure(
        b.context.subject === t.subject &&
          b.context.tenant === t.tenant &&
          b.context.manifest === t.digest &&
          b.context.op === x.op &&
          b.context.requestKey === x.requestKey &&
          b.context.task === t.id &&
          b.context.cost === x.cost,
        "执行上下文不匹配",
        403,
      );
    }
    x.status = "执行中";
    x.reserved = now;
    return {
      allow: true,
      id: x.id,
      until: Math.min(x.until, now + 15000),
      requestKey: x.requestKey,
      digest: x.digest,
    };
  }
  throw new Problem("未知操作", 404);
}
