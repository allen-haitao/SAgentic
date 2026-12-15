import { readFile } from "node:fs/promises";
const allowed = {
  control: [
    "DATABASE_URL",
    "SIGNING_KEY",
    "OIDC_SECRET",
    "AGENT_KEYS",
    "AI_KEY",
    "MODEL_PROVIDERS",
    "EVENT_WEBHOOK",
  ],
  gateway: ["RUNTIME_SECRET", "GATEWAY_TOKEN", "CONNECTOR_TOKEN"],
  connector: ["OBSERVER_SECRET", "CONNECTOR_TOKEN", "BUSINESS_TOKEN"],
};
export async function secrets(
  service: keyof typeof allowed,
  env = process.env,
) {
  let data: Record<string, unknown> = {};
  if (env.VAULT_KV_URL) {
    const url = new URL(env.VAULT_KV_URL);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !env.VAULT_TOKEN_FILE
    )
      throw Error("Vault 配置无效");
    const token = (await readFile(env.VAULT_TOKEN_FILE, "utf8")).trim();
    if (!token) throw Error("缺少 Vault 令牌");
    const res = await fetch(url, {
      headers: { "X-Vault-Token": token },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw Error("无法加载 Vault KV");
    data = (await res.json()).data.data;
    if (
      !Object.keys(data).length ||
      Object.keys(data).some((k) => !allowed[service].includes(k))
    )
      throw Error("Vault 密钥与服务不匹配");
  }
  for (const name of allowed[service]) {
    const path = env[name + "_FILE"];
    if (!Object.hasOwn(data, name) && !path) continue;
    if (env[name] || (path && Object.hasOwn(data, name)))
      throw Error(name + " 存在多个来源");
    const value = path ? await readFile(path, "utf8") : data[name];
    if (typeof value !== "string" || !value.trim()) throw Error(name + " 为空");
    env[name] = value.trim();
  }
}
