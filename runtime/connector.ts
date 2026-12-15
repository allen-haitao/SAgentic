import { z } from "zod";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ensure, canonical, hash } from "../server/engine";
import { sign, post, envelope, relay, type Envelope } from "../scripts/client";
import {
  common,
  origin,
  grant,
  grantBody,
  effect,
  field,
  operation,
  reserveBody,
  request,
  service,
  type Effect,
} from "./protocol";
export const connectorConfig = common.extend({
  observer: field,
  key: z.string().min(32),
});
type Config = z.infer<typeof connectorConfig>;
const proof = z.object({
  envelope: z
    .object({
      source: field,
      time: z.number().int(),
      path: field,
      key: z.string().uuid(),
      body: z.record(z.string(), z.unknown()),
    })
    .strict(),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
const intent = proof
  .extend({ effect, action: field, digest: z.string().regex(/^[0-9a-f]{64}$/) })
  .strict();
const assignment = z.object({
  tenant: field,
  subject: field,
  resource: field,
  version: field,
  ops: z.array(operation),
  limit: z.number().int().positive(),
});
type Assignment = z.infer<typeof assignment>;
const record = z.object({
  requestKey: field,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  status: z.enum(["已接受", "已拒绝"]),
  ref: z.string().trim().min(1).max(450),
  data: z.unknown().optional(),
});
type Receipt = z.infer<typeof record>;
export interface Business {
  lookup(resource: string): Promise<Assignment>;
  execute(effect: Effect, digest: string, until: number): Promise<Receipt>;
  receipt(requestKey: string): Promise<Receipt>;
}
export function businessAPI(c: Config, url: string, token: string): Business {
  const base = origin.parse(url);
  ensure(
    token.length >= 32 && token !== c.bridge && token !== c.key,
    "业务密钥无效",
  );
  const call = (path: string, body: object) =>
    request(base, path, token, {
      tenant: c.tenant,
      subject: c.subject,
      deployment: c.deployment,
      ...body,
    });
  return {
    lookup: async (resource) =>
      assignment.parse(await call("/access", { resource })),
    execute: async (effect, digest, until) =>
      record.parse(await call("/execute", { effect, digest, until })),
    receipt: async (requestKey) =>
      record.parse(await call("/receipt", { requestKey })),
  };
}
// A local ticket and durable drafts for integration tests. No delivery transport.
export function sandbox(file: string, dir: string): Business {
  const ticket = async () =>
    assignment
      .extend({ title: field })
      .parse(JSON.parse(await readFile(file, "utf8")));
  const path = (key: string) => join(dir, hash(key) + ".json");
  return {
    lookup: async () => ticket(),
    async execute(e, digest, until) {
      const t = await ticket();
      ensure(
        t.resource === e.resource &&
          t.version === e.version &&
          t.ops.includes(e.op) &&
          e.op !== "message.send",
        "沙箱只支持工单与草稿",
        403,
      );
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const r: Receipt = {
        requestKey: e.requestKey,
        digest,
        status: "已接受",
        ref: "sandbox://" + hash(e.requestKey),
        data:
          e.op === "ticket.read"
            ? { title: t.title, version: t.version }
            : undefined,
      };
      ensure(Date.now() < until, "预留过期", 409);
      await writeFile(
        path(e.requestKey),
        JSON.stringify({ ...r, draft: e.text }),
        { flag: "wx", mode: 0o600 },
      );
      return r;
    },
    async receipt(key) {
      return record.parse(JSON.parse(await readFile(path(key), "utf8")));
    },
  };
}
export function connector(input: Config, business: Business) {
  const c = connectorConfig.parse(input);
  ensure(c.observer !== c.runtime && c.key !== c.bridge, "观察者身份必须独立");
  const observe = (op: string, body: object) =>
    post(
      c.guard,
      envelope(c.observer, op, { deployment: c.deployment, ...body }),
      c.key,
    );
  async function authorize(
    resource: string,
    ops: string[],
    limit: number,
    version?: string,
  ) {
    const a = assignment.parse(await business.lookup(resource));
    ensure(
      c.tenant === a.tenant &&
        c.subject === a.subject &&
        a.resource === resource &&
        limit <= a.limit &&
        ops.every((op) => a.ops.includes(op as Effect["op"])) &&
        (!version || version === a.version),
      "业务授权或版本无效",
      403,
    );
  }
  async function submit(
    s: { envelope: Envelope; signature: string },
    op: string,
    body: object,
  ) {
    const e = s.envelope;
    ensure(
      e.source === c.runtime &&
        e.path === "/api/v1/" + op &&
        Math.abs(Date.now() - e.time) < 30000 &&
        canonical(e.body) === canonical(body),
      "签署内容不匹配",
      403,
    );
    return relay(c.guard, e, s.signature, {
      id: c.observer,
      mac: sign(c.key, e, true),
    });
  }
  async function settle(
    action: string,
    digest: string,
    key: string,
    r?: Receipt,
  ) {
    const status = r?.status || "结果未知",
      ref = r?.ref || "pending://" + hash(key);
    const x = await observe("outcomes", {
      action,
      digest,
      requestKey: key,
      status,
      ref,
    });
    ensure(
      x.id === action && x.digest === digest && x.status === status,
      "回执未确认",
      503,
    );
    return {
      action,
      digest,
      status,
      ref,
      data: status === "已接受" ? r?.data : undefined,
    };
  }
  function verifyReceipt(r: Receipt, key: string, digest: string) {
    const checked = record.parse(r);
    ensure(
      checked.requestKey === key && checked.digest === digest,
      "回执与执行请求不符",
      409,
    );
    return checked;
  }
  return service(c.bridge, {
    "/grants": async (raw) => {
      const s = proof.extend({ grant }).strict().parse(raw),
        g = s.grant;
      await authorize(g.resource, g.ops, g.limit);
      return submit(s, "grants", grantBody(c, g));
    },
    "/reserve": async (raw) => {
      const s = intent.parse(raw),
        e = s.effect;
      await authorize(e.resource, [e.op], 1, e.version);
      const permit = await submit(
        s,
        "reserve",
        reserveBody(c, e, s.action, s.digest),
      );
      ensure(
        permit.allow === true &&
          permit.id === s.action &&
          permit.digest === s.digest &&
          permit.requestKey === e.requestKey,
        "未获执行许可",
        403,
      );
      ensure(
        Number.isSafeInteger(permit.until) && Date.now() < permit.until,
        "预留过期",
        409,
      );
      let r: Receipt;
      try {
        r = verifyReceipt(
          await business.execute(e, s.digest, permit.until),
          e.requestKey,
          s.digest,
        );
      } catch {
        // A timeout can occur after the provider committed. Never submit twice.
        return settle(s.action, s.digest, e.requestKey);
      }
      return settle(s.action, s.digest, e.requestKey, r);
    },
    "/reconcile": async (raw) => {
      const { requestKey } = z
        .object({ requestKey: field })
        .strict()
        .parse(raw);
      const x = await observe("receipt-check", {
        manifest: c.manifest,
        tenant: c.tenant,
        subject: c.subject,
        runtime: c.runtime,
        requestKey,
      });
      if (!["执行中", "结果未知"].includes(x.status)) return x;
      const r = verifyReceipt(
        await business.receipt(requestKey),
        requestKey,
        x.digest,
      );
      return settle(x.action, x.digest, requestKey, { ...r, data: undefined });
    },
  });
}
