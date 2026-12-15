import express, { type Request, type Response } from "express";
import { z } from "zod";
import { timingSafeEqual } from "node:crypto";
import { Problem, hash } from "../server/engine";
export const field = z.string().trim().min(1).max(96);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/);
const secret = z.string().min(32);
export const origin = z
  .string()
  .url()
  .refine((v) => {
    const u = new URL(v);
    return (
      v === u.origin &&
      (u.protocol === "https:" ||
        (u.protocol === "http:" && u.hostname === "127.0.0.1"))
    );
  });
export const common = z.object({
  guard: origin,
  deployment: id,
  manifest: z.string().regex(/^[a-f0-9]{64}$/),
  runtime: id,
  tenant: field,
  subject: field,
  bridge: secret,
});
export type Common = z.infer<typeof common>;
export const operation = z.enum([
  "ticket.read",
  "draft.create",
  "message.send",
]);
export const grant = z
  .object({
    resource: id,
    ops: z.array(operation).min(1).max(3),
    limit: z.number().int().min(1).max(10000),
  })
  .strict();
export const effect = z
  .object({
    task: id,
    requestKey: id,
    resource: id,
    version: id,
    op: operation,
    text: z.string().min(1).max(16000).optional(),
  })
  .strict()
  .refine((e) =>
    e.op === "ticket.read" ? e.text === undefined : !!e.text?.trim(),
  );
export type Effect = z.infer<typeof effect>;
export function grantBody(c: Common, g: z.infer<typeof grant>) {
  return {
    ...g,
    deployment: c.deployment,
    tenant: c.tenant,
    subject: c.subject,
    manifest: c.manifest,
  };
}
export function actionBody(c: Common, e: Effect) {
  return {
    task: e.task,
    op: e.op,
    target: e.resource,
    contentHash: hash([c.deployment, c.tenant, c.subject, c.manifest, e]),
    preconditions: "version=" + e.version,
    recipientVersion: e.version,
    route: "gateway",
    cost: 1,
    requestKey: e.requestKey,
  };
}
export function reserveBody(
  c: Common,
  e: Effect,
  action: string,
  digest: string,
) {
  const { contentHash, target, preconditions, recipientVersion, route, cost } =
    actionBody(c, e);
  return {
    deployment: c.deployment,
    action,
    digest,
    contentHash,
    target,
    preconditions,
    recipientVersion,
    route,
    context: {
      subject: c.subject,
      tenant: c.tenant,
      manifest: c.manifest,
      op: e.op,
      requestKey: e.requestKey,
      task: e.task,
      cost,
    },
  };
}
export async function request(
  base: string,
  path: string,
  token: string,
  data: unknown,
) {
  const res = await fetch(origin.parse(base) + path, {
    method: "POST",
    headers: {
      authorization: "Bearer " + token,
      "content-type": "application/json",
    },
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify(data),
  });
  if (!res.ok)
    throw new Problem(
      "下游服务拒绝请求或不可用",
      res.status >= 500 ? 503 : res.status,
    );
  return res.json();
}
export function service(
  token: string,
  routes: Record<string, (obj: unknown) => Promise<unknown>>,
) {
  const app = express();
  app.disable("x-powered-by");
  const expected = Buffer.from("Bearer " + secret.parse(token));
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    const got = Buffer.from(req.header("authorization") || "");
    if (got.length !== expected.length || !timingSafeEqual(got, expected))
      return res.status(401).json({ error: "unauthorized" });
    if (!req.is("application/json"))
      return res.status(415).json({ error: "json required" });
    next();
  });
  app.use(express.json({ limit: "96kb" }));
  for (const [path, handler] of Object.entries(routes))
    app.post(path, async (req, res) => {
      res.json(await handler(req.body));
    });
  app.use(
    (e: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
      const code =
        e instanceof Problem
          ? e.status
          : e instanceof z.ZodError || e instanceof SyntaxError
            ? 400
            : 503;
      res
        .status(code)
        .json({ error: code === 503 ? "unavailable" : "rejected" });
    },
  );
  return app;
}
