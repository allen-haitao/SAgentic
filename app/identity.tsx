import React, { useEffect, useState } from "react";
type Rule = { group: string; role: string };
type Policy = {
  issuer: string;
  claim: string;
  callback: string;
  revision: number;
  rules: Rule[];
  members: { id: string; role: string }[];
  suspended: string[];
  sessions: { subject: string; role: string; total: number; expires: string }[];
  log: { by: string; at: number; op: string; subject?: string }[];
};
const labels: Record<string, string> = {
  map: "更新用户组",
  suspend: "停用",
  restore: "恢复",
  revoke: "撤销会话",
};
export function IdentityPanel({
  api,
  names,
}: {
  api: (path: string, body?: unknown) => Promise<any>;
  names: Record<string, string>;
}) {
  const [cfg, set] = useState<Policy>(),
    [group, setGroup] = useState(""),
    [role, setRole] = useState("engineer"),
    [subject, setSubject] = useState(""),
    [message, notify] = useState(""),
    [busy, lock] = useState(false);
  async function refresh(body?: object) {
    lock(true);
    try {
      if (body) await api("identity", { ...body, revision: cfg?.revision });
      set(await api("identity"));
      notify(body ? "更改已记录" : "");
      setGroup("");
      setSubject("");
    } catch (e) {
      notify((e as Error).message);
    } finally {
      lock(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);
  const row = {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap" as const,
    gap: 10,
    marginBlock: 12,
  };
  return (
    <div style={{ overflowWrap: "anywhere" }}>
      <div style={row}>
        <button disabled={busy} onClick={() => refresh()}>
          刷新身份配置
        </button>
        <span role="status">{message}</span>
      </div>
      {cfg && (
        <>
          <p>
            身份源 · {cfg.issuer}　组声明 · {cfg.claim}
          </p>
          <p>回调地址 · {cfg.callback}</p>
          <h3 style={{ marginTop: 22 }}>用户组映射 · V{cfg.revision}</h3>
          <p>
            明确指定的成员优先。修改映射会注销本项目所有通过用户组登录的会话。
          </p>
          {cfg.rules.map((r) => (
            <div key={r.group} style={row}>
              <b>{r.group}</b> → {names[r.role]}
              <button
                disabled={busy}
                onClick={() =>
                  refresh({
                    op: "map",
                    rules: cfg.rules.filter((v) => v !== r),
                  })
                }
              >
                移除
              </button>
            </div>
          ))}
          <form
            style={row}
            onSubmit={(e) => {
              e.preventDefault();
              void refresh({
                op: "map",
                rules: [
                  ...cfg.rules.filter((r) => r.group !== group.trim()),
                  { group: group.trim(), role },
                ],
              });
            }}
          >
            <input
              aria-label="OIDC 用户组"
              placeholder="OIDC 用户组"
              required
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            />
            <select
              aria-label="映射角色"
              value={role}
              onChange={(e) => setRole(e.target.value)}
            >
              {Object.keys(names)
                .filter((k) => k !== "admin")
                .map((k) => (
                  <option key={k} value={k}>
                    {names[k]}
                  </option>
                ))}
            </select>
            <button className="primary" disabled={busy || !group.trim()}>
              保存映射
            </button>
          </form>
          <h3>成员与会话</h3>
          {Array.from(
            new Set([
              ...cfg.members.map((m) => m.id),
              ...cfg.sessions.map((s) => s.subject),
              ...cfg.suspended,
            ]),
          ).map((id) => {
            const s = cfg.sessions.find((v) => v.subject === id),
              fixed = cfg.members.find((m) => m.id === id),
              op = cfg.suspended.includes(id) ? "restore" : "suspend";
            return (
              <div key={id} style={row}>
                <b>{id}</b>
                {names[fixed?.role || s?.role || ""]} ·{" "}
                {op === "restore"
                  ? "已停用"
                  : s
                    ? s.total +
                      " 个会话 · 最晚到期 " +
                      new Date(+s.expires).toLocaleString()
                    : "离线"}
                {s && (
                  <button
                    disabled={busy}
                    onClick={() => refresh({ op: "revoke", subject: id })}
                  >
                    撤销会话
                  </button>
                )}
                <button
                  disabled={busy}
                  onClick={() => refresh({ op, subject: id })}
                >
                  {labels[op]}
                </button>
              </div>
            );
          })}
          <form
            style={row}
            onSubmit={(e) => {
              e.preventDefault();
              void refresh({ op: "suspend", subject: subject.trim() });
            }}
          >
            <input
              placeholder="指定用户 sub"
              aria-label="指定用户 sub"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
            <button disabled={busy || !subject.trim()}>按标识停用</button>
          </form>
          <details>
            <summary>最近的身份变更</summary>
            {cfg.log.map((e) => (
              <p key={e.at}>
                {new Date(e.at).toLocaleString()} · {e.by} · {labels[e.op]}{" "}
                {e.subject}
              </p>
            ))}
          </details>
        </>
      )}
    </div>
  );
}
