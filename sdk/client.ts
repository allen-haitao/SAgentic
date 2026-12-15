export type Operation = "ticket.read" | "draft.create" | "message.send";
export interface Task {
  id: string;
  until: number;
  resource: string;
  ops: Operation[];
  limit: number;
}
export interface Command {
  task: string;
  resource: string;
  version: string;
  requestKey: string;
  op: Operation;
  text?: string;
}
export interface Result {
  action: string;
  digest: string;
  status:
    | "待审批"
    | "已批准"
    | "已接受"
    | "已拒绝"
    | "执行中"
    | "结果未知"
    | "已失效";
  ref?: string;
  data?: unknown;
}
export class AgentGuard {
  constructor(
    private base: string,
    private token: string,
  ) {
    const url = new URL(base);
    if (
      url.origin !== base ||
      !(
        url.protocol === "https:" ||
        (url.protocol === "http:" && url.hostname === "127.0.0.1")
      ) ||
      token.length < 32
    )
      throw Error("Invalid gateway or credential");
  }
  private async send<T>(path: string, input: object): Promise<T> {
    const res = await fetch(this.base + "/v1/" + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        authorization: "Bearer " + this.token,
      },
      redirect: "error",
      signal: AbortSignal.timeout(45000),
      body: JSON.stringify(input),
    });
    if (!res.ok)
      throw Error(
        "Gateway HTTP " +
          res.status +
          ". Reconcile uncertain outcomes before retry.",
      );
    return res.json();
  }
  grant(resource: string, ops: Operation[], limit = 1) {
    return this.send<Task>("grant", { resource, ops, limit });
  }
  model(input: {
    task: string;
    requestKey: string;
    alias: string;
    prompt: string;
    maxOutput: number;
  }) {
    return this.send<{
      id: string;
      alias: string;
      text: string;
      untrusted: true;
      usage: { input: number; output: number };
    }>("model", input);
  }
  modelStatus(task: string, requestKey: string) {
    return this.send<{
      id: string;
      at: number;
      state: "预留中" | "已结算" | "结果未知" | "已拦截";
      charge: number;
    }>("model/status", { task, requestKey });
  }
  execute(command: Command) {
    return this.send<Result>("execute", command);
  }
  reconcile(requestKey: string) {
    return this.send<Result>("reconcile", { requestKey });
  }
}
