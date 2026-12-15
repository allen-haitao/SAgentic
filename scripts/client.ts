import { createHmac, randomUUID } from "node:crypto";
import { canonical, Problem } from "../server/engine";
export interface Envelope {
  time: number;
  source: string;
  path: string;
  key: string;
  body: any;
}
export function envelope(
  source: string,
  operation: string,
  body: unknown,
  key: string = randomUUID(),
): Envelope {
  return { time: Date.now(), source, path: "/api/v1/" + operation, key, body };
}
export function sign(secret: string, e: Envelope, approved = false) {
  const payload = [e.time, e.source, e.path, e.key, e.body];
  return createHmac("sha256", secret)
    .update(canonical(approved ? ["approved", ...payload] : payload))
    .digest("hex");
}
export async function post(
  base: string,
  e: Envelope,
  secret: string,
  attest?: { id: string; mac: string },
) {
  if (!/^https:\/\//.test(base) && !base.startsWith("http://127.0.0.1:"))
    throw Error("Only HTTPS or local test URLs allowed");
  if (secret.length < 32) throw Error("Service secret is missing or too short");
  return relay(base, e, sign(secret, e), attest);
}
export async function relay(
  base: string,
  e: Envelope,
  signature: string,
  attest?: { id: string; mac: string },
) {
  const url = new URL(base);
  if (
    url.origin !== base ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" && url.hostname === "127.0.0.1")
    )
  )
    throw Error("Unsafe control URL");
  const res = await fetch(base + e.path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      "content-type": "application/json",
      "x-time": String(e.time),
      "x-source": e.source,
      "idempotency-key": e.key,
      "x-signature": signature,
      ...(attest
        ? { "x-authority": attest.id, "x-authority-signature": attest.mac }
        : {}),
    },
    body: JSON.stringify(e.body),
  });
  const payload = await res.json();
  if (!res.ok)
    throw new Problem(payload.message || String(res.status), res.status);
  return payload.result;
}
