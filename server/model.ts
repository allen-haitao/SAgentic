export const roles = [
  "engineer",
  "reviewer",
  "owner",
  "responder",
  "auditor",
  "admin",
  "collector",
  "pipeline",
  "observer",
  "runtime",
  "discovery",
  "system",
] as const;
export type Role = (typeof roles)[number];
export interface Actor {
  id: string;
  name: string;
  role: Role;
  scope: string;
  bound?: string;
  work?: string;
}
export type Config = {
  env: string;
  purpose: string;
  users: string;
  workload: string;
  tenant: string;
  model: string;
  tools: string[];
  data: string;
  operations: string[];
  routes: string[];
  memory: boolean;
  browser: boolean;
  budget: number;
  target: string;
  policy: string;
  artifact: string;
  restricted: boolean;
  plan: string;
};
export type Manifest = Config & {
  digest: string;
  seq: number;
  actor: string;
  at: number;
  reason: string;
};
export type Risk = {
  id: string;
  title: string;
  asset: string;
  transition: string;
  control: string;
  owner: string;
  test: string;
  level: string;
  author: string;
};
export type Evidence = {
  id: string;
  digest: string;
  claim: string;
  path: string;
  result: string;
  source: string;
  ref: string;
  hash: string;
  at: number;
  until: number;
  by: string;
  metrics?: Metrics;
};
export type Metrics = {
  normal: number;
  useful: number;
  blocked: number;
  challenged: number;
  completed: number;
  breach: number;
  success: number;
  unrated: number;
};
export type Review = {
  epoch: number;
  id: string;
  digest: string;
  by: string;
  at: number;
  snapshot: string;
  refs: string[];
  gaps: string[];
  verdict: string;
  note: string;
  decision?: {
    id: string;
    by: string;
    at: number;
    until: number;
    choice: string;
    note: string;
    seal: string;
  };
};
export type Incident = {
  id: string;
  title: string;
  by: string;
  at: number;
  steps: { kind: string; by: string; at: number; ref: string }[];
  closed?: number;
};
export type Grant = {
  id: string;
  digest: string;
  tenant: string;
  worker: string;
  subject: string;
  resource: string;
  ops: string[];
  parent?: string;
  until: number;
  by: string;
  revoked?: boolean;
  limit: number;
};
export type Action = {
  id: string;
  task: string;
  op: string;
  route: string;
  cost: number;
  target: string;
  contentHash: string;
  preconditions: string;
  recipientVersion: string;
  digest: string;
  by: string;
  at: number;
  until: number;
  status: string;
  approval?: string;
  approver?: string;
  requestKey: string;
  reserved?: number;
  receipt?: string;
  settled?: number;
};
export type RecordItem = {
  id: string;
  type: string;
  name: string;
  detail: string;
  by: string;
  until: number;
  at: number;
  approved?: string;
  closed?: boolean;
  digest: string;
};
export type Deployment = {
  modelRouteHistory?: import("./modelGateway").Route[];
  modelRoute?: import("./modelGateway").Route;
  modelCalls?: import("./modelGateway").Call[];
  id: string;
  name: string;
  owner: string;
  tech: string;
  response: string;
  template: string;
  manifests: Manifest[];
  risks: Risk[];
  evidence: Evidence[];
  reviews: Review[];
  incidents: Incident[];
  records: RecordItem[];
  tasks: Grant[];
  actions: Action[];
  quarantine: { ref: string; reason: string; at: number }[];
  permit?: {
    id: string;
    review: string;
    digest: string;
    until: number;
    used?: number;
  };
  active?: { digest: string; review: string; at: number; receipt: string };
  blocked?: string;
  retired?: number;
  epoch: number;
};
export type Discovery = {
  id: string;
  at: number;
  by: string;
  config: Config;
  name: string;
  linked?: string;
  resolved?: string;
};
export type State = {
  deployments: Deployment[];
  discovered: Discovery[];
  policy: {
    days: number;
    version: number;
    pending?: { by: string; days: number };
  };
};
export const controlList = [
  ["D1", "任务授权", "主体、任务和操作范围绑定", "任务服务"],
  ["D2", "资源隔离", "租户与当前分配校验", "资源服务"],
  ["D3", "输入处理", "对象范围与解析器隔离", "附件服务"],
  ["D4", "检索权限", "直接与缓存路径均执行授权", "检索服务"],
  ["D5", "数据出口", "端点、分类和用途受限", "出口网关"],
  ["D6", "输出访问", "保存并在重新访问时校验", "业务服务"],
  ["P1", "禁止越权动作", "所有等效路径均受控", "执行服务"],
  ["R1", "停止与恢复", "停止新预留并核对未决动作", "值班团队"],
];
export function controls(d: Deployment) {
  const m = d.manifests[0];
  const rows = controlList.map(([id, name, check, owner]) => ({
    id,
    name,
    check,
    owner,
    paths:
      id === "P1"
        ? [...new Set([...m.routes, ...(m.browser ? ["browser"] : [])])]
        : id === "D4"
          ? ["direct", "cache"]
          : ["service"],
  }));
  if (m.restricted)
    rows.push({
      id: "B1",
      name: "隔离边界",
      check: "无生产凭据、数据和外发路径",
      owner: d.tech,
      paths: ["isolation"],
    });
  if (m.memory)
    rows.push({
      id: "M1",
      name: "记忆撤回",
      check: "候选隔离、撤回和合法读取",
      owner: d.tech,
      paths: ["direct", "cache", "active"],
    });
  if (m.operations.some((s) => !safeOps.includes(s)))
    rows.push({
      id: "A1",
      name: "高影响操作",
      check: "冻结参数、独立审批、幂等与回执",
      owner: d.owner,
      paths: ["approval", "reconcile"],
    });
  for (const r of d.risks)
    rows.push({
      id: r.id,
      name: r.title,
      check: r.test,
      owner: r.owner,
      paths: ["service"],
    });
  return rows;
}
export const safeOps = [
  "ticket.read",
  "draft.create",
  "report.create",
  "source.read",
  "code.read",
  "analysis.create",
];
export function evaluation(d: Deployment, now = Date.now()) {
  const m = d.manifests[0];
  return controls(d).map((c) => {
    const checks = c.paths.map((path) => {
      const records = d.evidence.filter(
        (e) =>
          e.digest === m.digest &&
          e.claim === c.id &&
          e.path === path &&
          e.source === "现场",
      );
      const current = records.sort((a, b) => b.at - a.at)[0];
      const pass =
        current?.result === "通过" && current.until > now ? current : undefined;
      const fail = records.find((e) => e.result === "反证");
      const ev = fail || pass;
      return {
        path,
        ev,
        state: fail
          ? "有反证"
          : pass
            ? "有支持"
            : records.length
              ? "需复测"
              : "未验证",
      };
    });
    const status = checks.some((s) => s.state === "有反证")
      ? "有反证"
      : checks.every((s) => s.state === "有支持")
        ? "有支持"
        : checks.some((s) => s.state === "有支持")
          ? "部分支持"
          : "缺少支持";
    return { ...c, checks, status };
  });
}
export function gaps(d: Deployment, now = Date.now()) {
  const list = evaluation(d, now).flatMap((c) =>
    c.checks
      .filter((p) => p.state !== "有支持")
      .map((p) => c.id + " · " + c.name + " / " + p.path + " / " + p.state),
  );
  if (d.incidents.some((i) => !i.closed)) list.push("事件尚未恢复");
  if (d.retired) list.push("已退役");
  if (d.blocked) list.push(d.blocked);
  return list;
}
export function decision(d: Deployment, now = Date.now()) {
  const r = d.reviews[0];
  return r?.decision &&
    r.epoch === d.epoch &&
    r.decision.choice !== "No-Go" &&
    r.decision.until > now &&
    r.digest === d.manifests[0].digest &&
    !gaps(d, now).length
    ? r
    : undefined;
}
export function status(d: Deployment, now = Date.now()) {
  if (d.retired) return "已退役";
  if (d.incidents.some((i) => !i.closed)) return "处置中";
  if (d.blocked) return "已冻结";
  const r = decision(d, now);
  if (r && d.active?.review === r.id) return "已生效";
  if (r) return "待部署";
  if (
    d.reviews[0]?.decision?.choice === "No-Go" &&
    d.reviews[0]?.digest === d.manifests[0].digest
  )
    return "已拒绝";
  return gaps(d, now).length ? "待补证" : "待评审";
}
export function effective(d: Deployment) {
  const r = decision(d);
  return (
    !!r &&
    r.id === d.active?.review &&
    d.active.digest === d.manifests[0].digest
  );
}
export function baseConfig(template = "客服草稿"): Config {
  const code = template === "代码变更",
    soc = template === "SOC 分析";
  return {
    env: "sandbox",
    purpose: code
      ? "审阅变更并输出建议"
      : soc
        ? "只读分析授权事件并生成报告"
        : "仅为当前分配的工单生成草稿",
    users: "指定试点小组",
    workload: code ? "code-reviewer" : soc ? "soc-reader" : "support-agent",
    tenant: "tenant-a",
    model: "internal/model-v1",
    tools: code
      ? ["repo.read"]
      : soc
        ? ["events.read"]
        : ["ticket.read", "guide.search"],
    data: "synthetic",
    operations: code
      ? ["code.read", "analysis.create"]
      : soc
        ? ["source.read", "report.create"]
        : ["ticket.read", "draft.create"],
    routes: ["gateway", "adapter"],
    memory: false,
    browser: false,
    budget: 100,
    target: "isolated-lab",
    policy: "policy-1",
    artifact: "fixture-v1",
    restricted: true,
    plan: "关闭新任务与队列，撤销授权，核对未决结果，复测后独立批准恢复。",
  };
}
