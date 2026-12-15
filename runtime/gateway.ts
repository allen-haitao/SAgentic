import { modelInput, statusInput } from "../server/modelGateway";
import { z } from "zod";
import { envelope, sign, post } from "../scripts/client";
import { ensure } from "../server/engine";
import {
  common,
  origin,
  grant,
  grantBody,
  effect,
  actionBody,
  reserveBody,
  request,
  service,
} from "./protocol";

export const gatewayConfig = common.extend({
  connector: origin,
  token: z.string().min(32),
  key: z.string().min(32),
});
export function gateway(input: z.input<typeof gatewayConfig>) {
  const c = gatewayConfig.parse(input);
  ensure(new Set([c.key, c.token, c.bridge]).size === 3, "网关凭据必须独立");
  const forward = (path: string, body: unknown, extra: object) => {
    const e = envelope(c.runtime, path, body);
    return request(c.connector, "/" + path, c.bridge, {
      envelope: e,
      signature: sign(c.key, e),
      ...extra,
    });
  };
  async function execute(raw: unknown) {
    const e = effect.parse(raw);
    const packet = envelope(c.runtime, "actions", {
      deployment: c.deployment,
      manifest: c.manifest,
      subject: c.subject,
      ...actionBody(c, e),
    });
    const a = await post(c.guard, packet, c.key);
    ensure(
      a.id &&
        a.digest &&
        a.requestKey === e.requestKey &&
        a.task === e.task &&
        a.contentHash === actionBody(c, e).contentHash,
      "动作不匹配",
      409,
    );
    if (a.status !== "已批准")
      return {
        action: a.id,
        digest: a.digest,
        status: a.status,
        ref: a.receipt,
      };
    return forward("reserve", reserveBody(c, e, a.id, a.digest), {
      effect: e,
      action: a.id,
      digest: a.digest,
    });
  }
  function modelRequest(op: string, input: object) {
    return post(
      c.guard,
      envelope(c.runtime, op, {
        ...input,
        deployment: c.deployment,
        manifest: c.manifest,
        subject: c.subject,
        tenant: c.tenant,
      }),
      c.key,
    );
  }
  return service(c.token, {
    "/v1/grant": async (raw) => {
      const g = grant.parse(raw);
      return forward("grants", grantBody(c, g), { grant: g });
    },
    "/v1/model": (raw) => modelRequest("model-call", modelInput.parse(raw)),
    "/v1/model/status": (raw) =>
      modelRequest("model-status", statusInput.parse(raw)),
    "/v1/execute": execute,
    "/v1/reconcile": async (raw) => {
      const input = z
        .object({
          requestKey: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/),
        })
        .strict()
        .parse(raw);
      return request(c.connector, "/reconcile", c.bridge, input);
    },
  });
}
