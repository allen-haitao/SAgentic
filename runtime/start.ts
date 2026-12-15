import { gateway } from "./gateway";
import { connector, connectorConfig, businessAPI, sandbox } from "./connector";
import { ensure } from "../server/engine";
export function start(mode: "gateway" | "connector") {
  const e = process.env;
  const fields = {
    guard: e.GUARD_URL!,
    deployment: e.DEPLOYMENT!,
    manifest: e.MANIFEST!,
    tenant: e.TENANT!,
    subject: e.SUBJECT!,
    runtime: e.RUNTIME_ID!,
    bridge: e.CONNECTOR_TOKEN!,
  };
  function create() {
    if (mode === "gateway") {
      ensure(!e.OBSERVER_SECRET && !e.BUSINESS_TOKEN, "网关禁止持有业务凭据");
      return gateway({
        ...fields,
        key: e.RUNTIME_SECRET!,
        token: e.GATEWAY_TOKEN!,
        connector: e.CONNECTOR_URL!,
      });
    }
    ensure(!e.RUNTIME_SECRET && !e.GATEWAY_TOKEN, "连接器禁止持有网关凭据");
    const c = connectorConfig.parse({
      ...fields,
      key: e.OBSERVER_SECRET,
      observer: e.OBSERVER_ID,
    });
    if (e.BUSINESS_URL)
      return connector(
        c,
        businessAPI(c, e.BUSINESS_URL, e.BUSINESS_TOKEN || ""),
      );
    ensure(
      e.NODE_ENV !== "production" && e.SANDBOX_TICKET && e.SANDBOX_DIR,
      "请配置权威业务服务",
    );
    return connector(c, sandbox(e.SANDBOX_TICKET, e.SANDBOX_DIR));
  }
  const port = Number(e.PORT || (mode === "gateway" ? 4320 : 4321));
  const server = create().listen(port, e.BIND || "127.0.0.1", () =>
    console.log(mode + " ready on " + port),
  );
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, () => server.close());
}
