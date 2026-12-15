import { envelope, post } from "./client";
import { readFileSync } from "node:fs";
async function main() {
  const { GUARD_URL, GUARD_SOURCE, GUARD_SECRET } = process.env;
  if (!GUARD_URL || !GUARD_SOURCE || !GUARD_SECRET)
    throw Error("Missing client settings");
  const op = process.argv[2];
  if (
    ![
      "release-checks",
      "deployment-receipts",
      "evidence-batches",
      "manifests",
      "outcomes",
    ].includes(op)
  )
    throw Error("Invalid operation");
  const input = JSON.parse(readFileSync(process.argv[3], "utf8"));
  const result = await post(
    GUARD_URL,
    envelope(GUARD_SOURCE, op, input, process.env.REQUEST_ID),
    GUARD_SECRET,
  );
  console.log(JSON.stringify(result));
  if (
    op === "release-checks" &&
    (!result.allow ||
      result.permit?.digest !== input.digest ||
      !(result.permit?.until > Date.now()))
  )
    process.exitCode = 2;
  if (
    (op === "deployment-receipts" && !result.active) ||
    result.rejected?.length
  )
    process.exitCode = 2;
}
main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
