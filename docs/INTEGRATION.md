# 企业接入与验证手册

## 1. 部署模式

本地模式使用 PGlite，默认路径 data/local，仅绑定 127.0.0.1。不要转发该端口或让多人共用演示账号。停止后再重启，避免强制终止进程。启动时检查数据目录进程锁。演示接口与合成现场证据仅在此模式生效。不要将演示库迁到企业环境。

企业部署使用 Node.js 24、NestJS、Next.js 静态导出和独立 PostgreSQL。建议先在隔离环境运行以下命令。Compose 首次初始化会创建无超级用户权限、不可绕过 RLS 的应用账户。数据库不对宿主网络开放。

```sh
cp .env.example .env
# 在本地密钥管理工具中配置下述字段，再执行
docker compose config --quiet
docker compose up -d --build
docker compose logs app
```

- BOOTSTRAP_PASSWORD、APP_PASSWORD、SIGNING_KEY 分别配置独立随机值。数据库连接串内密码请用十六进制等 URL 安全字符。示例文件没有内置密钥。企业环境应由密钥管理系统注入。
- PUBLIC_ORIGIN 是对外 HTTPS 根地址，无尾斜线。TLS 终止代理应只转发此来源。容器应用只发布到宿主机 127.0.0.1:4317。健康检查 GET /api/health，监测 ok 字段，后台任务异常超过 125 秒则为 false。
- OIDC_AUTH、OIDC_TOKEN、OIDC_ISSUER、OIDC_JWKS、OIDC_ID、OIDC_SECRET 对应同一受信提供方。注册回调为 PUBLIC_ORIGIN 加 /api/auth/callback。采用授权码、PKCE、state、nonce、client_secret_post，校验签发者、受众、时效及 RS256 或 ES256 签名。建议由身份提供方强制 MFA 和签署时的独立复核。
- GUARD_MEMBERS 是显式成员数组，id 对应 OIDC sub。一个身份一个项目和角色。scope 建议使用组织/项目。部署负责人栏是业务记录，签署权限由项目角色控制。会话保存在数据库中，最长一小时并受 ID Token 到期时间约束。在治理中心可按 sub 停权、撤销会话和管理组映射。详见 [企业接入指南](ENTERPRISE.md)。
- 应用持久化 projects、journal、requests 表。每次事务带项目上下文，SQL 策略强制项目隔离。启动账户须有首次建表和维护策略的权限。生产前评估将迁移权限从运行账户分离。初期以单实例部署，避免并发修改策略。
- 定期执行 PostgreSQL 备份并验证独立恢复。在预发布实例确认数据、日志和审批关联后再切换。回滚应用前先验证数据结构兼容。不要通过恢复旧许可回滚安全决定。

## 2. 角色与服务身份

| 角色 | 权限 |
|---|---|
| engineer | 登记部署、维护清单与控制、提交参考材料、发起事件 |
| reviewer | 复核安全论证、审批高影响动作、复核策略 |
| owner | 签署决定、确认治理记录和恢复 |
| responder | 停止、撤销和处置 |
| auditor | 查看项目和导出 |
| admin | 发起策略变更，不能接受业务风险 |

所有成员必须具有查看本项目脱敏元数据的权限。同一项目内没有进一步的字段级保密分区。不同保密域应使用独立项目。不要填写真实凭据、正文、客户地址或其他敏感内容。

先由企业成员登记部署，取得部署 ID。再配置 AGENT_KEYS 数组并重启。每个条目使用独立 secret，至少 32 字符。服务身份和人员 ID 必须全局唯一。示例只说明结构，不提供可复用的密钥。

```json
[
  {"id":"svc-ci","role":"pipeline","scope":"acme/support","bound":"部署ID","secret":"替换为独立随机值"},
  {"id":"svc-test","role":"collector","scope":"acme/support","bound":"部署ID","secret":"替换为独立随机值"},
  {"id":"svc-receipt","role":"observer","scope":"acme/support","bound":"部署ID","secret":"替换为独立随机值"},
  {"id":"svc-agent","role":"runtime","scope":"acme/support","bound":"部署ID","work":"support-agent","secret":"替换为独立随机值"},
  {"id":"svc-inventory","role":"discovery","scope":"acme/support","secret":"替换为独立随机值"}
]
```

## 3. API 与签名

治理与运行命令使用 POST /api/v1/{操作}，Content-Type 为 application/json。除项目级操作外，正文需带 deployment。浏览器以同源 Cookie、Idempotency-Key、可选 If-Match 整数版本调用。命令行调用示例见 scripts/client.ts。服务请求签名必须覆盖路径、时间、身份、幂等键和完整正文。不要把签名密钥交给浏览器或模型。

- 使用 envelope 创建请求。Idempotency-Key 为 8–120 字符的唯一键，X-Time 为毫秒级时间，X-Source 为服务 ID。X-Signature 采用 HMAC-SHA256 十六进制，输入为 canonical([time,source,path,key,body]) 的 UTF-8 字节。规范化函数在 server/engine.ts，客户端请直接复用。普通服务允许两分钟偏差，运行接口 30 秒。
- grants 和 reserve 需要独立业务服务先检查当前资源分配、终端用户、任务目的、内容摘要、收件人、版本及撤销状态。业务服务对同一个 envelope 调用 sign(observerSecret, envelope, true)，仅返回 id 和 mac。运行工作负载在 post 的第四个参数传入该结果。业务方必须自行重建关键字段，不可盲签。两把密钥永远分开保管。
- 成功返回 result、version 与服务端签名。HTTP 成功本身不代表放行。执行方须检查 result.allow、目标摘要、期限和原始请求，拒绝歧义、超时和未经确认的请求。幂等键冲突或过时返回 409，越权返回 403。预留、签发许可与授予任务不可重放，网络异常必须先核对。

| 接口 | 主要字段与业务规则 |
|---|---|
| deployments | 业务登记。name、template、owner、tech、response、config，结构见 examples/asset.json |
| deployments/{id}/manifests | config、previous、reason。流水线必须提交当前摘要。生成不可变新版本 |
| risks | asset、title、transition、control、owner、test、level |
| evidence-batches | digest、items。人工另带 source。现场证据限定 collector |
| reviews | digest、note。安全评审人冻结当前检查结果 |
| reviews/{id}/decisions | choice、note。只能按建议签署或进一步拒绝 |
| release-checks | pipeline 提交 digest、decision、env、target，返回短期 permit。受限清单不能替原配置放行 |
| deployment-receipts | observer 提交 permit ID、digest、env、target、verified、ref。不匹配则冻结 |
| grants | runtime 提交 manifest 摘要、tenant、subject、resource、ops 数组、limit，可选 parent。子授权不得扩大范围 |
| actions | task、op、route、target、cost、contentHash、preconditions、recipientVersion、requestKey。target 等于授权资源。摘要需覆盖规范化的最终效果 |
| approve | 独立 reviewer 提交 action、digest。应先在权威业务系统复核原件 |
| reserve | runtime 提交 action、digest、contentHash、target、preconditions、recipientVersion、route。返回允许后由业务网关立即执行同一冻结动作 |
| receipt-check | observer 使用 deployment、manifest、tenant、subject、runtime 和 requestKey 读取预留的核对状态。禁止据此重复执行业务操作 |
| outcomes | observer 提交 action、digest、requestKey、ref、status。状态取已接受、已拒绝或结果未知 |
| revoke | task，连同后代关闭新预留。不能撤销已经发生的外部效果 |
| incidents、incidents/{id}/steps | title 或 kind、ref。按停止请求、停止确认、核对完成、衍生数据处置、回归通过、批准恢复依次登记 |
| discovery、accept-discovery | items 或 id 和责任人。漂移冻结既有决定 |
| records、confirm-record | type、name、detail、until 或 id。例外不改变关键放行条件 |
| policy、policy-confirm | days。需管理员发起、独立评审员复核 |
| assist、export | 风险辅助及包含完整审计链的项目快照 |

## 4. 流水线与采集器

在受控执行环境中为各步骤分别注入 GUARD_URL、GUARD_SOURCE、GUARD_SECRET。GUARD_URL 使用 HTTPS 根地址。每个服务只获得自己的密钥。不同步骤的 JSON 由相应受信组件生成，不接受模型输出直接作为证据。

```sh
npm run gate -- evidence-batches evidence.json
npm run gate -- release-checks candidate.json
npm run gate -- deployment-receipts observed.json
npm run discover -- examples --dry-run
npm run discover -- /authorized/inventory
```

检查脚本在拒绝、回执不符、证据被隔离或调用失败时返回非零。CI 应阻止后续步骤。先以已签署清单部署到无流量环境，独立确认真实配置再开放服务。应用不会自行调用企业发布接口。

现场 items 每项需包含 id、claim、path、result、ref、hash、at、until。ref 是脱敏来源引用，hash 为结果原件 SHA-256 小写十六进制。at 和 until 以毫秒表示，最长间隔 30 天。result 取通过、反证或无法判断。可选 metrics 使用 server/model.ts 中的六类计数，必须声明有效分母。不要把自报数字当作来源认证。教学材料、供应商声明、测试环境结果不会放行现场。反证必须在新清单上重新验证。

发现器只读取指定目录的 JSON。支持导出的配置和带 agent-guard/enabled=true 注解的 Kubernetes 资源。可通过 agent-guard/manifest 注解提供 JSON，agent-guard/id 关联部署，agent-guard/name 指定名称。只上传授权配置、工作负载标识和 Pod 规格摘要。设置 SCAN_INTERVAL 为不小于 30 的秒数可持续执行。缺失资产不自动退役。没有对网络、代码仓库或云账户执行主动扫描。

## 5. 审计与辅助分析

- 项目更新、审计事件和幂等记录使用同一事务。后台进程每 30 秒处理到期、超时和发件箱。配置 AUDIT_BUCKET 和工作负载凭据可将脱敏审计事件写入 S3。配置 EVENT_WEBHOOK 可向内部 HTTPS 接收端发送事件。按 scope 与 seq 去重，校验 X-Guard-Signature，使用 SIGNING_KEY 对规范化事件执行 HMAC-SHA256。启用独立保留和不可变存储策略，注意密钥轮换与备份。未配置接收端时事件留在本地。
- 使用 npm run verify -- 导出文件.json 重算序号、链头和项目摘要。在受控审计环境设置对应 SIGNING_KEY 后才会同时验证签名。没有签名密钥时只能验证内部一致性。现场原件与密钥均不打包。
- AI_URL 指向获准的 OpenAI 兼容聊天接口完整地址，配合 AI_MODEL 和 AI_KEY。默认不出网。只发送固定控制类别、路径数量、缺口数量和布尔配置，不发送原始业务记录。模型只能返回可供人阅读的建议，不能审批、执行或改写策略。
- 运行接口是同步的授权与记录服务。只有所有实际入口都强制检查许可、对冻结内容执行校验并反馈目标记录，平台上的决定才对应业务效果。不要把监控误认为执行。外部提供方已接受的动作只能核对或通过独立业务补偿流程处理。
