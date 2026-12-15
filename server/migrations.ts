import { hash, ensure } from "./engine";
export type Query = (sql: string, params?: any[]) => Promise<{ rows: any[] }>;
const migrations = [
  [
    "CREATE TABLE IF NOT EXISTS projects(scope text primary key, version integer not null, state jsonb not null, head text not null)",
    "CREATE TABLE IF NOT EXISTS journal(scope text not null, seq integer not null, event jsonb not null, chain text not null, sent boolean default false, primary key(scope,seq))",
    "CREATE TABLE IF NOT EXISTS requests(scope text not null, actor text not null, key text not null, digest text not null, response jsonb not null, primary key(scope,actor,key))",
    ...["projects", "journal", "requests"].flatMap((table) => [
      "ALTER TABLE " + table + " ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE " + table + " FORCE ROW LEVEL SECURITY",
      "DROP POLICY IF EXISTS project_scope ON " + table,
      "CREATE POLICY project_scope ON " +
        table +
        " USING (scope=current_setting('guard.scope',true)) WITH CHECK (scope=current_setting('guard.scope',true))",
    ]),
  ],
  [
    "CREATE TABLE guard_login (token text primary key, kind text not null check(kind in ('session','flow')), scope text not null, subject text not null, expires bigint not null, payload jsonb not null)",
    "CREATE INDEX guard_expiry ON guard_login(expires)",
    "CREATE INDEX guard_subject ON guard_login(scope,subject)",
    "CREATE TABLE guard_access (scope text primary key, revision int not null, rules jsonb not null, suspended jsonb not null)",
    "CREATE TABLE guard_access_log (scope text not null, revision int not null, event jsonb not null, primary key(scope,revision))",
    ...["guard_access", "guard_access_log"].flatMap((table) => [
      "ALTER TABLE " + table + " ENABLE ROW LEVEL SECURITY",
      "ALTER TABLE " + table + " FORCE ROW LEVEL SECURITY",
      "CREATE POLICY project_scope ON " +
        table +
        " USING (scope=current_setting('guard.scope',true)) WITH CHECK (scope=current_setting('guard.scope',true))",
    ]),
  ],
];
export async function migrate(q: Query) {
  await q("SELECT pg_advisory_xact_lock(475061)");
  await q(
    "CREATE TABLE IF NOT EXISTS guard_migrations (version integer primary key, checksum text not null, applied timestamptz not null default now())",
  );
  const rows = (
    await q("SELECT version,checksum FROM guard_migrations ORDER BY version")
  ).rows;
  ensure(rows.length <= migrations.length, "数据库版本高于当前程序");
  for (const [i, sql] of migrations.entries()) {
    const checksum = hash(sql);
    if (rows[i]) {
      ensure(
        rows[i].version === i + 1 && rows[i].checksum === checksum,
        "迁移历史不一致",
      );
      continue;
    }
    for (const statement of sql) await q(statement);
    await q("INSERT INTO guard_migrations(version,checksum) VALUES($1,$2)", [
      i + 1,
      checksum,
    ]);
  }
}
