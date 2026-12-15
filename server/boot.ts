import { secrets } from "./secrets";
async function boot() {
  const mode = process.argv[2] || "control";
  if (
    mode !== "control" &&
    mode !== "connector" &&
    mode !== "gateway" &&
    mode !== "migrate"
  )
    throw Error();
  await secrets(mode === "migrate" ? "control" : mode);
  if (mode === "migrate") {
    if (
      !process.env.GUARD_ENTERPRISE ||
      !process.env.DATABASE_URL?.startsWith("postgres")
    )
      throw Error();
    const { Store } = await import("./store");
    const db = new Store();
    try {
      await db.init();
      console.log("Database schema is current");
    } finally {
      await db.close();
    }
  } else if (mode === "control") await import("./main");
  else (await import("../runtime/start")).start(mode);
}
boot().catch(() => {
  console.error("启动失败，请检查服务配置与密钥来源");
  process.exitCode = 1;
});
