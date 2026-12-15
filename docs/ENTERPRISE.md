# Phase 5 与 Phase 6 企业接入指南

首个参考场景是单企业的工单读取与回复草稿。每套网关和连接器固定绑定一个调用主体、一个租户、一项部署及一个已签署清单。API 不接受调用方自报的用户、租户、目的地址、费用或执行路径。多用户共享入口还需在可信身份代理完成身份验证与路由，不能把同一令牌发给多位用户。

## 1. 先验收，再接入

在 Node.js 24 环境运行以下命令。Python 客户端需要 Python 3.10 或更高版本。CI 使用一次性 PostgreSQL 17 数据库、独立 TLS 测试身份源和隔离业务服务。

```sh
npm ci
npm run check
npm test
npm run build
npx playwright install chromium --only-shell
npm run e2e
```

独立的跨进程测试入口为 `node --import tsx --test tests/enterprise.integration.ts`。仅在全新且可丢弃的测试库设置 TEST_PG_URL，使用有建表权限且无超级权限、无 BYPASSRLS 的应用账号。测试使用 OpenSSL 生成临时证书，写入合成数据。完整初始化命令见 [CI](../.github/workflows/test.yml)。

## 2. 控制服务和身份管理

沿用[基础部署说明](INTEGRATION.md)。数据库变更前备份并在隔离库演练恢复。设置 GUARD_ENTERPRISE=1、DATABASE_URL 后执行 `npm run migrate`。正常启动也执行同一套迁移。事务级咨询锁串行化迁移，guard_migrations 登记顺序与校验值。版本 1 接管原有三张业务表，版本 2 新增共享会话、身份策略和变更记录。禁止直接修改已发布迁移。失败时排查原因再重试，不自动降级数据结构。

1. 在身份源注册 HTTPS 回调 PUBLIC_ORIGIN/api/auth/callback，启用授权码、PKCE S256、client_secret_post。部署参数指定 issuer、客户端、授权端点、令牌端点、JWKS。可在 OIDC_SCOPES 追加空格分隔的 scope。身份源须将组名或不可变组 ID 作为字符串数组放入签名 ID Token，默认声明 groups，可改 OIDC_GROUP_CLAIM。
2. 在 GUARD_MEMBERS 显式配置至少一名项目管理员。显式 sub 优先，管理员只能通过受信部署配置授予。不同节点使用相同配置及数据库。
3. 以系统管理员进入「治理中心 → 身份与访问管理」。核对身份源与回调地址，新增或替换组映射，例如 AppSec-Team → 安全评审员。只支持一个账号匹配一个角色，未匹配和多重匹配都拒绝。更新映射会清除本项目通过组登录的会话，保留显式成员会话。
4. 撤销会话只要求用户重新登录。停用会同时撤销现有会话并阻止重新登录，恢复后需重新认证。管理员可直接按 sub 停用离线用户。变更使用 revision 防止并发覆盖，记录在 guard_access_log。此记录独立于部署项目的审计导出。
5. 登录流程有效 5 分钟，回调状态只能消费一次。服务端使用随机令牌的摘要查找登录状态。会话取 ID Token 到期与一小时中的较早值。IdP 端组变化在下次登录生效，紧急离职处置须在平台停用并撤销相关运行任务。此版未自动同步 SCIM 或实现 IdP 全局登出。

## 3. 凭据分离

使用不同系统账号或容器运行以下进程。每个进程只加载表内自己的密钥。各服务令牌独立随机生成，长度至少 32 个字符。控制服务需要验证两种签名，AGENT_KEYS 中注册独立的 runtime 和 observer，二者的 scope、bound 一致，runtime.work 与清单 workload 一致。

| 进程 | 启动命令 | 密钥 |
|---|---|---|
| 控制服务 | npm start | DATABASE_URL、SIGNING_KEY、OIDC_SECRET、AGENT_KEYS，可选 AI_KEY 和 EVENT_WEBHOOK |
| 执行网关 | npm run gateway | RUNTIME_SECRET、GATEWAY_TOKEN、CONNECTOR_TOKEN |
| 独立连接器 | npm run connector | OBSERVER_SECRET、CONNECTOR_TOKEN、BUSINESS_TOKEN |
| SDK 或 MCP 宿主 | 见下文 | GATEWAY_TOKEN |

支持进程环境、同名加 _FILE 的只读挂载文件，以及 Vault KV v2。配置 VAULT_KV_URL 为该进程独占的 HTTPS 读取地址，例如 https://vault.example.org/v1/kv/data/guard/gateway，VAULT_TOKEN_FILE 指向权限最小化的令牌文件。返回 data.data 中每个值须为字符串，AGENT_KEYS 为序列化 JSON。拒绝冲突来源、未知 Vault 字段和空值。启动时加载，轮换须同步更新两端并重启，尚未实现自动续租。现有 compose.yaml 是环境变量示例，采用文件或 Vault 时须在部署清单挂载文件、传入所需参数并移除同名直接值。不要提交本地密钥、生产工单、测试输出或 .env。

## 4. 部署运行组件

先由控制服务登记应用，提交现场证据，完成签署、发布检查和独立部署回执。确认部署已生效。清单 routes 包含 gateway，operations 包含允许的工具。受限沙箱仅可使用合成数据与安全操作。

两个进程读取以下共同的非密钥配置，示例值按实际替换。仅使用完整 HTTPS origin，不含尾部斜杠或路径。本机联调支持 http://127.0.0.1 加端口。

```sh
export GUARD_URL=https://guard.example.org
export RUNTIME_ID=svc-agent
export DEPLOYMENT=AG-replace
export MANIFEST='<已生效清单的 64 位十六进制摘要>'
export TENANT=tenant-a
export SUBJECT=analyst
```

- 连接器另设 OBSERVER_ID=svc-receipt、BUSINESS_URL=https://business.example.org，默认监听 127.0.0.1:4321。测试工单可改用 SANDBOX_TICKET=examples/ticket.json 和 SANDBOX_DIR=data/drafts，取消 BUSINESS_URL。文件沙箱在 NODE_ENV=production 禁用，禁止发送消息。
- 网关另设 CONNECTOR_URL=https://connector.example.org，默认监听 127.0.0.1:4320。PORT 和 BIND 可分别指定。容器要覆盖镜像内控制服务的 PORT 默认值，使用独立网络、TLS 入口及访问控制。
- Agent 只访问网关。隔离连接器、业务系统和控制接口，禁止 Agent 直接持有其他执行凭据。旧版签名 API 仍服务于受信集成，不能对模型开放。
- 清单更新后应同步更新两端的 MANIFEST。停用账号与运行任务撤销分别处理。对结果未知的旧任务保留对应的核对配置。

## 5. 业务方 HTTP 合约

独立连接器向固定 BUSINESS_URL 发送带 Bearer 令牌的 JSON POST。所有请求含 tenant、subject、deployment。业务端从自身权限表核对分配关系、目标、允许操作、收件人和版本，并对业务身份授权。

| 路径 | 附加输入 | 成功响应 |
|---|---|---|
| /access | resource | tenant、subject、resource、version、ops、limit，结构见 examples/ticket.json |
| /execute | effect、digest、until | requestKey、digest、status、ref，可选 data |
| /receipt | requestKey | 以原请求键查询，返回同一格式的权威结果，禁止再次执行 |

effect 包含 task、resource、version、requestKey、op 和可选 text。当前工具集为 ticket.read、draft.create、message.send。工单读取不允许 text，写操作必须有正文。每次操作消耗一个额度。消息收件人由业务系统按资源和版本解析。只有经独立人工审批、清单许可且业务端允许的消息才可以提交。

业务服务应在写入同一事务内重新校验资源分配、版本和毫秒时间戳 until，保证按部署和 requestKey 唯一，并将 digest 与效果、回执一同持久化。有效窗口最长 15 秒。相同键不同摘要必须拒绝。status 使用 已接受 或 已拒绝，ref 只含脱敏记录引用。连接器遇到超时或回执不符则记录结果未知。业务端不可用、权限变化或版本过期时禁止默认放行。

## 6. 调用与核对

客户端进程只需 GATEWAY_URL 和 GATEWAY_TOKEN。以下示例共用合成工单。每次新业务意图应生成并持久化唯一 requestKey，整个意图的核对与审批沿用原键和原始参数。

```ts
import { AgentGuard } from "./sdk/client";
import { randomUUID } from "node:crypto";

const guard = new AgentGuard(process.env.GATEWAY_URL!, process.env.GATEWAY_TOKEN!);
const task = await guard.grant("T1", ["draft.create"], 1);
const requestKey = randomUUID();
const result = await guard.execute({
  task: task.id, resource: "T1", version: "v1",
  requestKey, op: "draft.create", text: "Synthetic draft"
});
if (result.status === "结果未知") await guard.reconcile(requestKey);
```

```python
import os, uuid
from sdk.agent_guard import AgentGuard

guard = AgentGuard(os.environ["GATEWAY_URL"], os.environ["GATEWAY_TOKEN"])
task = guard.grant("T1", ["draft.create"])
key = str(uuid.uuid4())
result = guard.execute(task=task["id"], resource="T1", version="v1",
                       request_key=key, op="draft.create", text="Synthetic draft")
if result["status"] == "结果未知":
    guard.reconcile(key)
```

MCP 宿主将工作目录设为仓库根目录，命令使用 `node --import tsx runtime/mcp.ts`，通过受信环境注入两个客户端变量。支持 2025-06-18 stdio 初始化、工具列表与调用。guard_grant、guard_execute、guard_reconcile 分别对应网关 /v1/grant、/v1/execute、/v1/reconcile，字段使用 camelCase。工具参数中不放密钥。

只有“已接受”表示业务方确认接收。待审批时先在权威来源比对冻结内容，经评审员批准后以原参数再次调用 execute。执行中、结果未知或网络中断时，先用 reconcile 查询。无记录或无法确认时人工核对，禁止自动更换键重发。紧急停止不会撤回已发生的外部效果。

## 7. 生产准入

用企业实际身份源验证签名、组名、离职停权和 MFA。用业务预发布环境验证资源归属变化、旧版本、权限撤销、并发、审批后变更、回执丢失、超时和下游拒绝。逐一审查队列、浏览器、人工入口和替代 API 的访问控制。演练密钥轮换、数据库恢复、审计留存和故障告警。验收前仅限合成数据和受控试点。
