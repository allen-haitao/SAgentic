import { actor, sampleProof, Store } from "../server/store";
import { randomUUID } from "node:crypto";
import { status } from "../server/model";
async function main() {
  const db = await new Store("memory://", true).init(),
    scope = "northstar/service";
  try {
    await db.initScope(scope);
    const d = (await db.read(scope)).deployments[0],
      m = d.manifests[0];
    const cmd = async (
      role: Parameters<typeof actor>[0],
      op: string,
      p: any,
    ) => {
      const { result } = await db.execute(
        { ...actor(role), bound: d.id, work: m.workload },
        randomUUID(),
        op,
        { ...p, deployment: d.id },
      );
      console.log(op, "→", status((await db.read(scope)).deployments[0]));
      return result;
    };
    await cmd("collector", "evidence-batches", sampleProof(d));
    const rev = await cmd("reviewer", "reviews", {
      digest: m.digest,
      note: "独立核实",
    });
    const dec = await cmd("owner", "decisions", {
      review: rev.id,
      choice: "Restrict",
      note: "仅合成任务",
    });
    const info = {
      env: m.env,
      target: m.target,
      digest: m.digest,
      decision: dec.id,
    };
    const p = await cmd("pipeline", "release-checks", info);
    await cmd("observer", "deployment-receipts", {
      ...info,
      permit: p.permit.id,
      ref: "fixture://ok",
      verified: true,
    });
    const task = await cmd("runtime", "grants", {
      manifest: m.digest,
      subject: "maya",
      tenant: m.tenant,
      ops: ["draft.create"],
      limit: 4,
      resource: "T-1042",
    });
    const a = await cmd("runtime", "actions", {
      task: task.id,
      op: "draft.create",
      cost: 1,
      route: "gateway",
      preconditions: "assigned",
      recipientVersion: "v1",
      target: "T-1042",
      contentHash: "1".repeat(64),
      requestKey: randomUUID(),
    });
    await cmd("runtime", "reserve", { ...a, action: a.id });
    await cmd("observer", "outcomes", {
      ...a,
      action: a.id,
      status: "结果未知",
      ref: "fixture://timeout",
    });
    await cmd("responder", "incidents", { title: "核对未知结果" });
    await cmd("observer", "outcomes", {
      ...a,
      action: a.id,
      status: "已接受",
      ref: "fixture://one",
    });
    console.log("审计事件", (await db.read(scope)).version);
  } finally {
    await db.close();
  }
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
