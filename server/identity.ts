import { randomBytes } from "node:crypto";
import { z } from "zod";
import { allow, ensure, hash } from "./engine";
import type { Actor } from "./model";
import type { Store } from "./store";
import type { Query } from "./migrations";

const token = () => randomBytes(32).toString("base64url");
const field = z
  .string()
  .min(1)
  .max(255)
  .refine((x) => x === x.trim() && !/[\x00-\x1f]/.test(x));
const rule = z
  .object({
    group: field,
    role: z.enum(["engineer", "reviewer", "owner", "auditor", "responder"]),
  })
  .strict();
const update = z.discriminatedUnion("op", [
  z
    .object({
      op: z.literal("map"),
      rules: z.array(rule).max(100),
      revision: z.number().int(),
    })
    .strict(),
  z
    .object({
      op: z.enum(["suspend", "restore", "revoke"]),
      subject: field,
      revision: z.number().int(),
    })
    .strict(),
]);
type Access = {
  revision: number;
  rules: z.infer<typeof rule>[];
  suspended: string[];
};
type Flow = { verifier: string; nonce: string };
async function access(q: Query, scope: string, write = false): Promise<Access> {
  await q(
    "INSERT INTO guard_access VALUES($1,0,'[]','[]') ON CONFLICT DO NOTHING",
    [scope],
  );
  return (
    await q(
      "SELECT revision,rules,suspended FROM guard_access WHERE scope=$1 FOR " +
        (write ? "UPDATE" : "SHARE"),
      [scope],
    )
  ).rows[0];
}
export class Identity {
  constructor(
    private db: Store,
    private members: Actor[],
    private machines: string[],
    private scopes: string[],
    private realm: string,
  ) {}
  private fingerprint() {
    return hash([this.realm, this.members, this.machines, this.scopes]);
  }
  async flow(f: Flow) {
    const key = token();
    await this.db.tx("login", (q) =>
      q("INSERT INTO guard_login VALUES($1,'flow','','',$2,$3)", [
        hash(key),
        Date.now() + 300000,
        JSON.stringify({ ...f, realm: this.fingerprint() }),
      ]),
    );
    return key;
  }
  async consume(key: string): Promise<Flow | undefined> {
    return this.db.tx("login", async (q) => {
      const f = (
        await q(
          "DELETE FROM guard_login WHERE token=$1 AND kind='flow' AND expires>$2 RETURNING payload",
          [hash(key), Date.now()],
        )
      ).rows[0]?.payload;
      if (f?.realm === this.fingerprint()) return f;
    });
  }
  async login(id: string, groups: string[], expiry: number, old = "") {
    field.parse(id);
    ensure(id !== "scheduler" && !this.machines.includes(id), "身份冲突", 403);
    const fixed = this.members.find((m) => m.id === id);
    const matches: Actor[] = [];
    if (fixed) matches.push(fixed);
    else
      for (const scope of this.scopes) {
        const cfg = await this.db.tx(scope, (q) => access(q, scope));
        for (const r of cfg.rules)
          if (groups.includes(r.group))
            matches.push({ id, name: id, role: r.role, scope });
      }
    ensure(matches.length === 1, "未匹配唯一项目角色，请联系管理员", 403);
    const who = matches[0],
      key = token(),
      until = Math.min(expiry, Date.now() + 3600000);
    await this.db.tx(who.scope, async (q) => {
      const cfg = await access(q, who.scope);
      ensure(
        until > Date.now() && !cfg.suspended.includes(id),
        "账户已停用或身份过期",
        403,
      );
      if (!fixed) {
        const matched = cfg.rules.filter((r) => groups.includes(r.group));
        ensure(
          matched.length === 1 && matched[0].role === who.role,
          "登录策略已更改",
          403,
        );
      }
      await q("DELETE FROM guard_login WHERE token=$1 AND kind='session'", [
        hash(old),
      ]);
      await q("INSERT INTO guard_login VALUES($1,'session',$2,$3,$4,$5)", [
        hash(key),
        who.scope,
        id,
        until,
        JSON.stringify({ who, realm: this.fingerprint(), mapped: !fixed }),
      ]);
    });
    return { key, until };
  }
  async current(key: string): Promise<Actor | undefined> {
    if (!key) return;
    return this.db.tx("login", async (q) => {
      const data = (
        await q(
          "SELECT payload FROM guard_login WHERE token=$1 AND kind='session' AND expires>$2",
          [hash(key), Date.now()],
        )
      ).rows[0]?.payload;
      if (data?.realm === this.fingerprint()) return data.who;
    });
  }
  async logout(key: string) {
    await this.db.tx("login", (q) =>
      q("DELETE FROM guard_login WHERE token=$1 AND kind='session'", [
        hash(key),
      ]),
    );
  }
  async clean() {
    await this.db.tx("login", (q) =>
      q("DELETE FROM guard_login WHERE expires<=$1", [Date.now()]),
    );
  }
  async inspect(a: Actor) {
    allow(a, "admin");
    const scope = a.scope;
    return this.db.tx(scope, async (q) => {
      const config = await access(q, scope);
      const sessions = (
        await q(
          "SELECT subject, payload->'who'->>'role' as role, count(*)::int as total,max(expires)::text as expires FROM guard_login WHERE scope=$1 AND kind='session' AND expires>$2 GROUP BY subject,role ORDER BY subject",
          [scope, Date.now()],
        )
      ).rows;
      const log = (
        await q(
          "SELECT event FROM guard_access_log WHERE scope=$1 ORDER BY revision DESC LIMIT 20",
          [scope],
        )
      ).rows.map((r) => r.event);
      return {
        ...config,
        log,
        sessions,
        members: this.members
          .filter((m) => m.scope === scope)
          .map(({ id, role }) => ({ id, role })),
      };
    });
  }
  async change(a: Actor, raw: unknown) {
    allow(a, "admin");
    const b = update.parse(raw),
      scope = a.scope;
    await this.db.tx(scope, async (q) => {
      const cfg = await access(q, scope, true);
      ensure(cfg.revision === b.revision, "策略已更新，请刷新", 409);
      ensure(!cfg.suspended.includes(a.id), "账户已停用", 403);
      if (b.op === "map") {
        ensure(
          new Set(b.rules.map((r) => r.group)).size === b.rules.length,
          "用户组重复",
        );
        cfg.rules = b.rules;
        await q(
          "DELETE FROM guard_login WHERE scope=$1 AND kind='session' AND payload->>'mapped'='true'",
          [scope],
        );
      } else {
        ensure(b.subject !== a.id, "不能对当前管理员执行此操作", 403);
        const users = new Set(cfg.suspended);
        if (b.op === "suspend") users.add(b.subject);
        if (b.op === "restore") users.delete(b.subject);
        cfg.suspended = [...users];
        await q(
          "DELETE FROM guard_login WHERE scope=$1 AND subject=$2 AND kind='session'",
          [scope, b.subject],
        );
      }
      await q(
        "UPDATE guard_access SET revision=revision+1,rules=$2,suspended=$3 WHERE scope=$1",
        [scope, JSON.stringify(cfg.rules), JSON.stringify(cfg.suspended)],
      );
      await q("INSERT INTO guard_access_log VALUES($1,$2,$3)", [
        scope,
        cfg.revision + 1,
        JSON.stringify({ ...b, by: a.id, at: Date.now() }),
      ]);
    });
  }
}
