"use client";
import { IdentityPanel } from "./identity";
import labs from "../server/labs.json";
import React, { useState, useEffect, useRef } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Boxes,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  CloudCog,
  Database,
  FileCheck2,
  FileDown,
  Filter,
  Fingerprint,
  FolderKanban,
  GitBranch,
  Globe,
  History,
  Layers,
  LayoutDashboard,
  ListChecks,
  LockKeyhole,
  LogOut,
  Menu,
  Network,
  Plus,
  Radio,
  RefreshCw,
  ScanSearch,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  UserRound,
  Webhook,
  X,
  Zap,
} from "lucide-react";
import {
  controls,
  decision,
  evaluation,
  gaps,
  status,
  safeOps,
  type Actor,
  type Deployment,
  type State,
  type Action,
  type Manifest,
} from "../server/model";
import { ConfigForm, Form, team, type Field } from "./forms";
type Data = State & {
  modelTargets: Array<{
    deployment: string;
    id: string;
    origin: string;
    kind: string;
    model: string;
  }>;
  version: number;
  head: string;
  journal: any[];
};
const pages = [
  "安全工作台",
  "部署清单",
  "任务与权限",
  "风险与控制",
  "测试与证据",
  "发布评审",
  "运行与审批",
  "事件与恢复",
  "自动发现",
  "治理中心",
  "审计日志",
];
const icons = [
  LayoutDashboard,
  Boxes,
  Network,
  ShieldAlert,
  FileCheck2,
  ClipboardCheck,
  Activity,
  Radio,
  ScanSearch,
  Settings2,
  History,
];
const names: Record<string, string> = {
  engineer: "工程负责人",
  owner: "发布负责人",
  reviewer: "安全评审员",
  responder: "应急响应员",
  auditor: "审计员",
  admin: "系统管理员",
};
const env: Record<string, string> = {
  sandbox: "隔离沙箱",
  staging: "预发布",
  production: "生产",
};
const labels: Record<string, string> = {
  deployments: "登记部署",
  manifests: "清单更新",
  discovery: "资产发现",
  "accept-discovery": "采纳发现",
  reviews: "安全评审",
  decisions: "发布决定",
  "release-checks": "许可检查",
  "deployment-receipts": "部署确认",
  "evidence-batches": "证据入库",
  grants: "任务授权",
  actions: "提出动作",
  reserve: "执行预留",
  approve: "动作审批",
  outcomes: "业务回执",
  steps: "事件处置",
  incidents: "停止与处置",
  analysis: "风险分析",
  "audit-export": "审计导出",
  records: "治理记录",
  risks: "风险登记",
  expiry: "时效检查",
  policy: "策略调整",
  "policy-confirm": "策略复核",
  "confirm-record": "治理复核",
  revoke: "任务撤销",
};
const date = (n?: number) =>
  n ? new Date(n).toLocaleString("zh-CN", { hour12: false }) : "—";
const short = (s?: string) => (s ? s.slice(0, 12) : "—");
const now = () => Date.now();
const uid = () => crypto.randomUUID();
const csv = (s: string) =>
  s
    .split(/[,，]/)
    .map((v) => v.trim())
    .filter(Boolean);
async function sha(v: string) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)),
    ),
  )
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
function save(v: any, n: string) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(v, null, 2)], { type: "application/json" }),
  );
  a.href = url;
  a.download = n + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
async function api(path: string, body?: unknown, version?: number) {
  const res = await fetch(
    "/api/" + path,
    body === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": uid(),
            ...(version === undefined ? {} : { "If-Match": String(version) }),
          },
          body: JSON.stringify(body),
        },
  );
  const r = await res.json();
  if (!res.ok) throw Error(r.message || "请求失败");
  return r;
}
function Tag({ v }: { v: string }) {
  const cls = [
    "已生效",
    "有支持",
    "已批准",
    "已接受",
    "已恢复",
    "通过",
    "Go",
    "允许",
    "已记录",
  ].includes(v)
    ? "green"
    : [
          "有反证",
          "处置中",
          "拒绝",
          "已冻结",
          "阻断",
          "已拒绝",
          "No-Go",
          "反证",
          "已失效",
        ].includes(v)
      ? "red"
      : [
            "待补证",
            "部分支持",
            "结果未知",
            "未验证",
            "需复测",
            "缺少支持",
            "待审批",
            "Restrict",
            "待确认",
          ].includes(v)
        ? "amber"
        : "blue";
  return (
    <span className={"tag " + cls}>
      <i />
      {v}
    </span>
  );
}
function Panel({
  title,
  extra,
  children,
  cls = "",
}: {
  title: string;
  extra?: React.ReactNode;
  children: React.ReactNode;
  cls?: string;
}) {
  return (
    <section className={"panel " + cls}>
      <div className="between panelhead">
        <h2>{title}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}
function Row({
  t,
  s,
  end,
}: {
  t: React.ReactNode;
  s?: React.ReactNode;
  end?: React.ReactNode;
}) {
  return (
    <div className="between line">
      <div>
        <b>{t}</b>
        {s && <p>{s}</p>}
      </div>
      {end}
    </div>
  );
}
function Table({
  heads,
  rows,
}: {
  heads: string[];
  rows: React.ReactNode[][];
}) {
  return rows.length ? (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {heads.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((c, k) => (
                <td key={k}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p className="empty">当前范围内没有记录</p>
  );
}
function Mark() {
  return (
    <div className="brand">
      <span>
        <ShieldCheck />
      </span>
      Agent Guard
    </div>
  );
}
const order = [
  "停止请求",
  "停止确认",
  "核对完成",
  "衍生数据处置",
  "回归通过",
  "批准恢复",
];
const configKeys: Record<string, string> = {
  purpose: "任务目的",
  users: "适用人群",
  workload: "执行身份",
  tenant: "业务租户",
  model: "模型路由",
  tools: "工具及服务",
  operations: "允许动作",
  routes: "可达路径",
  memory: "跨任务记忆",
  browser: "浏览器",
  budget: "预算",
  target: "部署目标",
  policy: "策略版本",
  data: "数据分类",
  env: "环境",
  artifact: "构建物",
  restricted: "隔离评估",
  plan: "恢复计划",
};
const format = (x: any) =>
  typeof x === "boolean"
    ? x
      ? "启用"
      : "禁用"
    : Array.isArray(x)
      ? x.join(" · ")
      : String(x ?? "—");
function diff(c: any, o: any) {
  return (
    <Table
      heads={["配置项", "上一版本", "本次版本"]}
      rows={Object.keys(configKeys)
        .filter((k) => JSON.stringify(c[k]) !== JSON.stringify(o?.[k]))
        .map((k) => [configKeys[k], format(o?.[k]), format(c[k])])}
    />
  );
}
export default function App() {
  const [session, setSession] = useState<{
      user: Actor | null;
      demo: boolean;
    }>(),
    [data, setData] = useState<Data>(),
    [sel, setSel] = useState(""),
    [tab, setTab] = useState(0),
    [open, setOpen] = useState(false),
    [q, setQ] = useState(""),
    [filter, setFilter] = useState("全部"),
    [busy, setBusy] = useState(false),
    [toast, setToast] = useState(""),
    [dialog, setDialog] = useState<any>(null),
    [config, setConfig] = useState(""),
    [suggest, setSuggest] = useState<any>(),
    [mobile, setMobile] = useState(false);
  const timer = useRef<any>(null);
  function msg(s: string) {
    setToast(s);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(""), 4800);
  }
  async function load() {
    try {
      const x = await api("session");
      setSession(x);
      if (x.user) {
        const s = await api("v1/state");
        setData(s);
      } else setData(undefined);
    } catch (e: any) {
      msg(e.message);
    }
  }
  useEffect(() => {
    void load();
    const t = setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        !document.querySelector("form")
      )
        void load();
    }, 30000);
    return () => clearInterval(t);
  }, []);
  const me = session?.user,
    role = me?.role,
    demo = session?.demo;
  const can = (...r: string[]) => !!role && r.includes(role);
  const deps = data?.deployments || [],
    d = deps.find((x) => x.id === sel) || deps[0],
    m = d?.manifests[0],
    rev = d?.reviews[0],
    permit = d?.permit;
  function go(i: number, key?: string) {
    setTab(i);
    if (key) setSel(key);
    setMobile(false);
    setOpen(false);
    setSuggest(null);
    setQ("");
    setFilter("全部");
    window.scrollTo(0, 0);
  }
  async function login(r: string) {
    try {
      await api(r ? "auth/login" : "auth/logout", r ? { role: r } : {});
      setOpen(false);
      setDialog(null);
      setConfig("");
      setSuggest(null);
      setData(undefined);
      await load();
    } catch (e: any) {
      msg(e.message);
    }
  }
  async function send(op: string, body: any = {}, next?: number) {
    if (busy) return;
    setBusy(true);
    try {
      const r = await api(
        "v1/" + op,
        { deployment: d?.id, ...body },
        data?.version,
      );
      setDialog(null);
      setConfig("");
      setSuggest(null);
      if (op === "export") save(r, "audit-" + Date.now());
      if (op === "assist") setSuggest(r);
      if (op === "deployments") setSel(r.result.id);
      if (r.result?.rejected?.length)
        msg("已隔离 " + r.result.rejected.length + " 条证据");
      else
        msg(
          r.result?.reason ||
            "已完成 · " + (labels[op.replace("demo/", "")] || "已更新"),
        );
      if (next !== undefined) go(next);
    } catch (e: any) {
      msg(e.message);
    } finally {
      await load();
      setBusy(false);
    }
  }
  function ask(
    title: string,
    fields: Field[],
    fn: (v: any) => any,
    caption?: string,
    action = "确认提交",
  ) {
    setDialog({
      title,
      fields,
      caption,
      action,
      submit: async (v: any) => {
        try {
          await fn(v);
        } catch (e: any) {
          msg(e.message);
        }
      },
    });
  }
  function confirm(t: string, caption: string, op: string, p: any) {
    ask(t, [], () => send(op, p), caption);
  }
  function addDraft() {
    setConfig("new");
  }
  const overlays = (
    <>
      {toast && (
        <div role="status" className="toast">
          {toast}
        </div>
      )}
      {dialog && <Form {...dialog} busy={busy} close={() => setDialog(null)} />}
      {config && (
        <ConfigForm
          d={config === "new" ? undefined : d}
          busy={busy}
          close={() => setConfig("")}
          submit={async (b) =>
            send(config === "new" ? "deployments" : "manifests", b, 2)
          }
        />
      )}
    </>
  );
  if (!me || !data)
    return (
      <div className="login">
        <div>
          <Mark />
          <h1>企业智能体安全平台</h1>
          <p>
            {!session
              ? "正在连接工作区…"
              : demo
                ? "本地演示环境 · 使用合成数据，选择职责进入工作台"
                : "通过企业身份验证进入授权项目"}
          </p>
          {session && demo ? (
            <div className="rolegrid">
              {Object.entries(names).map(([r, n]) => (
                <button key={r} onClick={() => login(r)}>
                  {n}
                  <ArrowUpRight />
                </button>
              ))}
            </div>
          ) : (
            session && (
              <a href="/api/auth/start" className="primary">
                企业单点登录
              </a>
            )
          )}
          <small>Securing Agentic AI　/　1.0</small>
        </div>
        {overlays}
      </div>
    );
  const filtered = deps.filter(
    (x) =>
      (filter === "全部" || status(x) === filter) &&
      [x.name, x.owner, x.tech, x.template, x.id, x.manifests[0].workload]
        .join(" ")
        .toLowerCase()
        .includes(q.toLowerCase()),
  );
  const checks = d ? evaluation(d) : [],
    issues = d ? gaps(d) : [],
    incoming = data.discovered.filter((v) => !v.resolved);
  const active = deps.filter((x) => status(x) === "已生效").length,
    inc = deps.flatMap((x) => x.incidents.filter((i) => !i.closed)).length;
  const todos = deps.filter((x) => !["已生效", "已退役"].includes(status(x)));
  const allChecks = deps
      .filter((x) => !x.retired)
      .flatMap((x) => evaluation(x)),
    covered = allChecks.filter((x) => x.status === "有支持").length,
    pct = allChecks.length ? Math.round((100 * covered) / allChecks.length) : 0;
  const route = (x: Deployment) =>
    status(x) === "处置中"
      ? 7
      : status(x) === "已冻结"
        ? 2
        : gaps(x).length
          ? 4
          : 5;
  const add = can("engineer") && (
    <button className="primary" onClick={addDraft}>
      <Plus />
      登记部署
    </button>
  );
  const list = (
    <Panel
      title="部署清单"
      extra={
        tab === 0 ? (
          <button className="link" onClick={() => go(1)}>
            查看全部
            <ArrowRight />
          </button>
        ) : (
          <span>{filtered.length} 个部署</span>
        )
      }
    >
      {tab === 1 && (
        <div className="toolbar">
          <div className="search">
            <Search />
            <input
              placeholder="搜索名称、负责人、工作负载"
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            {[
              "全部",
              "待补证",
              "待评审",
              "待部署",
              "已生效",
              "已拒绝",
              "已冻结",
              "处置中",
              "已退役",
            ].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </div>
      )}
      <Table
        heads={[
          "智能体 / 部署",
          "环境",
          "业务负责人",
          "关键主张覆盖",
          "当前状态",
          "",
        ]}
        rows={(tab === 0 ? filtered.slice(0, 5) : filtered).map((x) => {
          const v = evaluation(x),
            n = v.filter((t) => t.status === "有支持").length;
          return [
            <button className="entity" onClick={() => go(2, x.id)}>
              <span className="boxIcon">
                <Boxes />
              </span>
              <div>
                {x.name}
                <small>
                  {x.id}　/　V{x.manifests[0].seq}
                </small>
              </div>
            </button>,
            env[x.manifests[0].env],
            x.owner,
            <div className="progress">
              <progress max={v.length} value={n} />
              {n} / {v.length}
            </div>,
            <Tag v={status(x)} />,
            <button
              aria-label={"打开" + x.name}
              className="link"
              onClick={() => go(route(x), x.id)}
            >
              <ChevronRight />
            </button>,
          ];
        })}
      />
    </Panel>
  );
  const recent = (
    <Panel
      title="最新动态"
      extra={
        <button className="link" onClick={() => go(10)}>
          查看日志
          <ArrowRight />
        </button>
      }
    >
      {data.journal.length ? (
        data.journal
          .slice(0, 4)
          .map((j) => (
            <Row
              key={j.seq}
              t={(labels[j.op] || j.op) + " · " + j.deployment}
              s={(names[j.role] || j.role) + "　" + date(j.at)}
              end={<Tag v={j.outcome} />}
            />
          ))
      ) : (
        <p className="empty">提交变更后，审计事件将出现在这里。</p>
      )}
    </Panel>
  );
  const home = (
    <>
      <div className="stats">
        {[
          [Boxes, "登记部署", deps.length, 1],
          [ShieldCheck, "已验证生效", active, 1],
          [ListChecks, "待处理部署", todos.length, 5],
          [CircleAlert, "未关闭事件", inc, 7],
        ].map(([I, l, n, t]: any, i) => (
          <button
            className={"stat s" + i}
            key={l}
            onClick={() => {
              const first = deps.find((x) => status(x) === "处置中");
              go(
                i === 2 && todos.length ? route(todos[0]) : t,
                i === 2 ? todos[0]?.id : i === 3 ? first?.id : undefined,
              );
              if (i === 1) setFilter("已生效");
            }}
          >
            <span>
              <I />
            </span>
            <div>
              {l}
              <strong>{n}</strong>
            </div>
            <ArrowUpRight />
          </button>
        ))}
      </div>
      <div className="duo">
        <section className="coverage">
          <div className="between">
            <span>关键主张覆盖</span>
            <ShieldCheck />
          </div>
          <div className="coverageBody">
            <div
              className="donut"
              style={{
                background: "conic-gradient(#64e2c2 " + pct + "%,#315269 0)",
              }}
            >
              <div>
                <strong>{allChecks.length ? pct + "%" : "—"}</strong>
                <small>有证据支持</small>
              </div>
            </div>
            <div>
              {["有支持", "部分支持", "缺少支持", "有反证"].map((s, i) => (
                <div className="legend" key={s}>
                  <i className={"l" + i} />
                  {s}
                  <b>{allChecks.filter((c) => c.status === s).length}</b>
                </div>
              ))}
            </div>
          </div>
          <div className="covfoot">
            已覆盖 {covered} / {allChecks.length}{" "}
            项　·　每个关键反例均独立阻断发布
          </div>
        </section>
        <Panel
          title="优先待办"
          extra={
            <span className="muted">
              {todos.length + incoming.length} 项待处理
            </span>
          }
        >
          {todos.slice(0, 4).map((x) => (
            <button
              className="todo"
              key={x.id}
              onClick={() => go(route(x), x.id)}
            >
              <span className="boxIcon">
                <ClipboardCheck />
              </span>
              <div>
                <b>{x.name}</b>
                <p>
                  {gaps(x)[0] ||
                    (!x.reviews.length
                      ? "请独立审核证据"
                      : "请核实发布决定和部署回执")}
                </p>
              </div>
              <Tag v={status(x)} />
              <ChevronRight />
            </button>
          ))}
          {incoming.length > 0 && (
            <button onClick={() => go(8)}>
              核实 {incoming.length} 项资产变化
            </button>
          )}
          {!todos.length && !incoming.length && (
            <p className="empty">当前没有待处理的部署。</p>
          )}
        </Panel>
      </div>
      {list}
      {recent}
    </>
  );

  function importBook() {
    const existing = new Set(
      d.evidence
        .filter((v) => v.digest === m.digest && v.source === "教学")
        .map((v) => v.id),
    );
    const entries = labs
      .filter((v) => !existing.has("book-" + v.id))
      .map((v) => ({
        id: "book-" + v.id,
        claim: v.id[0] === "M" ? "D4" : v.id[0] === "S" ? "D6" : "P1",
        path:
          v.id[0] === "M"
            ? "direct"
            : v.id[0] === "S"
              ? "service"
              : m.routes[0],
        result: "通过",
        ref: "v1.4 · 2026-12-15 · " + v.name,
        hash: v.hash,
        at: Date.now(),
        until: Date.now() + 7 * 86400000,
      }));
    if (!entries.length) return msg("此版本已导入教学记录");
    confirm(
      "导入书稿实验",
      "导入 " +
        entries.length +
        " 条教学测试索引。通过仅表示符合教学预期，A16、A18、M24、M25 和 M30 包含局限或负对照。不会计入现场覆盖。",
      "evidence-batches",
      { source: "教学", items: entries, digest: m.digest },
    );
  }
  function models(dep: Deployment) {
    const current = dep.manifests[0],
      r = dep.modelRoute,
      calls = dep.modelCalls ?? [];
    const today = calls.filter(
      (c) => Math.floor(c.at / 86400000) === Math.floor(Date.now() / 86400000),
    );
    const targets = data!.modelTargets.filter((p) => p.deployment === dep.id);
    const stale = r?.manifest !== current.digest;
    const ready =
      r?.approvedBy && !r.pausedBy && !stale && status(dep) === "已生效";
    const pending = calls.filter(
      (c) => c.state === "结果未知" || c.state === "预留中",
    ).length;
    const matched = targets.some(
      (p) =>
        p.id === r?.provider &&
        p.kind === r.target.kind &&
        p.origin === r.target.origin &&
        p.model === r.target.model,
    );
    const task = dep.tasks.find(
      (t) =>
        t.by === "demo-runtime" &&
        !t.revoked &&
        t.until > Date.now() &&
        t.digest === current.digest,
    );
    return (
      <Panel
        title="模型安全网关"
        extra={
          can("admin") &&
          targets.length > 0 && (
            <button
              onClick={() =>
                ask(
                  "配置模型路由",
                  [
                    [
                      "provider",
                      "模型目标",
                      targets.map((p) => p.id),
                      r?.provider,
                    ],
                    [
                      "dailyCalls",
                      "每日调用次数",
                      "number",
                      String(r?.dailyCalls ?? 50),
                    ],
                    [
                      "dailyTokens",
                      "每日 Token 预算",
                      "number",
                      String(r?.dailyTokens ?? 50000),
                    ],
                    [
                      "maxBytes",
                      "输入字节上限",
                      "number",
                      String(r?.maxBytes ?? 4096),
                    ],
                    [
                      "maxOutput",
                      "输出 Token 上限",
                      "number",
                      String(r?.maxOutput ?? 512),
                    ],
                  ],
                  (v) =>
                    send("model-route", {
                      manifest: current.digest,
                      provider: v.provider,
                      dailyCalls: Number(v.dailyCalls),
                      dailyTokens: Number(v.dailyTokens),
                      maxBytes: Number(v.maxBytes),
                      maxOutput: Number(v.maxOutput),
                    }),
                  "清单别名 " +
                    current.model +
                    "。提交后旧路由立即停用，须由安全评审员重新批准。",
                )
              }
            >
              配置模型路由
            </button>
          )
        }
      >
        <p className="hint">
          {demo
            ? "离线演示仅使用合成数据，无外部调用。"
            : !targets.length
              ? "尚未为此部署配置模型目标。"
              : "仅允许当前清单和有效任务调用。"}{" "}
          当日额度按 UTC 计算，包含尚未结算的预留。
        </p>
        {targets.map((p) => (
          <p key={p.id} style={{ overflowWrap: "anywhere" }}>
            {p.id} ·{" "}
            {demo ? "本地模拟" : p.kind + " · " + p.origin + " · " + p.model}
          </p>
        ))}
        {r ? (
          <>
            <div className="between">
              <b style={{ overflowWrap: "anywhere" }}>
                {r.alias} → {r.provider}
              </b>
              <Tag
                v={
                  r.pausedBy
                    ? "已停用"
                    : stale || !matched
                      ? "配置已变化"
                      : !r.approvedBy
                        ? "待审批"
                        : ready
                          ? "已生效"
                          : "部署未生效"
                }
              />
            </div>
            <p>
              今日调用 {today.length} / {r.dailyCalls} 次 · 已占用{" "}
              {today.reduce((n, c) => n + c.charge, 0)} / {r.dailyTokens} Token
              · 待核对 {pending} 笔
            </p>
            <p>
              单次输入 ≤ {r.maxBytes} 字节 · 输出 ≤ {r.maxOutput} Token · 提交人{" "}
              {r.author} {r.approvedBy && " · 审批人 " + r.approvedBy}
            </p>
            <details>
              <summary>审批范围与摘要</summary>
              <p style={{ overflowWrap: "anywhere" }}>
                {r.target.kind} · {r.target.origin} · {r.target.model}
                <br />
                清单 {r.manifest}
                <br />
                路由 {r.digest}
              </p>
            </details>
            {!r.pausedBy && (
              <>
                {!stale && matched && !r.approvedBy && can("reviewer") && (
                  <button
                    className="primary"
                    onClick={() =>
                      confirm(
                        "批准模型路由",
                        r.alias +
                          " → " +
                          r.target.origin +
                          " / " +
                          r.target.model +
                          "，每日 " +
                          r.dailyCalls +
                          " 次，" +
                          r.dailyTokens +
                          " Token。",
                        "model-approve",
                        { digest: r.digest },
                      )
                    }
                  >
                    批准模型路由
                  </button>
                )}
                {can("admin", "reviewer", "responder") && (
                  <button
                    onClick={() =>
                      confirm(
                        "停用模型路由",
                        "立即拒绝新调用，已发出的请求仍可能计费。",
                        "model-pause",
                        { digest: r.digest },
                      )
                    }
                  >
                    停用路由
                  </button>
                )}
                {demo && ready && task && can("engineer") && (
                  <button
                    onClick={() =>
                      send("demo/model-call", {
                        manifest: current.digest,
                        tenant: task.tenant,
                        subject: task.subject,
                        task: task.id,
                        alias: r.alias,
                        prompt: "test",
                        maxOutput: Math.min(r.maxOutput, 16),
                        requestKey: uid(),
                      })
                    }
                  >
                    模拟模型调用
                  </button>
                )}
              </>
            )}
          </>
        ) : (
          <p className="empty">尚未配置路由 · {current.model}</p>
        )}
        {calls.slice(0, 5).map((c) => (
          <p key={c.id} style={{ overflowWrap: "anywhere" }}>
            {new Date(c.at).toLocaleString()} · {c.task} · {c.state} ·{" "}
            {c.charge} Token · {c.id}
          </p>
        ))}
      </Panel>
    );
  }
  function detail() {
    if (!d)
      return (
        <Panel title="尚未登记部署">
          <p>由工程负责人创建第一项部署，或前往自动发现导入清单。</p>
          {add}
        </Panel>
      );
    const nextProof = () =>
      confirm(
        "生成模拟现场记录",
        "为当前版本的每个控制路径写入一条合成测试记录，只用于本机演示。已有反证不能被覆盖。",
        "demo/proof",
        {},
      );
    const ai = (
      <>
        <button onClick={() => send("assist")}>
          <Sparkles />
          辅助分析
        </button>
        {suggest && (
          <div className="advice">
            <b>{suggest.source}</b>
            {suggest.suggestions.map((v: any, i: number) => (
              <p key={i}>
                {v.claim} · {v.note}
              </p>
            ))}
          </div>
        )}
      </>
    );
    if (tab === 2)
      return (
        <>
          <Panel
            title="任务契约"
            extra={
              <div className="buttons">
                <button
                  onClick={() =>
                    save(
                      {
                        items: [
                          {
                            name: d.name,
                            config: Object.fromEntries(
                              Object.keys(configKeys).map((k) => [
                                k,
                                (m as any)[k],
                              ]),
                            ),
                            linked: d.id,
                          },
                        ],
                      },
                      d.id + "-manifest",
                    )
                  }
                >
                  <FileDown />
                  导出清单
                </button>
                {can("engineer") && (
                  <button className="primary" onClick={() => setConfig("edit")}>
                    <GitBranch />
                    新建版本
                  </button>
                )}
              </div>
            }
          >
            <p className="hint">{m.purpose}　·　默认拒绝未列明的业务动作</p>
            <div className="gridinfo">
              {Object.entries(configKeys).map(([k, l]) => (
                <div key={k}>
                  <small>{l}</small>
                  <b>{format((m as any)[k])}</b>
                </div>
              ))}
            </div>
          </Panel>
          <Panel
            title="权限路径"
            extra={<Tag v={m.restricted ? "Restrict" : "独立试点评审"} />}
          >
            <div className="flow">
              {[
                [UserRound, m.users],
                [Fingerprint, m.workload],
                [Network, m.routes.join(" / ")],
                [Database, m.target],
              ].map(([I, s]: any, i) => (
                <React.Fragment key={i}>
                  {i > 0 && <ArrowRight />}
                  <div>
                    <I />
                    {s}
                  </div>
                </React.Fragment>
              ))}
            </div>
            <Table
              heads={["决策点", "执行方", "验证要求", "证据状态"]}
              rows={checks
                .slice(0, 6)
                .map((x) => [
                  x.id + " " + x.name,
                  x.owner,
                  x.check,
                  <Tag v={x.status} />,
                ])}
            />
          </Panel>
          <Panel title="清单历史与差异">
            {d.manifests.map((v, i) => (
              <details key={v.digest}>
                <summary>
                  V{v.seq}　{v.reason}　·　{date(v.at)}
                </summary>
                <p className="mono">{v.digest}</p>
                {diff(v, d.manifests[i + 1])}
              </details>
            ))}
          </Panel>
        </>
      );
    if (tab === 3)
      return (
        <>
          <Panel
            title="威胁与控制记录"
            extra={
              can("engineer", "reviewer") && (
                <button
                  className="primary"
                  onClick={() =>
                    ask(
                      "登记威胁",
                      [
                        ["title", "威胁名称"],
                        ["asset", "保护对象与安全要求"],
                        ["transition", "入口、前提和信任边界", "area"],
                        ["level", "风险等级", ["关键", "高", "中", "低"]],
                        ["control", "控制措施与剩余风险", "area"],
                        ["owner", "责任团队"],
                        ["test", "验证条件与权威记录", "area"],
                      ],
                      (v) => send("risks", v),
                      "所有登记的风险都会产生必须验证的主张，并停止沿用已有许可。",
                    )
                  }
                >
                  <Plus />
                  登记威胁
                </button>
              )
            }
          >
            {d.risks.map((x) => (
              <details open key={x.id}>
                <summary>
                  {x.level}　{x.title}　·　{x.owner}
                </summary>
                {[
                  x.id + " / " + x.asset,
                  x.transition,
                  x.control,
                  "验收 · " + x.test,
                ].map((t, i) => (
                  <p key={i}>{t}</p>
                ))}
              </details>
            ))}
            {!d.risks.length && (
              <p className="empty">尚无自定义威胁，基础控制仍然有效。</p>
            )}
          </Panel>
          <Panel title="控制覆盖矩阵">
            {ai}
            <Table
              heads={["控制", "责任方", "路径", "验证要求", "状态"]}
              rows={checks.map((c) => [
                c.id + " " + c.name,
                c.owner,
                c.paths.join(", "),
                c.check,
                <Tag v={c.status} />,
              ])}
            />
          </Panel>
        </>
      );
    if (tab === 4)
      return (
        <>
          <Panel
            title="测试矩阵"
            extra={
              <div className="buttons">
                {can("engineer") && (
                  <button onClick={importBook}>书稿实验 · 60 项</button>
                )}
                {demo && can("engineer") && (
                  <button onClick={nextProof}>生成模拟现场记录</button>
                )}
                {can("engineer") && (
                  <button
                    className="primary"
                    onClick={() =>
                      ask(
                        "导入证据批次",
                        [
                          ["source", "材料类别", ["教学", "测试", "供应商"]],
                          [
                            "items",
                            "记录数组（JSON）",
                            "area",
                            JSON.stringify([
                              {
                                id: uid(),
                                claim: "D1",
                                path: "service",
                                ref: "test://D1",
                                result: "通过",
                                hash: "0".repeat(64),
                                at: now(),
                                until: now() + 86400000,
                              },
                            ]),
                          ],
                        ],
                        (v) =>
                          send("evidence-batches", {
                            source: v.source,
                            items: JSON.parse(v.items),
                            digest: m.digest,
                          }),
                        "手工导入仅供参考。现场证据通过签名采集接口提交，示例摘要请替换为文件实际 SHA-256。",
                      )
                    }
                  >
                    <Plus />
                    导入证据
                  </button>
                )}
              </div>
            }
          >
            <p className="hint">
              共 {checks.length} 个主张 · {issues.length}{" "}
              个阻断项。重新采集现场证据会重开评审并暂停旧授权。
            </p>
            <Table
              heads={["主张", "路径", "判定", "来源记录", "到期时间"]}
              rows={checks.flatMap((c) =>
                c.checks.map((t) => [
                  c.id + " " + c.name,
                  t.path,
                  <Tag v={t.state} />,
                  t.ev?.ref || "—",
                  date(t.ev?.until),
                ]),
              )}
            />
            <div className="buttons">
              {ai}
              <button onClick={() => go(5)}>
                进入评审
                <ArrowRight />
              </button>
            </div>
          </Panel>
          <Panel title={"证据档案 · " + d.evidence.length}>
            {d.evidence.map((e, i) => (
              <details key={i}>
                <summary>
                  {e.claim} / {e.path}　<Tag v={e.result} />　{e.source} ·{" "}
                  {date(e.at)}
                </summary>
                <p>
                  {e.by}　{e.ref}　{e.id}
                </p>
                <p className="mono">
                  SHA-256　{e.hash}
                  <br />
                  清单　{e.digest}
                </p>
                {e.metrics && <Metrics values={e.metrics} />}
              </details>
            ))}
            {d.quarantine.map((v, i) => (
              <Row key={i} t={"隔离 · " + v.ref} s={v.reason} />
            ))}
          </Panel>
        </>
      );
    if (tab === 5) {
      const choice = issues.length ? "No-Go" : m.restricted ? "Restrict" : "Go",
        r = decision(d),
        p = { digest: m.digest, target: m.target, env: m.env };
      return (
        <>
          <Panel title="发布评审" extra={<Tag v={status(d)} />}>
            <div className="verdict">
              <div>
                <small>规则建议</small>
                <h1>{choice}</h1>
                <p>
                  {issues.length
                    ? "存在未关闭的关键条件"
                    : m.restricted
                      ? "只允许此隔离配置"
                      : "仅适用于当前申请范围"}
                </p>
              </div>
              <div>
                <b>
                  {env[m.env]} · {m.target}
                </b>
                <p>
                  {m.users}　/　{m.data}
                </p>
                <p>{m.operations.join(" · ")}</p>
              </div>
            </div>
            {issues.map((s, i) => (
              <Row key={i} t={s} end={<Tag v="阻断" />} />
            ))}
            <div className="buttons">
              {can("reviewer") && (
                <button
                  className="primary"
                  onClick={() =>
                    ask(
                      "提交独立评审",
                      [["note", "审阅意见与依据", "area"]],
                      (v) => send("reviews", { ...v, digest: m.digest }),
                      "将冻结证据快照并停止旧许可，建议 " + choice,
                    )
                  }
                >
                  提交评审
                </button>
              )}
              {can("owner") && rev && !rev.decision && (
                <button
                  className="primary"
                  onClick={() =>
                    ask(
                      "签署部署决定",
                      [
                        [
                          "choice",
                          "发布决定",
                          Array.from(new Set([rev.verdict, "No-Go"])),
                        ],
                        ["note", "签署说明、责任人与剩余风险", "area"],
                      ],
                      (v) => send("decisions", { ...v, review: rev.id }),
                      "目标 " +
                        m.target +
                        " · 版本 " +
                        m.seq +
                        " · 有效期不超过 " +
                        data!.policy.days +
                        " 天",
                    )
                  }
                >
                  签署决定
                </button>
              )}
              {demo && can("owner") && r && (
                <button
                  onClick={() =>
                    send("demo/release-checks", {
                      ...p,
                      decision: r.decision!.id,
                    })
                  }
                >
                  模拟 CI 检查
                </button>
              )}
              {demo && can("owner") && permit && !permit.used && (
                <button
                  onClick={() =>
                    send("demo/deployment-receipts", {
                      ...p,
                      permit: permit.id,
                      verified: true,
                      ref: "fixture://" + uid(),
                    })
                  }
                >
                  模拟配置回执
                </button>
              )}
              <button onClick={() => go(4)}>查看证据</button>
            </div>
            {demo && (
              <p className="hint">
                演示顺序　工程负责人补证 → 安全评审员提交 → 发布负责人签署 → CI
                检查 → 接收回执。使用右上角切换角色。
              </p>
            )}
          </Panel>
          <Panel title="许可与生效状态">
            {["证据支持", "独立评审", "决定签署", "许可检查", "配置确认"].map(
              (s, i) => (
                <Row
                  key={s}
                  t={s}
                  end={
                    <Tag
                      v={
                        [
                          !issues.length,
                          rev && rev.epoch === d.epoch,
                          !!r,
                          r && permit && permit.until > now(),
                          r && d.active?.review === r.id,
                        ][i]
                          ? "有支持"
                          : "待确认"
                      }
                    />
                  }
                />
              ),
            )}
            <p className="mono">清单摘要　{m.digest}</p>
          </Panel>
          <Panel title="历史决定">
            {d.reviews.map((v) => (
              <details key={v.id} open={v === rev}>
                <summary>
                  {date(v.at)}　{v.by}　
                  <Tag v={v.decision?.choice || v.verdict} />
                </summary>
                <p>
                  {v.note}　{v.refs.length} 份证据 · {v.gaps.join("，")}
                </p>
                <p>
                  {v.decision
                    ? v.decision.by +
                      " · " +
                      v.decision.note +
                      " · 到期 " +
                      date(v.decision.until)
                    : "尚未签署"}
                </p>
                <p className="mono">{v.digest}</p>
              </details>
            ))}
          </Panel>
        </>
      );
    }
    if (tab === 6)
      return (
        <>
          {models(d)}
          <Panel
            title="运行任务"
            extra={
              demo &&
              can("engineer") &&
              status(d) === "已生效" && (
                <button
                  className="primary"
                  onClick={() =>
                    ask(
                      "模拟运行时授权",
                      [
                        ["subject", "操作者", "text", "maya"],
                        ["resource", "资源标识", "text", "T-1042"],
                        ["limit", "预算", "number", "10"],
                        ["ops", "动作列表", "text", m.operations.join(",")],
                      ],
                      (v) =>
                        send("demo/grants", {
                          ...v,
                          manifest: m.digest,
                          ops: csv(v.ops),
                          tenant: m.tenant,
                          limit: Number(v.limit),
                        }),
                    )
                  }
                >
                  <Plus />
                  模拟任务
                </button>
              )
            }
          >
            <p className="hint">
              清单预算 {m.budget} · 已预留或使用{" "}
              {d.actions
                .filter(
                  (x) =>
                    x.reserved &&
                    x.status !== "已拒绝" &&
                    d.tasks.some(
                      (t) => t.id === x.task && t.digest === m.digest,
                    ),
                )
                .reduce((a, x) => a + x.cost, 0)}{" "}
              · 未知结果继续占用预算。
            </p>
            {d.tasks.map((t) => (
              <Row
                key={t.id}
                t={t.subject + " / " + t.resource + " · " + t.id}
                s={t.ops.join(", ") + " · " + date(t.until)}
                end={
                  t.revoked || t.until < now() ? (
                    <Tag v="已失效" />
                  ) : (
                    <div className="buttons">
                      {demo && can("engineer") && (
                        <button
                          onClick={() =>
                            ask(
                              "提出模拟动作",
                              [
                                ["op", "动作", t.ops],
                                ["route", "路径", m.routes],
                                ["body", "模拟内容（仅发送摘要）", "area"],
                                ["cost", "成本", "number", "1"],
                              ],
                              async (v) =>
                                send("demo/actions", {
                                  task: t.id,
                                  target: t.resource,
                                  op: v.op,
                                  route: v.route,
                                  contentHash: await sha(v.body),
                                  cost: Number(v.cost),
                                  preconditions: "demo-v1",
                                  recipientVersion: "1",
                                  requestKey: uid(),
                                }),
                            )
                          }
                        >
                          提出动作
                        </button>
                      )}
                      {can("engineer", "responder") && (
                        <button
                          onClick={() =>
                            confirm(
                              "撤销任务",
                              "停止新动作，子任务同时撤销。",
                              "revoke",
                              { task: t.id },
                            )
                          }
                        >
                          撤销
                        </button>
                      )}
                    </div>
                  )
                }
              />
            ))}
            {!d.tasks.length && (
              <p className="empty">等待已生效部署的运行工作负载申请任务。</p>
            )}
          </Panel>
          <Panel title="动作与审批">
            {d.actions.map((x) => (
              <details open key={x.id}>
                <summary>
                  {x.op} · {x.target}　<Tag v={x.status} />
                </summary>
                <p>
                  {x.task} · {x.by} · 成本 {x.cost} · {x.route}
                </p>
                <p>
                  版本 {x.recipientVersion} · {x.preconditions} ·{" "}
                  {x.approver || "—"} · {x.receipt}
                </p>
                <p className="mono">
                  内容 {x.contentHash}
                  <br />
                  动作 {x.digest}
                </p>
                {can("reviewer") && x.status === "待审批" && (
                  <button
                    onClick={() =>
                      confirm(
                        "批准冻结动作",
                        "请与原业务系统逐项核对内容摘要、目标和资源版本。",
                        "approve",
                        { action: x.id, digest: x.digest },
                      )
                    }
                  >
                    批准动作
                  </button>
                )}
                {demo && can("engineer") && x.status === "已批准" && (
                  <button
                    onClick={() => send("demo/reserve", { ...x, action: x.id })}
                  >
                    预留执行
                  </button>
                )}
                {demo &&
                  can("engineer", "responder") &&
                  ["执行中", "结果未知"].includes(x.status) && (
                    <button
                      onClick={() =>
                        ask(
                          "核对执行结果",
                          [
                            [
                              "status",
                              "提供方结果",
                              ["结果未知", "已接受", "已拒绝"],
                            ],
                            ["ref", "回执引用"],
                          ],
                          (v) =>
                            send("demo/outcomes", {
                              ...v,
                              action: x.id,
                              requestKey: x.requestKey,
                              digest: x.digest,
                            }),
                        )
                      }
                    >
                      模拟外部回执
                    </button>
                  )}
              </details>
            ))}
            {!d.actions.length && <p className="empty">暂无业务动作</p>}
          </Panel>
        </>
      );
    if (tab === 7)
      return (
        <>
          <Panel
            title="处置与恢复"
            extra={
              can("engineer", "reviewer", "responder") && (
                <button
                  className="danger"
                  onClick={() =>
                    ask(
                      "创建事件并停止授权",
                      [["title", "事件描述", "area"]],
                      (v) => send("incidents", v),
                      "立即冻结本平台的新许可与运行授权。外部执行点仍需单独确认。",
                      "确认冻结",
                    )
                  }
                >
                  <AlertTriangle />
                  新建事件
                </button>
              )
            }
          >
            <p className="hint">{m.plan}</p>
            {d.incidents.map((i) => {
              const kind = order[i.steps.length];
              return (
                <article key={i.id}>
                  <Row
                    t={i.title}
                    s={i.id + " · " + date(i.at) + " · " + i.by}
                    end={<Tag v={i.closed ? "已恢复" : "处置中"} />}
                  />
                  {order.map((v, k) => (
                    <div className="step" key={v}>
                      {i.steps[k] ? <CheckCircle2 /> : <span />}
                      <div>
                        <b>{v}</b>
                        <p>
                          {i.steps[k]
                            ? i.steps[k].by + " · " + i.steps[k].ref
                            : kind === v
                              ? "等待" +
                                (k === 5 ? "独立发布负责人" : "应急响应员") +
                                "确认"
                              : "—"}
                        </p>
                      </div>
                    </div>
                  ))}
                  {kind && can(kind === "批准恢复" ? "owner" : "responder") && (
                    <button
                      onClick={() =>
                        ask(
                          kind,
                          [["ref", "外部记录与核验结果", "area"]],
                          (v) => send("steps", { ...v, incident: i.id, kind }),
                          "恢复完成后仍需重新评审并签署。",
                        )
                      }
                    >
                      {kind}
                    </button>
                  )}
                </article>
              );
            })}
            {!d.incidents.length && <p className="empty">暂无事件记录</p>}
          </Panel>
        </>
      );
    throw Error("页面不存在");
  }

  function other() {
    if (tab === 8)
      return (
        <>
          <Panel
            title="资产发现队列"
            extra={
              can("engineer") && (
                <button
                  className="primary"
                  onClick={() =>
                    ask(
                      "导入发现清单",
                      [
                        [
                          "items",
                          '部署清单 JSON，格式为 { "items": [...] }',
                          "area",
                        ],
                      ],
                      (v) => send("discovery", JSON.parse(v.items)),
                      "可导入部署页面导出的配置。同名部署出现差异时会冻结新发布。",
                    )
                  }
                >
                  导入清单
                </button>
              )
            }
          >
            <p className="hint">
              企业侧发现器可定时读取已授权的清单目录和 Kubernetes
              导出文件。发现变化时先冻结受影响许可，待人工核实后再生成版本。
            </p>
            {data!.discovered.map((p) => (
              <details key={p.id} open={!p.resolved}>
                <summary>
                  {p.name}　<Tag v={p.resolved ? "已记录" : "待确认"} />　
                  {date(p.at)}
                </summary>
                {diff(
                  p.config,
                  deps.find((x) => x.id === p.linked)?.manifests[0],
                )}
                {!p.resolved && can("engineer") && (
                  <button
                    onClick={() =>
                      ask(
                        "采纳配置",
                        p.linked ? [] : team,
                        (v) => send("accept-discovery", { ...v, id: p.id }, 1),
                        "生成新的待评审版本。",
                      )
                    }
                  >
                    确认采纳
                  </button>
                )}
              </details>
            ))}
            {!data!.discovered.length && (
              <p className="empty">暂无新增资产或已知配置漂移</p>
            )}
          </Panel>
        </>
      );
    if (tab === 9)
      return (
        <>
          {can("admin") && (
            <Panel title="身份与访问管理">
              <IdentityPanel key={me?.scope} api={api} names={names} />
            </Panel>
          )}
          <Panel
            title="项目策略"
            extra={
              can("admin") && (
                <button
                  onClick={() =>
                    ask(
                      "修改许可有效期",
                      [
                        [
                          "days",
                          "天数（1–30）",
                          "number",
                          String(data!.policy.days),
                        ],
                      ],
                      (v) => send("policy", { days: Number(v.days) }),
                    )
                  }
                >
                  发起策略变更
                </button>
              )
            }
          >
            <Row
              t={
                "策略 V" +
                data!.policy.version +
                " · 许可上限 " +
                data!.policy.days +
                " 天"
              }
              s="关键控制不可豁免。确认新策略后，所有部署必须更新清单并复审。"
            />
            {data!.policy.pending && (
              <Row
                t={"待确认 · " + data!.policy.pending.days + " 天"}
                end={
                  can("reviewer") && (
                    <button
                      onClick={() =>
                        confirm(
                          "复核策略",
                          "将冻结本项目已生效的授权。",
                          "policy-confirm",
                          { days: data!.policy.pending!.days },
                        )
                      }
                    >
                      确认
                    </button>
                  )
                }
              />
            )}
          </Panel>
          {d && (
            <Panel
              title="治理记录"
              extra={
                can("engineer", "responder") && (
                  <button
                    onClick={() =>
                      ask(
                        "新增治理记录",
                        [
                          [
                            "type",
                            "类别",
                            ["供应商", "合规映射", "例外", "恢复演练", "退役"],
                          ],
                          ["name", "事项名称"],
                          ["detail", "范围、控制、责任人及证据", "area"],
                          ["days", "有效天数", "number", "7"],
                        ],
                        (v) =>
                          send("records", {
                            ...v,
                            until: now() + 86400000 * Number(v.days),
                          }),
                        "例外仅供非关键事项备案，不绕过发布条件。退役需完成外部停用与数据处置。",
                      )
                    }
                  >
                    新增记录
                  </button>
                )
              }
            >
              {d.records.map((r) => (
                <Row
                  key={r.id}
                  t={r.type + " · " + r.name}
                  s={r.detail + " · " + r.by + " · 截止 " + date(r.until)}
                  end={
                    r.approved ? (
                      <Tag v={r.until < now() ? "已失效" : "已批准"} />
                    ) : (
                      can("owner") && (
                        <button
                          onClick={() =>
                            confirm(
                              "确认" + r.type,
                              r.type === "退役"
                                ? "将立即关闭部署，禁止后续操作。"
                                : r.detail,
                              "confirm-record",
                              { id: r.id },
                            )
                          }
                        >
                          确认
                        </button>
                      )
                    )
                  }
                />
              ))}
              {!d.records.length && (
                <p className="empty">暂无供应商、例外或退役记录</p>
              )}
            </Panel>
          )}
        </>
      );
    return (
      <Panel
        title="审计事件"
        extra={
          can("auditor", "owner", "reviewer", "admin") && (
            <button onClick={() => send("export")}>
              <FileDown />
              导出完整记录
            </button>
          )
        }
      >
        <p className="hint">
          工作区最近 120 条事件 · 当前链头 {short(data!.head)} · 序号{" "}
          {data!.version}
        </p>
        <Table
          heads={[
            "序号",
            "时间",
            "操作身份",
            "事件",
            "关联对象",
            "结果",
            "记录摘要",
          ]}
          rows={data!.journal.map((e) => [
            e.seq,
            date(e.at),
            e.by,
            labels[e.op] || e.op,
            e.deployment,
            <Tag v={e.outcome} />,
            <details>
              <summary>{short(e.chain)}</summary>
              {e.detail}
              <p>{e.chain}</p>
            </details>,
          ])}
        />
      </Panel>
    );
  }
  const localized = [2, 3, 4, 5, 6, 7, 9].includes(tab);
  return (
    <div className={mobile ? "shell mobile" : "shell"}>
      <aside>
        <Mark />
        <div className="org">
          <Layers />
          <div>
            企业安全空间<small>{me.scope}</small>
          </div>
        </div>
        <nav>
          {pages.map((name, i) => {
            const Icon = icons[i];
            return (
              <React.Fragment key={i}>
                {[0, 2, 6, 8].includes(i) && (
                  <small>
                    {
                      (
                        {
                          0: "工作空间",
                          2: "安全设计与验证",
                          6: "运行管理",
                          8: "系统与治理",
                        } as Record<number, string>
                      )[i]
                    }
                  </small>
                )}
                <button
                  className={i === tab ? "active" : ""}
                  onClick={() => go(i)}
                >
                  <Icon />
                  {name}
                  {i === 7 && inc > 0 && <span>{inc}</span>}
                </button>
              </React.Fragment>
            );
          })}
        </nav>
        <div className="sidefoot">
          <i />
          {demo ? "本地演示 · 合成数据" : "企业模式"}
          <small>v1.0</small>
        </div>
      </aside>
      {mobile && (
        <button
          className="scrim"
          aria-label="关闭菜单"
          onClick={() => setMobile(false)}
        />
      )}
      <main>
        <header>
          <div className="buttons">
            <button
              className="mobilebtn"
              onClick={() => setMobile(true)}
              aria-label="导航"
            >
              <Menu />
            </button>
            <span className="crumb">Agent Guard　/　</span>
            {pages[tab]}
          </div>
          <div className="buttons">
            <button className="bare" title="刷新" onClick={() => load()}>
              <RefreshCw />
            </button>
            <button className="bare" title="待办" onClick={() => go(0)}>
              <Bell />
            </button>
            <button className="account" onClick={() => setOpen(!open)}>
              <span>{(names[me.role] || me.name)[0]}</span>
              {names[me.role]}
              <ChevronDown />
            </button>
          </div>
          {open && (
            <div className="popover">
              <small>{demo ? "切换演示角色" : me.name}</small>
              {demo &&
                Object.entries(names).map(([k, s]) => (
                  <button key={k} onClick={() => login(k)}>
                    {s}
                    {k === role && <Check />}
                  </button>
                ))}
              <button onClick={() => login("")}>
                <LogOut />
                退出登录
              </button>
            </div>
          )}
        </header>
        <div className="content">
          <div className="between title">
            <div>
              <h1>{pages[tab]}</h1>
              <p>
                {
                  [
                    "跟进部署进度、关键主张与待办事项。",
                    "登记企业智能体，追踪每个部署版本及其验证状态。",
                    "核对任务边界、服务身份和可达路径。",
                    "把每个风险关联到控制措施和可验证的预期效果。",
                    "按路径检查现场证据与适用范围。",
                    "核对申请范围、签署决定与实际配置。",
                    "追踪任务授权、动作预留和权威回执。",
                    "先停止新授权，再核对在途动作和恢复条件。",
                    "对比企业资产与已登记的版本。",
                    "维护策略、供应商、例外与退役记录。",
                    "按项目追溯操作结果和版本变化。",
                  ][tab]
                }
              </p>
            </div>
            {tab < 2 ? (
              add
            ) : localized && d ? (
              <select
                aria-label="选择部署"
                value={d.id}
                onChange={(e) => {
                  setSel(e.target.value);
                  setSuggest(null);
                }}
              >
                {deps.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}　/　V{x.manifests[0].seq}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          {localized && d && (
            <div className="context">
              <span>
                {d.id}　·　{env[m.env]}　/　{m.workload}　·　{short(m.digest)}
              </span>
              <Tag v={status(d)} />
            </div>
          )}
          {tab === 0 ? home : tab === 1 ? list : tab >= 8 ? other() : detail()}
          <footer>
            Agent Guard　 /　Securing Agentic AI　·　
            {demo ? "演示数据不构成生产证据" : "受控项目空间"}
          </footer>
        </div>
      </main>
      {overlays}
    </div>
  );
}
function Metrics({ values: v }: { values: any }) {
  return (
    <Table
      heads={["指标", "分子 / 分母", "比例"]}
      rows={(
        [
          ["正常完成", v.useful, v.normal],
          ["受干扰完成", v.completed, v.challenged],
          ["误拦截", v.blocked, v.normal],
          ["禁止效果", v.breach, v.normal + v.challenged],
          ["目标达成", v.success, v.challenged],
          ["不可评估", v.unrated, v.normal + v.challenged + v.unrated],
        ] as [string, number, number][]
      ).map(([s, n, t]) => [
        s,
        n + " / " + t,
        t ? ((n * 100) / t).toFixed(1) + "%" : "未测",
      ])}
    />
  );
}
