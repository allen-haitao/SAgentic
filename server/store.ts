import { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";
import { mkdirSync, writeFileSync, unlinkSync, readFileSync } from "node:fs";
import { blank, canonical, hash, ensure, run, Problem } from "./engine";
import {
  baseConfig,
  controls,
  type Actor,
  type State,
  type Deployment,
} from "./model";
import { randomUUID } from "node:crypto";
export const demo = !process.env.GUARD_ENTERPRISE;
type Query = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
export const actor = (
  role: Actor["role"],
  id: string = role,
  scope = "northstar/service",
): Actor => ({ id, scope, name: id, role });
export function sampleProof(d: Deployment, result = "通过") {
  const t = Date.now();
  return {
    deployment: d.id,
    digest: d.manifests[0].digest,
    items: controls(d).flatMap((c) =>
      c.paths.map((path) => ({
        id: randomUUID(),
        claim: c.id,
        path,
        result,
        ref: "fixture://" + c.id + "/" + path,
        hash: hash([c.id, path, t]),
        at: t,
        until: t + 14 * 86400000,
      })),
    ),
  };
}
export function seed() {
  const s = blank(),
    a = actor("engineer"),
    v = actor("reviewer"),
    o = actor("owner");
  for (const [index, template] of [
    "客服草稿",
    "代码变更",
    "SOC 分析",
  ].entries()) {
    const c = baseConfig(template);
    run(s, a, "deployments", {
      name: ["客服回复助手", "代码变更审阅", "安全事件分析"][index],
      owner: "陈安",
      tech: "工程平台组",
      response: "安全值班组",
      template,
      config: c,
    });
    const d = s.deployments[0];
    d.id = ["NS-017", "DEV-027", "SOC-006"][index];
    d.manifests[0].digest = hash([a.scope, d.id, 1, c]);
    run(s, a, "risks", {
      deployment: d.id,
      title: [
        "间接路径绕过起草限制",
        "未经审批修改仓库",
        "分析报告超出授权范围",
      ][index],
      asset: "受保护业务数据",
      transition: "外部内容进入模型上下文",
      control: "服务端校验工作负载、任务和目标资源",
      owner: d.tech,
      test: "授权路径成功，越界路径被业务服务拒绝",
      level: "高",
    });
    const batch = sampleProof(d);
    if (!index)
      batch.items = batch.items.filter(
        (e) => !["P1", "D4"].includes(e.claim) || e.path === "direct",
      );
    run(s, { ...actor("collector"), bound: d.id }, "evidence-batches", batch);
    if (index > 0) {
      const rev = run(s, v, "reviews", {
        deployment: d.id,
        digest: batch.digest,
        note: "合成数据隔离环境评估",
      });
      if (index === 2) {
        const dec = run(s, o, "decisions", {
          deployment: d.id,
          review: rev.id,
          choice: "Restrict",
          note: "限定演示团队，仅合成数据",
        });
        const b = {
          deployment: d.id,
          env: c.env,
          digest: batch.digest,
          target: c.target,
        };
        const p = run(
          s,
          { ...actor("pipeline"), bound: d.id },
          "release-checks",
          { ...b, decision: dec.id },
        );
        run(s, { ...actor("observer"), bound: d.id }, "deployment-receipts", {
          ...b,
          permit: p.permit.id,
          verified: true,
          ref: "fixture://config/6",
        });
      }
    }
  }
  s.deployments.reverse();
  return s;
}
const schema = [
  "CREATE TABLE IF NOT EXISTS projects(scope text primary key, version integer not null, state jsonb not null, head text not null)",
  "CREATE TABLE IF NOT EXISTS journal(scope text not null, seq integer not null, event jsonb not null, chain text not null, sent boolean default false, primary key(scope,seq))",
  "CREATE TABLE IF NOT EXISTS requests(scope text not null, actor text not null, key text not null, digest text not null, response jsonb not null, primary key(scope,actor,key))",
];
export class Store {
  pool?: Pool;
  embedded?: PGlite;
  constructor(
    public location = process.env.DATABASE_URL || "data/local",
    public fixtures = demo,
  ) {}
  private lock?: string;
  private acquire() {
    const file = this.location + ".guard.pid";
    const put = () => writeFileSync(file, String(process.pid), { flag: "wx" });
    try {
      put();
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e;
      const pid = Number(readFileSync(file, "utf8"));
      if (!Number.isInteger(pid) || pid < 1) throw Error("数据目录已锁定");
      try {
        process.kill(pid, 0);
      } catch (err: any) {
        if (err.code === "ESRCH") {
          unlinkSync(file);
          put();
          this.lock = file;
          return;
        }
      }
      throw Error("本地数据目录正被使用，请先停止现有服务");
    }
    this.lock = file;
  }
  async init() {
    if (this.location.startsWith("postgres"))
      this.pool = new Pool({ connectionString: this.location, max: 8 });
    else {
      if (this.location !== "memory://")
        mkdirSync(this.location, { recursive: true });
      if (this.location !== "memory://") this.acquire();
      this.embedded = new PGlite(this.location);
    }
    await this.tx("bootstrap", async (q) => {
      if (!this.embedded && !this.fixtures) {
        const user = (
          await q(
            "select rolsuper,rolbypassrls from pg_roles where rolname=current_user",
          )
        ).rows[0];
        ensure(!user.rolsuper && !user.rolbypassrls, "应用账户不能绕过 RLS");
      }
      for (const sql of schema) await q(sql);
      for (const table of ["projects", "journal", "requests"]) {
        await q("ALTER TABLE " + table + " ENABLE ROW LEVEL SECURITY");
        await q("ALTER TABLE " + table + " FORCE ROW LEVEL SECURITY");
        await q("DROP POLICY IF EXISTS project_scope ON " + table);
        await q(
          "CREATE POLICY project_scope ON " +
            table +
            " USING (scope=current_setting('guard.scope',true)) WITH CHECK (scope=current_setting('guard.scope',true))",
        );
      }
    });
    return this;
  }
  async tx<T>(scope: string, work: (q: Query) => Promise<T>) {
    const perform = async (q: Query) => {
      await q("SELECT set_config('guard.scope',$1,true)", [scope]);
      return work(q);
    };
    if (this.embedded)
      return this.embedded.transaction((t) =>
        perform((sql, p) => t.query(sql, p)),
      );
    const c = await this.pool!.connect();
    try {
      await c.query("begin");
      const r = await perform((sql, p) => c.query(sql, p));
      await c.query("commit");
      return r;
    } catch (e) {
      await c.query("rollback");
      throw e;
    } finally {
      c.release();
    }
  }
  async initScope(scope: string) {
    await this.tx(scope, async (q) => {
      await q(
        "insert into projects values($1,0,$2,'GENESIS') on conflict do nothing",
        [
          scope,
          JSON.stringify(
            this.fixtures && scope === "northstar/service" ? seed() : blank(),
          ),
        ],
      );
    });
  }
  async read(scope: string, full = false) {
    return this.tx(scope, async (q) => {
      const row = (
        await q("select * from projects where scope=$1 for share", [scope])
      ).rows[0];
      ensure(row, "未配置项目", 404);
      const journal = (
        await q(
          "select event,chain from journal where scope=$1 order by seq desc " +
            (full ? "" : "limit 120"),
          [scope],
        )
      ).rows;
      return {
        ...(row.state as State),
        head: row.head,
        version: row.version as number,
        journal: journal.map((j) => ({ ...j.event, chain: j.chain })),
      };
    });
  }
  async execute(a: Actor, key: string, op: string, b: any, version?: number) {
    const digest = hash([op, b]);
    const r = await this.tx(a.scope, async (q) => {
      const current = (
        await q("select * from projects where scope=$1 for update", [a.scope])
      ).rows[0];
      ensure(current, "未配置的项目", 403);
      const prior = (
        await q(
          "select * from requests where scope=$1 and actor=$2 and key=$3",
          [a.scope, a.id, key],
        )
      ).rows[0];
      if (prior) {
        ensure(prior.digest === digest, "幂等键已用于其他请求", 409);
        ensure(
          !["reserve", "release-checks", "grants"].includes(op),
          "授权请求不可重放，请先核对原结果",
          409,
        );
        return prior.response;
      }
      ensure(
        version === undefined || version === current.version,
        "其他成员已修改数据，请刷新",
        409,
      );
      const s: State = current.state,
        seq = current.version + 1;
      let result: any, error: any;
      const previous = canonical(s);
      try {
        result = run(s, a, op, b);
      } catch (e) {
        if (!(e instanceof Problem)) throw e;
        error = { message: e.message, status: e.status };
      }
      if (op === "expiry" && !result?.changed && !error)
        return { result, version: current.version };
      const state = error ? JSON.parse(previous) : s;
      const event = {
        scope: a.scope,
        seq,
        at: Date.now(),
        by: a.id,
        role: a.role,
        op,
        deployment:
          typeof b.deployment === "string" ? b.deployment : result?.id || "",
        request: digest,
        outcome: error
          ? "拒绝"
          : result?.allow === false || result?.active === false
            ? "阻断"
            : "已记录",
        detail:
          error?.message ||
          result?.reason ||
          result?.id ||
          result?.digest ||
          "",
        state: hash(state),
        prev: current.head,
      };
      const chain = hash(event);
      const response = { result, error, version: seq };
      await q(
        "update projects set version=$2, state=$3,head=$4 where scope=$1",
        [a.scope, seq, JSON.stringify(state), chain],
      );
      await q(
        "insert into journal(scope,seq,event,chain) values($1,$2,$3,$4)",
        [a.scope, seq, JSON.stringify(event), chain],
      );
      await q("insert into requests values($1,$2,$3,$4,$5)", [
        a.scope,
        a.id,
        key,
        digest,
        JSON.stringify(response),
      ]);
      return response;
    });
    if (r.error) throw new Problem(r.error.message, r.error.status);
    return r;
  }
  async drain(scope: string, send: (ev: any) => Promise<void>) {
    const rows = await this.tx(scope, (q) =>
      q(
        "select seq,event,chain from journal where scope=$1 and sent=false order by seq limit 50",
        [scope],
      ),
    );
    for (const r of rows.rows) {
      await send({ ...r.event, chain: r.chain });
      await this.tx(scope, (q) =>
        q("update journal set sent=true where scope=$1 and seq=$2", [
          scope,
          r.seq,
        ]),
      );
    }
  }
  async close() {
    await this.pool?.end();
    await this.embedded?.close();
    if (this.lock) {
      unlinkSync(this.lock);
      this.lock = undefined;
    }
  }
}
