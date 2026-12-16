# 模型目录自动同步

让 DeepSeek Harness 里**每个已配置的模型供应商**的模型列表，跟随它的接口实时更新。

DeepSeek Harness 自带的 `llm-pi-ai` 适配器回答“这个供应商能提供哪些模型”时，读的是随版本发布的 pi-ai 快照，不会去问接口；官方 DeepSeek 路由之外的供应商，新模型只能等 DSH 升级才出现，手写的 `models` 列表也会一直停在当初输入的内容。这个插件把这一段补上：向接口查一次模型列表，把新出现的模型追加进该供应商自己的 `models` 配置里。

## 功能

- **按路由自动发现**：路由来自 `llm.listConfigurableProviders()`，命名空间与路径也由它给出，插件里不写死任何供应商名字。以后接入 Kimi Code、OpenAI、OpenRouter 或自建网关，只要在「设置 → 模型」里配置过，就会被纳管。
- **多协议**：OpenAI 兼容（`openai-completions` / `openai-responses`）、Anthropic Messages、Google Gemini 都能拉列表；Anthropic 与 Gemini 会跟随分页游标。
- **协议与端点自动推断**：优先用路由自己的 `api` / `baseURL`，其次用目录条目里的 `defaultBaseURL`，再退到内置的常见端点，最后按域名猜测方言。也可用 `apiOverrides` / `baseUrlOverrides` 显式指定。
- **默认只追加**：已有条目原样保留、顺序不变，只把接口新增的 id 追加到末尾。读取不了的 `models` 值会被拒绝，而不是被覆盖。
- **不猜推理档位**：只写 `id`、`name`、`contextWindow`、`maxTokens`；`reasoningEfforts` 与 `compat` 保持未声明，从而继承目录里的能力。
- **写入可核对**：通过 `settings.mutate` 写入，写前重读修订号、写后回读确认；写入失败会重试一次并把原因记入报告。
- **两种触发**：启动后延迟首跑 + 固定间隔轮跑；另有 `refresh_model_catalog` 工具可随时手动触发（可只刷一个供应商，也可只试算不写入）。
- **更新确认弹窗**：OpenCode Go、Kimi Coding 或 OpenAI 检测到新增模型或目录元数据变化时，输入区下方只显示内嵌文字按钮；悬停显示点击范围，点击后通过 portal 在按钮附近弹出小窗口，不撑大会话布局。弹窗内可查看新增模型、档位、上下文和输出上限变化。点击“应用更新”才写入用户目录，点击“暂不更新”仅忽略本次差异。应用前自动备份，应用后重载原适配器；重载失败时才提示完全重启 DSH。
- **试算模式**：`dryRun: true` 时只计算并在日志里报告“会新增哪些”，不落盘。

## 合并语义

| `mode` | 路由已有 `models` 列表 | 路由仍继承内置目录（未写 `models`） |
|---|---|---|
| `append`（默认） | 保留原条目，追加接口新增的 id | 报告 `SEED_REQUIRED`，不改动 |
| `append` + `seedFromListing: true` | 同上 | 用接口返回的全集替换一次，此后按追加处理 |
| `mirror` | 直接改写为接口返回的全集（会删除接口没列出的条目） | 直接改写为接口返回的全集 |

第二条是刻意的：路由还在继承内置目录时，写入一份“只有接口列出的模型”的列表，会把目录里接口没再公布的模型一次性删掉。所以默认拒绝，并要求你显式选择。

## 配置

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 总开关 |
| `dryRun` | `true` | 只计算、只报告，不写入 |
| `startupDelayMs` | `15000` | 挂载后首次运行的延迟；`0` 表示立即 |
| `intervalMs` | `21600000`（6 小时） | 轮跑间隔；`0` 关闭轮跑 |
| `timeoutMs` | `30000` | 单次请求超时 |
| `mode` | `append` | `append` 或 `mirror` |
| `seedFromListing` | `false` | 允许对继承目录的路由做一次替换 |
| `maxModels` | `2000` | 每个路由保存的条目上限 |
| `include` / `exclude` | `[]` | 只处理 / 跳过哪些供应商路由 |
| `filterNonChat` | `true` | 过滤 embedding、rerank、decision、语音与生图等非对话模型 |
| `reportFile` | `''` | 上一次运行报告的落盘路径；留空写到 `$DSH_HOME/model-catalog-autosync/last-report.json` |
| `apiOverrides` | `{}` | 按供应商强制协议，如 `{ "my-relay": "openai-completions" }` |
| `baseUrlOverrides` | `{}` | 按供应商强制端点 |
| `toolEnabled` | `true` | 是否注册 `refresh_model_catalog` 工具 |
| `logEveryPass` | `false` | 没有变化时也打一行汇总 |

## 接入新供应商

1. 「设置 → 模型 → 添加模型供应商」，选内置的 `kimi-coding`、`openai` 等，或填自定义网关，保存。
2. 对 `opencode-go`、`kimi-coding` 和 `openai`，插件下一次轮跑或点击“模型目录 · 检查更新”会生成确认预览；这三个供应商不会在后台未经确认直接写入。
3. 其它统一端点供应商仍按上述 `append` / `mirror` 配置处理；首次接管继承目录的路由时，先阅读 `SEED_REQUIRED` 报告，再决定是否允许 `seedFromListing`。

## 限制

- 只写 `models` 数组，不改 `api`、`baseURL`、凭据、`modelOverrides` 等其他字段。
  唯一的例外：路由原先只继承内置目录、没有写协议或端点时，首次写入会同时补 route 级 `api` 与 `baseURL`——DSH 要求“目录未描述的模型”必须有明确协议与端点，否则整次写入会被拒绝。补进去的值就是本次拉取所用的方言与地址；内置目录已描述的模型仍按各自协议调用，不受影响。
- 不探测模型能力：`input`（图像）、推理档位、兼容开关一律不推断；需要时在「设置 → 模型」里手填。
- **混合协议 / 没有 provider 级端点的路由只读不写**：`opencode-go` 这类供应商给每个模型带自己的 `baseUrl`，四种协议由一个包装器分发。给它写 `models` 会让 pi-ai 要求一个 route 级端点，而写了 route 级 `baseURL` 又会覆盖每个模型各自的地址，请求路径随之错位（表现为 `PI_AI_ERROR 404`）。这类路由只报告差异（`NEEDS_ENDPOINT`），不改配置；要接管请先确认该供应商确实只有一个端点。
- 端点不提供模型列表接口时无法同步（本地推理服务通常也没有），会报告 `LISTING_HTTP_ERROR` / `INVALID_LISTING`。

### 多供应商更新确认弹窗

插件定时拉取各供应商的实时模型 ID，再与 Models.dev 的逐模型元数据合并，生成待确认预览。预览阶段不写目录、不改模型配置，也不读取或发送 API Key 到浏览器。

| DSH 供应商 | Models.dev 元数据来源 | 目录策略 |
|---|---|---|
| `opencode-go` | `opencode-go` | 保留每个模型的协议与独立端点 |
| `kimi-coding` | `kimi-code-plan-cn` | 使用 Kimi Coding 原生 `openai-completions` 传输模板 |
| `openai` | `openai` | 新聊天模型使用 `openai-responses`；排除分类器、embedding、语音和生图条目 |

每个供应商分别计算差异指纹、忽略状态和备份文件；汇总弹窗中的每条变更都标注供应商。应用时逐供应商写入并生成独立报告。

弹窗内显示新增模型、思考档位、上下文窗口、输出上限及未核实条目。只有点击“应用更新”才会备份并写入用户覆盖目录；“暂不更新”会记录本次差异指纹，后续相同差异不重复提示，出现新差异时重新提示。没有待更新差异时，输入区附近仍保留“模型目录 · 检查更新”入口，可手动生成预览。应用后会激活用户目录并重载原适配器；只有重载失败时才需要完全退出并重新打开 DSH。

浏览器通过同源 `/model-catalog-autosync/status`、`/check`、`/apply` 和 `/dismiss` 接口与 Host 通信；前端不接触订阅密钥。

### 安装位置与用户覆盖目录

- 插件通过运行时 `profileContext.installAnchor` 定位当前 DSH 自带的 pi-ai 基线目录，不依赖 Shell 工具专用的 `DSH_INSTALL_DIR`，也不包含开发机绝对路径。
- 正常应用更新只写 `$DSH_HOME/model-catalog-autosync/catalogs/<provider>.json`，不会修改安装目录或 `app.asar`。报告与备份也保存在 `$DSH_HOME/model-catalog-autosync` 下。
- 覆盖文件保存完整的有效聊天目录，旧版插件已经写入安装目录的新增模型和元数据修正也会迁移保留；DSH 升级新增的内置模型仍会与用户目录合并。
- 插件保留原 `llm-pi-ai` 的行 ID、模块名和用户配置。内部模型目录更新后，在 HMR 独占事务中卸载并重新初始化原适配器条目，使新的模型目录立即生效；不重写 `providers` 配置，也不固化继承值或 `!!js` 表达式。
- 启动时插件也会自动激活已保存的用户目录并重载适配器。若当前 DSH / pi-ai 版本不支持该激活路径，更新仍安全保存在用户目录，并记录激活错误供重启后重试。
- 显式 `DSH_CATALOG_PATH_<PROVIDER>` 仍用于独立维护或测试；设置后会直接读写指定文件，而不是用户覆盖目录。没有运行时安装锚点时，独立脚本需要 `DSH_INSTALL_DIR`，否则会给出明确的 `CATALOG_LOCATION_UNAVAILABLE` 错误。

### OpenCode Go 目录元数据修复

`scripts/seed-opencode-go-catalog.mjs` 是独立于插件定时同步的目录维护脚本。它按 Models.dev 中**完全相同的模型 ID**校准 `thinkingLevelMap`、`contextWindow` 和 `maxTokens`，不会更改已有条目的 `id`、`api`、`baseUrl` 或 `compat`。

- 有明确 `reasoning_options` 的模型：显式写入支持的档位，并把其余档位设为 `null`，避免 DSH 把缺省字段误当成支持。
- 原克隆脚本新增、但当前缺少上游档位声明的条目：标记为不提供 DSH 推理档位控制，并移除克隆来的 `thinkingLevelMap`。DSH 会拒绝“推理模型 + 空档位列表”，因此这里不能写全 `null`；端点仍按其自身默认行为思考。容量有可靠上游数据时仍会校准。
- 新增模型只从同族模板继承传输字段，能力、容量、成本和档位均取自该模型自己的 Models.dev 条目。
- 每次写入前备份当前有效目录，写入后重新解析并逐字比较目标对象；报告保存到 `$DSH_HOME/model-catalog-autosync/reports/opencode-go-catalog-update-latest.json`。
- 默认写入用户覆盖目录，不修改 pi-ai 安装文件；独立脚本应用后需重启 DSH，由插件启动流程激活覆盖。

```sh
# 只查看差异，不写目录、备份或报告
ELECTRON_RUN_AS_NODE=1 "<DSH exe>" scripts/seed-opencode-go-catalog.mjs --dry-run

# 备份并应用修复
ELECTRON_RUN_AS_NODE=1 "<DSH exe>" scripts/seed-opencode-go-catalog.mjs
```

- 同一供应商的列表若被更高优先级的配置层覆盖，写入会被拒绝并报告 `WRITE_REJECTED`。

## 验证

- 首次安装后 `dryRun` 为 `true`：看日志里 `[autosync] <provider> (api): +N (dry run: would add) …`。
- 关掉 `dryRun` 再跑一次，然后在「设置 → 模型」里确认新模型出现。
- 也可在新会话里让智能体调用 `refresh_model_catalog`，参数 `provider` 只刷一个供应商，`dryRun` 只试算。

## 开源许可

本项目基于 [MIT License](LICENSE) 开源。
