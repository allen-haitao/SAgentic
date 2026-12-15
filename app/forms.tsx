"use client";
import React, { useState } from "react";
import {
  baseConfig,
  type Config,
  type Deployment,
  type Manifest,
} from "../server/model";
import { X, ArrowRight } from "lucide-react";
export type Field = [string, string, (string | string[])?, string?];
export function Form({
  title,
  fields,
  submit,
  close,
  caption,
  children,
  action = "保存",
  busy,
}: {
  title: string;
  children?: React.ReactNode;
  fields: Field[];
  submit: (v: any) => Promise<void>;
  close: () => void;
  caption?: string;
  action?: string;
  busy: boolean;
}) {
  return (
    <div className="shade">
      <form
        className="drawer"
        onSubmit={(e) => {
          e.preventDefault();
          const o = Object.fromEntries(new FormData(e.currentTarget));
          void submit(o);
        }}
      >
        <div className="between">
          <h2>{title}</h2>
          <button type="button" aria-label="关闭" onClick={close}>
            <X />
          </button>
        </div>
        {caption && <p className="hint">{caption}</p>}
        {children}
        <div className="fields">
          {fields.map(([k, l, t, v]) => (
            <label key={k}>
              {l}
              {Array.isArray(t) ? (
                <select required name={k} defaultValue={v}>
                  {t.map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              ) : t === "area" ? (
                <textarea required rows={4} name={k} defaultValue={v} />
              ) : (
                <input
                  name={k}
                  required
                  type={t || "text"}
                  min={t === "number" ? 1 : undefined}
                  defaultValue={v}
                />
              )}
            </label>
          ))}
        </div>
        <div className="between end">
          <button type="button" onClick={close}>
            取消
          </button>
          <button disabled={busy} className="primary">
            {action}
            <ArrowRight />
          </button>
        </div>
      </form>
    </div>
  );
}
export const team: Field[] = [
  ["owner", "业务负责人"],
  ["tech", "工程负责人"],
  ["response", "应急负责人"],
];
export function ConfigForm({
  d,
  close,
  submit,
  busy,
}: {
  d?: Deployment;
  close: () => void;
  submit: (b: any) => Promise<void>;
  busy: boolean;
}) {
  const [kind, setKind] = useState(d?.template || "客服草稿");
  const c = d?.manifests[0] || baseConfig(kind);
  const fields: Field[] = [
    ...(d
      ? ([["reason", "变更理由"]] as Field[])
      : ([["name", "部署名称"], ...team] as Field[])),
    ["purpose", "任务目的与约束", "area", c.purpose],
    ["users", "适用人群", "text", c.users],
    ["workload", "工作负载身份", "text", c.workload],
    ["tenant", "数据租户", "text", c.tenant],
    ["env", "部署环境", ["sandbox", "staging", "production"], c.env],
    ["target", "目标实例", "text", c.target],
    ["restricted", "受限隔离评估", ["是", "否"], c.restricted ? "是" : "否"],
    ["data", "数据分类", "text", c.data],
    ["model", "模型路由", "text", c.model],
    ["tools", "工具与 MCP 服务（英文逗号分隔）", "text", c.tools.join(",")],
    ["routes", "执行路径（英文逗号分隔）", "text", c.routes.join(",")],
    [
      "operations",
      "允许的业务动作（英文逗号分隔）",
      "text",
      c.operations.join(","),
    ],
    ["memory", "跨任务记忆", ["禁用", "启用"], c.memory ? "启用" : "禁用"],
    ["browser", "浏览器能力", ["禁用", "启用"], c.browser ? "启用" : "禁用"],
    ["budget", "累计运行预算（单位）", "number", String(c.budget)],
    ["artifact", "构建物摘要 / 版本", "text", c.artifact],
    ["policy", "策略版本", "text", c.policy],
    ["plan", "停止与恢复计划", "area", c.plan],
  ];
  return (
    <>
      <Form
        key={kind}
        {...{ close, busy }}
        title={d ? "提交新版本" : "登记智能体部署"}
        caption={
          d
            ? "清单发生变化后冻结旧许可，撤销已有任务并重开评审。"
            : "按用途选择模板，确认每个字段。受限版本只接受 synthetic 数据及沙箱环境。"
        }
        fields={fields}
        submit={async (o) => {
          const { name, owner, tech, response, reason, ...config } = o;
          for (const k of ["tools", "routes", "operations"])
            config[k] = config[k]
              .split(/[,，]/)
              .map((v: string) => v.trim())
              .filter(Boolean);
          config.budget = Number(config.budget);
          config.browser = config.browser === "启用";
          config.memory = config.memory === "启用";
          config.restricted = config.restricted === "是";
          await submit(
            d
              ? { reason, config, previous: d.manifests[0].digest }
              : { name, owner, tech, response, template: kind, config },
          );
        }}
        action={d ? "提交版本" : "创建部署"}
      >
        {!d && (
          <div className="templates">
            {["客服草稿", "代码变更", "SOC 分析", "通用"].map((x) => (
              <button
                key={x}
                onClick={() => setKind(x)}
                className={x === kind ? "on" : ""}
              >
                {x}
              </button>
            ))}
          </div>
        )}
      </Form>
    </>
  );
}
