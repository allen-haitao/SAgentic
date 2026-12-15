import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import { hash, canonical } from "../server/engine";
export function verifyExport(file: any, key?: string) {
  const { data, signature } = file;
  if (
    key &&
    signature !==
      createHmac("sha256", key).update(canonical(data)).digest("hex")
  )
    throw Error("导出签名不一致");
  const { journal, version, head, exportedAt, exportedBy, ...state } = data;
  let root = "GENESIS",
    seq = 0;
  for (const { chain, ...record } of [...journal].reverse()) {
    if (hash(record) !== chain || record.prev !== root || record.seq !== ++seq)
      throw Error("审计链不连续");
    root = chain;
  }
  if (
    seq !== version ||
    head !== root ||
    (seq && hash(state) !== journal[0].state)
  )
    throw Error("快照与链头不一致");
  return { seq, root, verifiedSignature: !!key };
}
if (process.argv[1]?.endsWith("verify.ts"))
  console.log(
    verifyExport(
      JSON.parse(readFileSync(process.argv[2], "utf8")),
      process.env.SIGNING_KEY,
    ),
  );
