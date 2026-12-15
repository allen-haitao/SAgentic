# Phase 7 · 模型安全网关

模型调用经过已有的运行网关和控制面。网关为请求补入部署、清单摘要、租户和操作者，由运行时身份签名。控制面持有模型密钥，按部署清单中的 `model` 别名选择获批目标。调用方只能提交任务、请求编号、别名、文本和输出上限。返回文本标记为 `untrusted`，任何后续工具动作仍须独立授权。

## 本地演示

启动方法见 [README](../README.md)。使用新的演示库，无需模型密钥。

1. 系统管理员进入「运行与审批」，选择安全事件分析部署 SOC-006。在「模型安全网关」选择配置模型路由，使用 offline 和默认额度提交。
2. 切换到安全评审员，展开审批范围与摘要，检查清单与预算并批准。
3. 切换到工程负责人，创建模拟任务，点击模拟模型调用。固定测试文本占 4 字节，模拟输出计 1 Token，已占用应显示 5 Token。
4. 切回管理员并停用路由。再次启用须提交新版本并由独立评审员批准。演示模式拒绝加载任何外部模型目标。

## 企业接入

先按 [Phase 5/6 接入指南](ENTERPRISE.md) 部署控制面、运行网关和连接器。以低敏合成数据试点。将业务清单的模型字段设为稳定别名，例如 `internal/model-v1`，路径包含 `gateway`。清单变更后须重新完成发布评审和生效回执。

只在控制面配置 `MODEL_PROVIDERS`。每个目标绑定唯一标识、项目和部署。建议通过 `MODEL_PROVIDERS_FILE` 或控制面专用 Vault KV v2 字段注入 JSON 字符串。文件或 Vault 模式下移除 Compose 中的同名环境变量映射，避免同时配置两个来源。以下为格式示例，需替换占位值。

```json
[
  {
    "id": "support-primary",
    "scope": "example/support",
    "deployment": "AG-example",
    "kind": "openai",
    "origin": "https://models.example.invalid",
    "model": "approved-text-model",
    "key": "REPLACE_AT_DEPLOYMENT"
  }
]
```

| kind | 固定请求路径 | 计量 |
|---|---|---|
| openai | /v1/chat/completions | 校验输入、输出之和与总量相等，要求支持 max_completion_tokens |
| anthropic | /v1/messages | 输入包含缓存创建及读取，用量加上输出 |
| gemini | /v1beta/models/{model}:generateContent | 候选和思考 Token 合计为输出，再与输入、总量交叉检查 |

仅支持 HTTPS 根地址、单轮非流式纯文本。控制面不跟随重定向，超时为 7 秒，响应上限为 512 KiB。截断、拒答、工具调用、非预期结构或用量无效时不交付内容。部署时应限制控制面出站目标，确保调用方无法直接访问供应商，关闭代理和追踪系统对请求及响应正文的采集。现有管理端「辅助分析」仍使用独立的 AI_URL 配置，未计入此预算。需要统一管控时保持该配置为空。

管理员在「运行与审批」选择模型目标，设定部署每日调用次数、每日 Token 预算、输入字节与输出 Token 上限。安全评审员核对目标、预算和清单后批准，提交人不得自批。目标地址、类型或实际模型变化后原批准不再匹配，需重新提交和批准。密钥替换需要重启加载。管理员、安全评审员和应急响应员均可停用。每次改配会保存上一版本并暂停旧路由。模型调用重新检查任务的服务身份、工作负载、租户、操作者、清单、授权期限和部署状态。

## SDK 和断线处理

下例假定此前已通过业务连接器取得任务，并将请求编号持久化。每次业务调用生成一次请求编号，断线后用原编号查询。TypeScript 调用示例使用现有 AgentGuard 实例。

```ts
const response = await client.model({
  task: task.id,
  requestKey,
  alias: "internal/model-v1",
  prompt: "Summarize the synthetic support ticket.",
  maxOutput: 128,
});
const receipt = await client.modelStatus(task.id, requestKey);
```

Python 接口使用相同的网关凭据和任务。

```python
response = client.model(task=task["id"], request_key=request_key,
                        alias="internal/model-v1",
                        prompt="Summarize the synthetic support ticket.", max_output=128)
receipt = client.model_status(task["id"], request_key)
```

| 网关 POST | 请求字段 | 响应内容 |
|---|---|---|
| /v1/model | task、requestKey、alias、prompt、maxOutput | id、alias、text、usage、untrusted |
| /v1/model/status | task、requestKey | id、at、state、charge，永不重发或回放正文 |

请求编号在同一项目、部署和运行时身份下唯一。控制面在项目行锁内预留输入 UTF-8 字节数加 128 和请求的最大输出数，提交后才联系上游。每日按 UTC 和部署累计，改配不清零。并发请求、重复请求和多实例共享同一数据库约束。正常用量按回执结算，输入预估与真实分词可能存在偏差。该额度用于调用控制，供应商侧仍需单独配置账单上限。

| 状态 | 含义与处理 |
|---|---|
| 预留中 | 尚未收到结算。稍后只读查询，超过 120 秒由后台任务转为结果未知。 |
| 已结算 | 收到有效计量。响应正文仅在首次成功时返回，断线后无法找回。 |
| 已拦截 | 输出疑似敏感，或返回前任务被撤销、部署被冻结、路由失效。已发生的可信用量仍计费。 |
| 结果未知 | 超时、上游失败、用量缺失或超出预期等。保留本次预留，人工核对供应商记录，禁止自动重发。 |

查询不到记录也不能据此判定可重试。任务失效后仅同一运行时和原任务上下文可以核对元数据。审计使用调用编号、请求编号摘要、路由摘要、状态和额度，项目快照及幂等记录不保存提示词、模型正文或供应商密钥。输入和输出规则只覆盖部分常见密钥、邮箱等格式，无法判定文本是否属于授权资源，也不能替代分类、脱敏和业务端数据访问控制。

## 验证

运行 `npm run check`、`npm test`、`npm run build` 和 `npm run e2e`。PostgreSQL 隔离库初始化方法见 CI 工作流，配置 TEST_PG_URL 后执行 `node --import tsx --test tests/enterprise.integration.ts`。测试使用合成任务、本地 HTTPS 模型替身和模拟响应。真实服务的区域、留存、计费、模型版本、代理配置及故障恢复需在试点环境核验。
