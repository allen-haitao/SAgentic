import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { envelope, post } from "./client";
import { config, hash } from "../server/engine";
import { baseConfig } from "../server/model";
export function collect(root: string) {
  const items: any[] = [];
  for (const file of readdirSync(root).sort()) {
    if (!file.endsWith(".json")) continue;
    const f = join(root, file),
      st = lstatSync(f);
    if (!st.isFile() || st.size > 4_000_000) continue;
    const doc = JSON.parse(readFileSync(f, "utf8"));
    for (const v of Array.isArray(doc.items) ? doc.items : [doc]) {
      if (v.config) {
        items.push({
          name: v.name,
          linked: v.linked,
          config: config.parse(v.config),
        });
        continue;
      }
      const tags = v.metadata?.annotations || {};
      if (
        !["Deployment", "StatefulSet", "Job", "CronJob"].includes(v.kind) ||
        tags["agent-guard/enabled"] !== "true"
      )
        continue;
      const pod = (v.spec?.jobTemplate?.spec || v.spec)?.template?.spec;
      if (!pod?.containers?.length) throw Error("Missing pod spec");
      const declared = JSON.parse(tags["agent-guard/manifest"] || "{}");
      const c = config.parse({
        ...baseConfig(),
        ...declared,
        artifact: hash(pod),
        workload: pod.serviceAccountName || "default",
        target: (v.metadata.namespace || "default") + "/" + v.metadata.name,
      });
      items.push({
        name: tags["agent-guard/name"] || c.target,
        config: c,
        linked: tags["agent-guard/id"],
      });
    }
  }
  return items;
}
async function scan() {
  const { GUARD_URL, GUARD_SOURCE, GUARD_SECRET } = process.env;
  const items = collect(process.argv[2] || "examples");
  if (process.argv.includes("--dry-run"))
    return console.log(JSON.stringify({ items }, null, 2));
  if (!GUARD_URL || !GUARD_SOURCE || !GUARD_SECRET)
    throw Error("Set GUARD_URL, GUARD_SOURCE and GUARD_SECRET");
  for (let i = 0; i < items.length; i += 50)
    console.log(
      await post(
        GUARD_URL,
        envelope(GUARD_SOURCE, "discovery", { items: items.slice(i, i + 50) }),
        GUARD_SECRET,
      ),
    );
}
if (process.argv[1]?.endsWith("discover.ts")) {
  const every = Number(process.env.SCAN_INTERVAL || 0);
  const loop = async () => {
    try {
      await scan();
    } catch (e: any) {
      console.error(e.message);
      process.exitCode = 1;
    } finally {
      if (every >= 30) setTimeout(loop, every * 1000);
    }
  };
  void loop();
}
