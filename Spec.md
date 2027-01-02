# AgentShell — 技术规格书（Spec.md）

> 版本：v1.28 · 状态：长期记忆
>
> **Unreleased · P1**：每轮默认启用时间、失败次数与重复调用限制；费用钩子覆盖重试及摘要后的模型调用。
> 停止沿用 `error/stopped`，保留配对及队列，无固定步数上限。见 §7.2、§7.4。
>
> **v1.28**：新增跨会话长期记忆：`memory` 工具把笔记按 `global`、`bot`、`project` 三个作用域写入
> `$AGENTSHELL_HOME/memory/` 的 Markdown 文件；每轮开始时把非空作用域以 `<memory>` 块追加在 context 的
> `</agents-md>` 之后，没有笔记时不出现。六个内置工具、事件 type 与接口路径不变。见 §6.1、§7.5、§8.3。
>
> **v1.27**：`runTurn` 新增宿主钩子 `deps.shouldStop(stats)`，每个 step 的模型调用前询问一次，返回非空原因就以
> `error` 结束本 turn，并先发一条 `error` 事件（`code: 'stopped'`）。`config.json` 的 `maxCostUsd` 由此生效：
> 单个 turn 的费用达到上限就在下一次模型调用前停下，下一个 turn 重新计数，缺省不设上限。
> 引擎仍不设步数上限，`turn_end.status` 的取值不变。见 §7.2、§7.4、§9.6、§14.2、§15。
>
> **v1.26**：取消引擎的步数上限：`runTurn` 不再有 `MAX_STEPS`，只在模型不再调用工具（`done`）、中断或
> `error` 时结束；`RunTurnInput.deps` 移除 `maxSteps`。`turn_end.status` 的 `max_steps` 与 tool_result 的
> `step_limit` 保留在协议里以兼容旧会话与历史回放，引擎不再产生。见 §6.3、§7.2、§14.2、§15。
>
> **v1.25**：桌面端下载并校验更新后，侧栏页脚右下角显示「更新到 X.Y.Z」/「Update to X.Y.Z」按钮，
> 点击经主进程复用原有的重启确认与忙碌/不可写保护；没有可用更新、Web 模式或更新被禁用时不显示。
> 新增 `get-update`、`install-update` IPC 与 preload 的 `onUpdate`、`installUpdate`，渲染进程只接收版本号。见 §11.1。
>
> **v1.24**：取消 §17「文件 ≤ 600 行」的编码约定。该上限从未由 lint 或 CI 强制，仓库内已有多个文件超过；
> 仅改文档，不改变接口、事件、工具名与路径。v1.15 以来的交付与验证记录见 CHANGELOG.md。
>
> **v1.23**：新增内置 `magpie` 模型服务商，自动发现本机 Magpie 网关并读取 `/v1/models` 的模型与路由组，
> 在模型选择和 CLI 中作为 `magpie/<id>` 使用。请求携带 `X-Magpie-Session`，会话界面可查询并显示路由组实际选中的
> 模型与回退尝试。新增设置状态、目录刷新与路由查询接口，不改变既有工具名、事件 type 与接口路径。见 §7.1、§9.10。
>
> **v1.22**：用户可在设置里为 Tavily 和 Exa 分别提供密钥，选择一项启用 `web_search` 或关闭搜索。
> Web、桌面端和 CLI 共用设置，默认关闭。见 §8.2、§9.9。
>
> **v1.21**：项目有独立的名称、ID 和固定工作目录，可以先创建项目再开启线程。项目内的每个线程沿用一个会话。
> 旧项目会话自动关联，支持重命名、归档、恢复线程以及移除空项目。见 §6.2、§9.8、§11.6。
>
> **v1.20**：独立客户端从本仓库的 GitHub Releases 获取稳定版 ZIP，后台下载校验，用户确认且服务空闲后重启升级。
> 复用既有平台包，详见 §11.1。Web、CLI、本地服务的接口与事件不变。
>
> **v1.19**：设置页接入扩展管理界面，支持 MCP 服务与 SKILL.md 的新建、编辑、启停、删除、连接测试和导入编辑。
> 已保存的密钥对所有服务（包括内置服务）生效：修改源（协议、主机或端口）前须先移除密钥，否则 `PUT /api/settings` 返回 409。
>
> **v1.18**：合并 MCP 工具与 Skill 管理。桌面设置可管理 MCP 服务与导入的 SKILL.md，Agent、Web 会话和 CLI
> 按轮加载已启用的扩展，复用已有审批、工具事件和结果截断逻辑。详见 §8.1、§9.7、§11.1。
>
> **v1.17**：「设置」新增独立的「Bot 人格设定」页，支持选择 Bot，与欢迎页和对话框共用编辑表单及保存流程。
> 只新增前端页面，沿用 §9.6 的存储和接口。
>
> **v1.16**：欢迎页和 Bot 对话可编辑角色定位、表达风格和行为偏好。同名 Bot 的所有对话从下一轮起共用设置。
> 显式项目和未设定人格的 Bot 沿用原提示。工具、事件和 HTTP 路径不变。
>
> **v1.15**：侧栏按 Bot 折叠、计数和搜索未归档对话，项目仍按目录分组（§11.1、§11.6）。
> 「新建 Bot 对话」和「新建项目」共用欢迎页与首条消息发送流程，支持直接在已有项目目录中新建对话。
> 未选择项目时沿用当前 Bot。会话协议、数据格式和默认值不变。
>
> **v1.14**：macOS 按本机架构生成内嵌 Bun 的 AgentShell.app、DMG 和 ZIP（§11.1、CHANGELOG.md M8）。
> 默认构建仅作本地验证，公开分发需显式选择 Developer ID 签名与公证。工具、事件和 HTTP 路径不变。
>
> **v1.13**：设置页可添加和编辑具名第三方模型服务，选择 OpenAI Chat Completions、OpenAI Responses 或
> Anthropic Messages，指定地址、模型 ID 和独立凭据。Web、桌面端和 CLI 共用配置。工具、事件和 HTTP 路径不变。
>
> **v1.12**：新增 Windows 桌面客户端支持（§11.1、CHANGELOG.md M7）。独立打包产物内嵌 Bun 运行时、服务端与 SPA，
> 不要求最终用户预装 Bun 或 Node；Windows 上的 `bash` 工具优先发现 Git Bash，缺失时回退 PowerShell/cmd，
> 并以进程树方式终止命令；私有文件校验、临时目录、Git 路径与原子写按平台语义处理。
> HTTP 路径、SSE 事件名、工具名与 POSIX 行为保持不变。
>
> **v1.11**：未指定项目时，Web、桌面端和 CLI 使用所选 Bot 的工作空间。同一 Bot 的会话共享文件，聊天记录彼此独立。
> 显式选择项目或指定 `cwd` 时继续使用项目目录。旧会话保持原目录，HTTP 路径、工具名和 SSE 事件名不变。
>
> **v1.10**：新增 `src/agent/pricing.ts`（按 `config.json` 的 `pricing` 计算每次 `model_call.costUsd` 并累计到会话 `usage.costUsd` / `.state/meta.json.totalCostUsd`，含崩溃恢复；未配置模型缺省为 `0`），在 `ContextMeter` 中显示非零会话费用；补充含 bash 无沙箱说明的 `README.md`；修复 `src/styles.css` 的选择器优先级 lint 警告。
>
> **v1.9**：桌面端可即时切换简体中文和英文（§11.1）。浏览器版、CLI、HTTP 路径和 SSE 事件保持不变。
>
> **v1.8**：M6 实现后台服务、Electron 桌面壳与十项离线评测。前台启动、开发启动器、HTTP 路径和 SSE 事件名保持不变。
>
> **v1.7**：M5 按 §11 打磨流式显示、滚动、会话导航、图片输入、主题和 diff。沿用现有事件名与路径。
> 最近会话搜索和粘贴图片按 §11 在本阶段完成，M6 不重复安排。
>
> **v1.6**：M4 接入自动压缩、上下文用量、设置和空闲会话切换模型，复用 M2 的快照与文件接口。新增行为沿用 §9.3 事件名。
>
> **v1.5**：M3 接通浏览器对话。沿用 M2 的 HTTP 与 SSE 协议，客户端用共享 zod schema 校验响应。
> 首条消息只在页面内存中交接，收到该会话的 hello 后发送一次，失败时保留草稿。工具待审批和排队中的消息从快照的 state 恢复。
> 重启自动续传需要同一地址和有效 token。鉴权失效时提示重新打开启动链接，不重发写请求。
>
> **v1.4**：按 CHANGELOG.md M2 的接口范围和 §14.2 服务端验收要求，M2 交付接口 1–15，含私有快照、撤销与文件票据。M4 继续完成面板、设置和引擎增强。测试只用本地回环 HTTP 和离线模型替身。
>
> **v1.3**：明确 M1 工具上下文、落盘时机与 CLI 入口。CLI 先接入本地会话写入，M2 补齐 HTTP、锁、回放和订阅，M4 加入 git 快照。
> 本文档是新项目的唯一事实来源。人和 coding agent 都以它为准：类型、接口、事件名、文件布局、验收标准都在这里定义。实现与本文冲突时，先改本文再改代码。
>
> **v1.2（2026-12-30）**：落入评审 A2–A6——transcript 的 `providerData` 透传（§6.3、§7.1、§7.6）；`tool_call`/`tool_result` 配对不变式与中断补结果（§5、§6.3、§7.2、§7.3、§7.6）；压缩切点规则（§7.4）；SSE `hello`/`seq` 续传改为"以 helloSeq 为界拼接"（§9.1、§9.3、§9.4、§11.2）；steer 在 turn 结束时的去向与 `QueuedEntry`（§5、§7.2、§7.3、§9.1、§9.2、§11.3）。
> **v1.1（2026-12-30）**：按评审 A1 把进程模型改为 **Vite SPA + `Bun.serve` 自管监听**（不再使用 TanStack Start）。随之更新：§3、§4.1–4.3、§11.1、§12.1、CHANGELOG.md M0、§17。评审的 B 系列尚未落入本文。

---

## 0. 如何使用本文档

- **实施顺序**：按 CHANGELOG.md 的里程碑 M0 → M8 推进，每个里程碑末尾的验收清单就是完成定义（DoD），全部打勾才进入下一个。
- **代码归属**：§4.3 的 `src/` 目录结构是强制的；§6~§9 中的 TypeScript 类型/接口是契约，名字不要改。
- **可验证优先**：§14 列出的测试是必须写的；没有测试的行为视为未实现。
- **范围控制**：§2 的"非目标"在 v1 内一律不做，不要"顺手加上"。

---

## 1. 目标与定位

**AgentShell** 是一个本地优先（local-first）的 coding agent 工作台：

- 一个用 TypeScript 写成的 **agent 引擎**：一个模型循环 + 一组文件/命令工具，能读写工作目录、执行 bash、管理自己的上下文。
- 一个 **本地服务**：把会话状态以「快照 + 带序号的增量事件流（SSE）」暴露出来，同一套事件既用于实时界面也用于历史回放。
- 一个 **Web 界面**（React + TanStack Router，纯客户端 SPA）：对话、工具卡片、审批、diff、上下文用量、会话侧栏。
- 一个可选的 **CLI**（同一个引擎，无 UI）和可选的 **桌面壳**（极薄的 Electron 包装）。

核心体验目标（借鉴 Freehand 的壳）：

1. 流式输出**平滑**（不会一坨一坨地跳）。
2. 断线**不丢事件**、刷新页面**不丢位置**。
3. 工具调用**可读**：每条命令一行人类语言的描述，成组折叠，失败可见。
4. 每一轮改动**可撤销**（git 快照），随时能看 diff。
5. 本地服务**默认安全**：只监听 loopback，token 鉴权，路径沙箱。

---

## 2. 非目标（v1 明确不做）

- 多用户 / 远程访问 / 云端部署。
- 自行实现系统级沙箱内核；工作区模式使用系统提供的隔离机制（§12.2）。
- 子 agent、plan mode、todo 工具、自动审批策略学习。
- 插件市场、MCP 资源与提示模板、LSP 集成、向量记忆。
- 移动端、桌面中英文以外的多语言支持、主题商店。
- 多模型并发编排（一个会话同一时刻只跑一个 turn）。

以上都可以在 v2 以「新增工具 / 新增路由 / 新增事件」的方式扩展，不能改动已有契约。

---

## 3. 技术栈与约束

| 项 | 选型 | 版本 / 约束 |
|---|---|---|
| 运行时 & 包管理 | **Bun** | >= 1.5（`Bun.spawn`、`Bun.file`、`Bun.Glob`、`Bun.write`、`bun:test`） |
| 语言 | TypeScript | strict，`noUncheckedIndexedAccess`，`noImplicitOverride`；`tsc --noEmit` 覆盖 `src`、`tests`、`scripts`、`evals`、`desktop`，桌面主进程不留在类型检查之外 |
| 前端 | React 19 + **TanStack Router**（纯客户端 SPA） | `@tanstack/react-router` ^1.172 + `@tanstack/router-plugin` 文件路由；Vite 8 只做构建和开发服务器 |
| 服务端 | **`Bun.serve`**（`src/server/`），不依赖 Web 框架 | 一个 Bun 进程掌管监听；`src/server/router.ts` 是自带的小型路径路由；SSE 直接返回带 `ReadableStream` 的 `Response` |
| 数据请求缓存 | TanStack Query | 仅用于会话列表 / 设置等非流式数据；对话流不走 Query |
| 模型接入 | `ai` ^7，官方 `@ai-sdk/anthropic` 与 `@ai-sdk/openai` 适配器 | 只在 `src/agent/provider/` 里出现；引擎与 UI 不 import `ai` |
| 校验 | zod ^4 | 所有外部边界（HTTP body、工具入参、设置）都用 zod；工具 schema 用 `z.toJSONSchema()` 发给模型 |
| 样式 | CSS 变量 + 原生 CSS（Tailwind v4 可选） | 色板/间距必须定义为 CSS 变量，支持 `[data-theme="dark"\|"light"]` |
| Markdown | `react-markdown` + `remark-gfm` + 代码高亮（`shiki`，按需加载） | 禁止 `dangerouslySetInnerHTML` 渲染模型输出 |
| 测试 | `bun:test` + 真浏览器 E2E（Playwright，M5 起） | 单测绝不调用真实模型 API；需要 `window` / `document` 的 React hooks 测试用 devDependency `@happy-dom/global-registrator` 在测试文件内注册 DOM，`afterAll` 注销，不进运行时依赖 |
| Lint / Format | `biome`（lint + format） | 行宽 120；`tsc --noEmit` 必须 0 错 |
| 持久化 | **纯文件**：`journal.jsonl` + `transcript.json`（不使用数据库） | 见 §6 |
| 快照 | 系统 `git` 命令 + 私有 git-dir | 见 §10 |

运行环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `AGENTSHELL_HOME` | `~/.agentshell` | 全部状态目录 |
| `AGENTSHELL_PORT` | `0` | 0 = 系统分配；`--port N` 可覆盖 |
| `AGENTSHELL_HOST` | `127.0.0.1` | 禁止改成非 loopback（启动时校验，非 loopback 直接退出） |
| `AGENTSHELL_APPROVAL` | `ask` | `ask` \| `auto`，可被会话/设置覆盖 |
| `AGENTSHELL_TOKEN` | 自动生成（256 位 hex） | 测试/脚本用；短于 16 字符拒绝启动 |
| `AGENTSHELL_DEV_PORT` | `7317` | 仅 `bun run dev`：API 子进程的固定端口（Vite 把 `/api` 代理到它） |
| `AGENTSHELL_WEB_PORT` | `5173` | 仅 `bun run dev`：Vite 开发服务器端口 |
| `AGENTSHELL_EXTRA_ORIGINS` | 空 | 逗号分隔；非 GET 请求额外放行的 `Origin`（dev 启动器自动填入 Vite 的 origin） |
| `AGENTSHELL_STATIC_DIR` | `dist` | SPA 构建产物目录（相对项目根）；`-` 关闭静态服务 |
| `AGENTSHELL_SHELL` | 自动 | 可选：强制 `bash` 工具使用的 shell（Git Bash 路径、PowerShell 或 cmd）；Windows 缺省按 Git Bash → PowerShell → cmd 发现 |
| `AGENTSHELL_GIT` | 自动 | 可选：指定 `git` 可执行文件；`-` 禁用 Git 发现（快照随之禁用） |
| `DEEPSEEK_API_KEY` / `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / `OPENAI_BASE_URL` | — | provider 凭据（M1 起从 env 读；M4 起可存 `$AGENTSHELL_HOME/auth.json`，0600）；默认模型是 `deepseek/deepseek-flash`（1,000,000 上下文窗口），默认走 DeepSeek Anthropic 兼容端点 `https://api.deepseek.com/anthropic/v1`，以完整透传 thinking 块与工具调用 |
| `DEEPSEEK_BASE_URL` | — | DeepSeek Anthropic 兼容服务根地址覆盖（末尾的 `/v1` 可省略，同 `ANTHROPIC_BASE_URL`）；显式配置的 `providers.deepseek.compatible: "openai"` 仍可切回 OpenAI 兼容端点 |
| `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN` | — | Anthropic 兼容服务根地址（末尾的 `/v1` 可省略）和可选 Bearer 认证，显式配置的 key 优先。配置文件中的 `providers.anthropic.baseURL` 直接作为 SDK 前缀使用 |
| `MAGPIE_BASE_URL` | 自动发现 | Magpie 网关根地址覆盖（如 `http://127.0.0.1:3425`，末尾 `/v1` 可省略）。未配置 `providers.magpie.baseURL` 时使用；否则读取 `$XDG_CONFIG_HOME/magpie/settings.json`（或 `~/.config/magpie/settings.json`）的 `port`，缺省 `3425` |
| `MAGPIE_API_KEY` | 本机隐式 `magpie-agentshell` | 远程或共享 Magpie 网关密钥；优先于 `auth.json` 中的 `magpie` 条目。回环地址且未提供密钥时使用 `magpie-agentshell` 标识应用 |

`package.json` 脚本（强制）：

```jsonc
{
  "scripts": {
    "dev": "bun run scripts/dev.ts",        // API（Bun）+ Vite 两个子进程，打印带 token 的 URL（§4.2）
    "dev:api": "… bun run src/server/main.ts", // 只起 API（固定 AGENTSHELL_DEV_PORT）
    "dev:web": "vite dev",                   // 只起 Vite（/api 代理到 AGENTSHELL_DEV_PORT）
    "build": "vite build",                   // 只构建 SPA 到 dist/，顺带生成 src/routeTree.gen.ts
    "start": "bun run src/server/main.ts",   // 生产：Bun 服务 dist/ + /api，打印 READY 行
    "cli": "bun run src/cli.ts",             // headless / REPL（M1）
    "test": "bun test",
    "coverage": "bun run scripts/coverage.ts", // `bun test --coverage` + 分层阈值门禁（§14.4），CI 跑这一条
    "smoke": "bun run build && bun run tests/ui/smoke.ts", // M3：本地 Playwright Chromium + FakeProvider
    "typecheck": "tsc --noEmit",
    "lint": "biome check .",
    "format": "biome check --write .",
    "desktop": "bun run build && electron desktop/main.ts",
    "package:win": "bun run build && bun run scripts/package-windows.ts",
    "package:mac": "bun run build && bun run scripts/package-macos.ts",
    "smoke:desktop": "bun run build && bun run tests/ui/desktop.ts",
    "smoke:desktop:win": "bun run tests/ui/desktop-package.ts win32", // 需先 package:win（M7）
    "smoke:desktop:mac": "bun run tests/ui/desktop-package.ts darwin", // 需先 package:mac（M8）
    "eval": "bun run evals/run.ts"           // M6
  }
}
```

---

## 4. 架构总览

### 4.1 分层（依赖只能向下）

```
┌───────────────────────────────────────────────────────────────┐
│  UI  src/routes + src/components (React, TanStack Router SPA) │
│      └─ src/lib: reducer.ts（纯函数）、stream.ts、pacer.ts     │
└───────────────▲─────────────────────────── HTTP/SSE ──────────┘
                │  dev：Vite 代理 /api；生产：同一 Bun 进程服务 dist/
│
┌───────────────┴───────────────────────────────────────────────┐
│  Server  src/server: app.ts（唯一的 fetch 处理器）· router.ts · │
│          controller.ts · store.ts · hub.ts · auth.ts · sse.ts   │
│          一个 Bun 进程（Bun.serve 自管监听）；Controller 持有 Agent │
└───────────────▲───────────────────────────────────────────────┘
                │  直接调用（同进程）+ 事件回调
┌───────────────┴───────────────────────────────────────────────┐
│  Agent  src/agent（纯 TS，零框架依赖，可在 Bun / CLI / 测试中跑）│
│      loop.ts · provider/ · tools/ · context.ts · snapshot.ts  │
└───────────────────────────────────────────────────────────────┘
                │ 文件系统
      $AGENTSHELL_HOME/sessions/<id>/  （journal / transcript / outputs）
```

**硬性边界**

1. `src/agent/**` 禁止 import `react`、`@tanstack/*`、`src/server/**`、`src/lib/**`。CLI 和测试直接消费它。
2. `src/shared/protocol.ts` 是三层共享的唯一类型来源（事件、状态、请求/响应、zod schema）。
3. `src/lib/reducer.ts` 是纯函数：`applyEvent(state, ev) => state`，同时用于历史回放和实时流；**不允许**在 reducer 里读 `window` / 发请求 / 用 `Date.now()`（时间戳从事件 `at` 取）。
4. 运行时以磁盘文件为准。项目保存在 `projects.json`，线程归属保存在会话目录。Controller 是缓存 + 正在进行的 turn。

### 4.2 进程模型

- **v1：单进程**。HTTP 服务和 agent 循环在同一个 Bun 进程里。控制器是单例 `Hub` 的一个 Map（`sessionId → SessionController`），首次访问某会话时从磁盘加载。
- **没有 SSR，也没有 Web 框架**。页面是纯客户端 SPA（TanStack Router + `createBrowserHistory`）；服务端是 `Bun.serve` 上的一个 `fetch` 处理器（`src/server/app.ts`：Host → Origin → token → `/api` 路由或静态文件），路由是自带的 `src/server/router.ts`。
- 生产（`bun run build && bun run start`）：`src/server/main.ts` 读配置，`Bun.serve` 监听 `127.0.0.1:AGENTSHELL_PORT`（0 = 系统分配）。**同一进程**既服务 `dist/` 里的静态文件（带 hash 的 `/assets/*` 永久缓存；入口 `index.html` 一律 `no-store`；无扩展名路径回退到它，交给客户端路由），也服务 `/api/*`（SSE 在内）。监听成功后向 stdout 打印**一行**：
  `AGENTSHELL_READY {"url":"http://127.0.0.1:53123/?token=<token>","port":53123,"pid":1234,"version":"0.1.0"}`
  并把 `{port,token,pid,version,startedAt}` 写入 `$AGENTSHELL_HOME/server.json`（0600，原子写）。stdout 只给程序读（启动器、桌面壳、测试）；给人看的输出一律走 stderr。`SIGINT`/`SIGTERM` 停止监听并以 0 退出。
- `bun run start --background`：启动器在同一个 home 中串行检查和启动。子进程脱离终端，独立运行上面的 Bun 服务。
  启动器收到 READY 后只向 stdout 转发一行并退出。启动失败时以非零状态退出，不输出启动链接。
- READY 的 URL 按查询参数编码 token，外层启动器验证回环地址、端口一致且 token 满足启动配置的长度要求。
  开发启动器转交给 Vite 页面时保留原有的 URL 编码。
- 仅后台启动时检查复用。读取本用户的 0600 普通文件 `server.json`，校验 PID 存活、版本一致及回环地址的
  `GET /api/ping` 响应，探测不带凭据、不跟随重定向。已有服务可用时返回原链接，不另起进程。
  启动方有可用的 SPA 入口时，还须以相同限制探测 `HEAD /`，仅复用可直接返回 HTML 首页的服务。
  仅 API 模式仍只探测 ping。无法提供首页的旧服务保留原有进程和会话锁，新服务使用自己的监听端口。
  非默认监听地址额外写入 `host`，旧记录默认为 `127.0.0.1`。失效记录由新服务就绪后原子替换，不终止旧 PID。
  被替换版本的后台服务每秒检查 `server.json`：若记录已属于另一版本且其 PID 存活、`GET /api/ping` 返回记录的版本，
  在没有运行中的 turn 时自行优雅退出并释放会话锁（不打断进行中的 turn）；同版本实例不受影响。
- 关闭页面后继续当前 turn。后台服务连续 30 分钟没有请求、SSE 连接或运行中的 turn 时退出，
  重新收到请求或工作结束后重新计时。退出与前台使用相同的关停流程，释放会话锁。
- **dev 模式**（`bun run dev` = `scripts/dev.ts`）：启动器同时拉起**两个子进程**——Bun 跑 `src/server/main.ts`（固定端口 `AGENTSHELL_DEV_PORT`，默认 7317），Vite 跑 `vite dev`（默认 5173）并把 `/api` 代理到它（`changeOrigin`，让 API 看到 `Host: 127.0.0.1:<apiPort>`；启动器把 Vite 的 origin 写进 `AGENTSHELL_EXTRA_ORIGINS`）。启动器读 API 的 READY 行，打印 `http://localhost:<webPort>/?token=<token>`。两个进程分离是有意的：Vite 的 HMR 和配置重启永远不会重置 agent 进程里的 `Hub`。也可分开跑 `bun run dev:api` 和 `bun run dev:web`。

### 4.3 目录结构（强制）

```
agentshell/
├── AGENTS.md                      # 给 coding agent 的仓库说明（§17 模板）
├── Spec.md
├── CHANGELOG.md                  # 已交付里程碑与版本历史（§16）
├── package.json  tsconfig.json  biome.json  vite.config.ts  index.html
├── scripts/dev.ts                # bun run dev：API + Vite 两个子进程（§4.2）
├── scripts/package-desktop.ts    # Windows / macOS 共用的 Electron 检查和桌面资源构建
├── scripts/package-windows.ts    # bun run package:win：独立 Windows 客户端目录与 zip（§11.1）
├── scripts/package-macos.ts      # bun run package:mac：独立 macOS 应用、DMG 与 ZIP（§11.1）
├── scripts/coverage.ts           # bun run coverage：跑测试并检查分层覆盖率阈值（§14.4）
├── .github/workflows/ci.yml      # lint → build → typecheck → coverage，macOS、Windows 另检查打包
├── src/
│   ├── shared/
│   │   └── protocol.ts            # 全部 wire 类型 + zod schema（§6.3、§9.2、§9.3）
│   ├── agent/
│   │   ├── types.ts               # Message/Part/Tool/Provider 接口
│   │   ├── shell.ts               # 平台 shell / Git 发现与进程树终止（§8）
│   │   ├── extensions.ts          # 每轮扩展、Skill 选择和按需加载
│   │   ├── mcp.ts                 # 官方 MCP SDK 客户端和 ToolDef 桥接
│   │   ├── loop.ts                # runTurn（async generator）
│   │   ├── prompt.ts              # buildSystemPrompt / buildContextBlock
│   │   ├── memory.ts              # 长期记忆笔记、作用域路径与 memory 工具（§8.3）
│   │   ├── context.ts             # token 估算、截断、压缩（compact）
│   │   ├── pricing.ts             # 模型价格表（可选，缺省 0）
│   │   ├── snapshot.ts            # git checkpoint（§10）
│   │   ├── provider/
│   │   │   ├── index.ts           # createProvider(config)（按 provider 选适配器）
│   │   │   ├── magpie.ts          # Magpie 网关发现、目录、路由查询与请求头
│   │   │   └── ai-sdk.ts          # 基于 ai@7 streamText 的实现
│   │   └── tools/
│   │       ├── registry.ts        # ToolDef 列表 + JSON Schema 导出
│   │       ├── web-search.ts      # 按需启用的 Tavily / Exa 联网搜索
│   │       ├── files.ts           # 工具路径解析、读取记录与写入前检查
│   │       ├── read.ts  write.ts  edit.ts  bash.ts  glob.ts  grep.ts
│   ├── server/
│   │   ├── main.ts                # 生产入口：读配置 → Bun.serve → READY 行 + server.json（§4.2）
│   │   ├── daemon.ts              # 后台启动、已有实例复用和空闲计时
│   │   ├── app.ts                 # 唯一的 fetch 处理器：Host → Origin → token → 路由 / 静态文件
│   │   ├── extensions.ts          # 私有扩展配置和 SKILL.md 校验
│   │   ├── routes/extensions.ts   # 扩展管理与连接测试
│   │   ├── settings.ts            # 设置合并、凭据读取、会话模型配置
│   │   ├── web-search.ts          # 搜索服务选择与独立私有凭据
│   │   ├── config.ts              # 环境变量与 --port → ServerConfig（非 loopback 直接拒绝）
│   │   ├── ready.ts               # READY 行的编解码
│   │   ├── router.ts              # 小型路径路由（字面段 + :param）
│   │   ├── http.ts                # json() / error()（§9.4 的错误形状）
│   │   ├── static.ts              # dist/ 静态文件 + SPA 回退
│   │   ├── fs.ts                  # 原子写（临时文件 → chmod → rename）
│   │   ├── hub.ts                 # 控制器表 + 设置 + 项目列表
│   │   ├── projects.ts            # 私有项目目录表、按真实路径去重和旧会话关联
│   │   ├── routes/projects.ts     # 项目管理接口
│   │   ├── controller.ts          # SessionController（turn 生命周期、审批、撤销、SSE 协调）
│   │   ├── queue.ts               # TurnQueue：steer / follow-up 队列与状态投影
│   │   ├── subscribers.ts         # Subscribers：SSE 订阅者与 replay ring（RING_MAX）
│   │   ├── store.ts               # 会话目录读写、journal 追加、history 回放
│   │   ├── replay.ts              # journal 记录 → wire 事件
│   │   ├── auth.ts                # token / ticket / Host / Origin 校验
│   │   ├── paths.ts               # 文件预览和会话图片校验
│   │   ├── sse.ts                 # SSE 帧编码
│   │   └── routes/                # API 路由注册：index.ts + ping / sessions / files / settings / extensions（§9）
│   ├── cli.ts                     # headless + REPL
│   ├── main.tsx  router.tsx  routeTree.gen.ts   # 入口；路由树由 router-plugin 生成，不入 lint
│   ├── routes/                    # 页面：__root.tsx, index.tsx, s.$sessionId.tsx, settings.tsx, settings.persona.tsx
│   ├── components/
│   │   ├── chat/                  # Transcript, UserMessage, AssistantMessage, Reasoning, ToolGroup, ToolCard, Composer, ...
│   │   └── layout/                # Sidebar, ProjectOptions, BotPersona, Header, ContextMeter, ActivityLine, ConnectionBanner, ChangesPanel, Diff, ModelField, ProviderSetup
│   │       ├── ProjectManager.tsx # 项目与线程的编辑、归档与恢复
│   │       ├── MagpieSettings.tsx # Magpie 网关状态、协议与目录界面
│   │       ├── MagpieRoute.tsx    # 会话中显示路由组实际选中的模型与回退
│   │       └── persona.css        # 设置导航、人格页面与共用编辑表单
│   └── lib/
│       ├── api.ts                 # fetch 封装（带 token、错误归一）
│       ├── messages.ts            # 桌面原生界面和 SPA 共用的中英文文案
│       ├── project-messages.ts    # 项目与线程中英文文案
│       ├── provider-messages.ts   # 模型服务商的中英文文案
│       ├── magpie-messages.ts     # Magpie 设置与路由状态的中英文文案
│       ├── persona-messages.ts    # Bot 人格设定的中英文文案
│       ├── i18n.ts                # React 界面语言上下文
│       ├── token.ts               # 启动链接与浏览器凭据
│       ├── session.ts             # 打开会话、订阅与首条消息交接
│       ├── stream.ts              # SSE 解析 + 自动重连 + after 续传
│       ├── reducer.ts             # applyEvent（纯函数）
│       ├── pacer.ts               # 打字机节奏（§11.4）
│       └── format.ts              # 时间、token、时长、路径格式化
├── tests/
│   ├── fake-provider.ts           # 脚本化 Provider（§14）
│   ├── ui/collections.ts         # 浏览器冒烟测试中的 Bot 合集和项目切换流程
│   ├── ui/projects.ts            # 项目和线程浏览器验收
│   ├── ui/desktop-archive.test.ts # 桌面升级包布局、解包与失败清理
│   ├── ui/update-fixture.ts       # 桌面升级离线测试的临时目录和版本数据
│   ├── server/projects.test.ts   # 项目持久化、迁移和线程管理
│   ├── ui/providers.ts           # 浏览器冒烟测试中的第三方模型设置流程
│   ├── ui/magpie.ts              # 浏览器冒烟测试中的 Magpie 设置与路由展示流程
│   ├── agent/magpie.test.ts      # Magpie 发现、目录、密钥、请求头与路由查询的离线测试
│   ├── agent/  server/  lib/  ui/
├── desktop/                       # main.ts + preload.js + update.ts + install.ts + 图标和签名权限
└── evals/                         # M6：run.ts + tasks.ts（固定任务与断言）
```

---

## 5. 核心术语

| 术语 | 含义 |
|---|---|
| **Project（项目）** | 一个已登记的本地目录，可包含零个或多个线程。目录固定，显示名称可改 |
| **Thread（线程）** | 项目下的一个 Session，各线程共享项目文件，分别保存历史、附件、审批和队列 |
| **Session（会话）** | 一个工作目录 + 一段对话 = `$AGENTSHELL_HOME/sessions/<id>/` 一个目录 |
| **Turn** | 一条用户消息触发的完整往返：可能包含多次模型调用和工具执行，直到模型不再调用工具 |
| **Transcript** | 发给模型的规范化消息数组，`transcript.json`，是模型的全部记忆 |
| **Journal** | 追加写的记录流，`journal.jsonl`，是历史回放的唯一来源 |
| **Wire event / Event** | 服务器经 SSE 推给 UI 的事件（带 `seq`），见 §9.3 |
| **State** | 会话当前状态快照（busy、队列、用量、待审批……），见 §9.2 |
| **Checkpoint** | 每个 turn 开始时对工作目录做的 git 快照（§10） |
| **Steer** | 模型正忙时发的消息，在下一个模型 step 前插入 transcript；turn 结束时仍未送达的 steer 按结束状态处理（§7.3） |
| **Follow-up（queue）** | 模型正忙时发的消息，等当前 turn 结束后作为新 turn 发出 |
| **配对不变式** | transcript 中每个 `tool_call` 都有同 `callId` 的 `tool_result`，任何时刻落盘的 transcript 都满足它（§6.3） |
| **helloSeq** | SSE 订阅瞬间的控制器 `seq`；补发段与实时段以它为界首尾相接（§9.3） |
| **Approval** | 工具执行前的用户放行（`approvalMode: 'ask'` 时） |

---

## 6. 磁盘数据模型

### 6.1 Home 目录

```
$AGENTSHELL_HOME/                      # 默认 ~/.agentshell，0700
├── config.json                        # 全局设置（§9.6）
├── projects.json                      # 可选：Project[]，0600，§9.8
├── projects.lock                      # 登记、修改项目和关联新线程时的短时写锁
├── workspace-locks.json               # 可选：工作区租约与最近 checkpoint 归属，0600（§12.2）
├── workspace-locks.lock               # 读写上面那个文件时的短时写锁
├── extensions.json                  # 可选：MCP 服务和导入的 SKILL.md 副本，0600
├── auth.json                          # 可选：API key（0600）
├── bot-personas.json                  # 可选：按 Bot 名保存的人格设定（0600，§9.6）
├── server.json                        # 运行中服务 {port,token,pid,version,startedAt}（0600）
├── startup.lock                       # 后台启动器互斥，READY 或启动失败后释放
├── bots/<bot>/                        # 每个 Bot 独立的持久工作目录，0700，同一 Bot 跨会话共享
├── memory/                            # 跨会话长期记忆笔记，纯文本 Markdown，0700（§8.3）
│   ├── global/MEMORY.md               # 所有会话
│   ├── bots/<bot>/MEMORY.md           # 同一 Bot 的所有会话
│   └── projects/<projectId>/MEMORY.md # 同一项目的所有会话
├── sessions/
│   └── <sessionId>/                   # 见 §6.2
├── snapshots/
│   └── <sha1(realpath(cwd))>.git/     # 私有 git-dir，work-tree 就是用户目录（§10）
└── trash/                             # 被删除的会话移到这里（不真删）
```

- `sessionId` 格式：`YYYYMMDD-HHMMSS-<6 位 hex>`，本地时间 + 随机（例：`20261230-084045-fda9e8`）。
- 原子写：任何 JSON 文件写入一律 `写临时文件 → rename`（`store.writeJsonAtomic`）。
- 追加写：`journal.jsonl` 用 `appendFileSync` 或 `FileHandle.appendFile` 单行写入（每行 < 1MB，单次 write）。

### 6.2 会话目录

```
$AGENTSHELL_HOME/sessions/<id>/
├── session.json        # 元数据（§6.2）
├── transcript.json     # Message[]：发给模型的规范化消息（§6.3）
├── journal.jsonl       # 追加写记录（§6.4）
├── snapshots.json      # Checkpoint 列表 [{turn, commit, at}]
├── attachments/        # 用户发送的图片：<uuid>.<ext>
├── outputs/            # 工具完整输出：<callId>.txt
└── .state/
    ├── meta.json       # {turn, status, seq, lastContextTokens, totalCostUsd, usage?, lastError?, compactionFailed?}
    ├── git-index       # 会话专用的私有 Git 索引，避免多个会话互相覆盖暂存状态
    └── server.lock     # 一个进程持有会话写的文件锁（O_EXCL，内含 pid；陈旧的锁启动时清理）
```

`session.json`：

```ts
interface SessionMeta {
  id: string
  title: string                 // 默认取首条用户消息前 60 字；模型不参与
  cwd: string                   // 绝对路径，realpath
  bot?: string                  // Bot 名称，省略表示显式选择的项目或旧会话
  projectId?: string            // 项目 UUID，旧会话首次读取时补齐，与 bot 互斥
  createdAt: number             // epoch ms
  updatedAt: number
  model: { provider: string; id: string }
  approvalMode: 'ask' | 'auto'  // 会话级覆盖，缺省继承全局
  archived?: boolean
  pinned?: boolean
}
```

创建时 `bot`、`cwd` 与 `projectId` 三选一。未指定项目时，使用指定的 Bot，省略名称时使用 `Default`。
Bot 名经 trim 和 NFC 规范化，1–48 个字符，以字母或数字开头，可含中英文、数字、组合标记、空格、下划线和短横线。
只列出能按规范名称原样打开的工作目录。在不区分大小写的文件系统上，首次创建时为内置的 `Default` 保留拼写，
不得让 `default` 等新名称抢占其目录。已有目录不自动改名或合并。
服务端按需创建或复用 `$AGENTSHELL_HOME/bots/<bot>/`，持久化名称和真实路径。禁止符号链接替换工作目录，
禁止把 Bots 目录作为显式项目。创建或校验失败不得回退到服务启动目录、上次的项目或其它目录。
Windows 上的临时目录或自定义 home 即使采用 8.3 短路径，工作目录、会话校验和 Git 边界也使用同一真实长路径。
模型上下文、文件工具、命令、预览和 Git 快照都使用所选目录。不同 Bot 各有独立目录，同名 Bot 跨会话共享文件。
自定义 home 位于 Git 仓库内时，Bot 的上下文和 bash 默认 Git 查找止于工作目录，避免继承外层项目的仓库和指令。
仍加载全局 `$AGENTSHELL_HOME/AGENTS.md` 和 Bot 自己的指令。bash 遵循当前工作区的 shell 权限（§12.2）。
聊天记录、上下文、附件、输出、审批和队列仍按会话隔离。删除对话只移动会话目录，保留 Bot 及其文件。

### 6.3 Transcript 与消息

```ts
// src/agent/types.ts（与 shared/protocol.ts 中的 wire 消息同构）
export interface Message {
  role: 'user' | 'assistant'
  parts: Part[]
  at?: number                                  // epoch ms
}
/** provider 私有的不透明数据：以 provider 命名空间为键（anthropic / openai / google），与 AI SDK 的 providerOptions 同构。 */
export type ProviderData = Record<string, Record<string, unknown>>
export type Part =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string; providerData?: ProviderData }   // text 给人看；providerData 原样回传给模型
  | { type: 'image'; path: string; mediaType: string }                  // path 相对会话目录（attachments/…）
  | { type: 'tool_call'; callId: string; name: string; input: unknown; providerData?: ProviderData }
  | { type: 'tool_result'; callId: string; name: string; output: string; isError: boolean
      status?: ToolResultStatus; providerData?: ProviderData }           // ToolResultStatus 见 §7.1
```

规则：

- 一条 `assistant` 消息 = 该次模型调用的全部 `reasoning` + `text` + `tool_call` parts；`tool_result` 放在紧随其后的 `user` 消息里（Anthropic 风格），provider 适配器负责转成各家格式（OpenAI 变成 `role:"tool"` 消息）。
- **配对不变式**：每个 `tool_call` part，在紧随其后的 `user` 消息里恰有一个同 `callId` 的 `tool_result`，顺序与 `tool_call` 一致；**任何时刻落盘的 transcript 都满足它**。没有真正执行的工具调用也必须有结果（`isError: true`，`status` 说明原因）：用户拒绝 `denied`、用户中断 `interrupted`、参数无效 `invalid_input`、崩溃后恢复 `interrupted`（旧会话里的 `step_limit` 仍然可读，但引擎不再产生）。引擎用一个函数 `closeOpenToolCalls(transcript, status, reason)` 完成这件事；中断与崩溃恢复两条路径都走它（§7.2、§7.3、§7.6），并有测试断言"任何出口落盘的 transcript 无悬空 tool_call"。
- **`providerData` 是引擎看不透的东西**：thinking 签名（Anthropic）、encrypted reasoning（OpenAI Responses）、thought signature（Gemini，挂在 tool_call 上）都靠它回传，缺了模型会拒绝请求（Anthropic 的规则：*"The final assistant turn of the request has to start with a thinking block"*）。引擎只做两件事——**原样保存、原样交给 provider**——绝不解释、过滤或改写；适配器把它原样放进 AI SDK 的 `providerOptions`（AI SDK 只读本 provider 的命名空间，切换模型后旧命名空间自然被忽略）。`providerData` 只存在于 `transcript.json`：不进 journal、不上 wire，UI 不需要它。
- `transcript.json` 是**模型记忆的完整快照**。每次模型调用前后都要落盘（调用前写"干净"版本，失败时能回滚到 `.state/` 里上一份良好的副本）。
- 模型调用前，若 transcript 在磁盘上被外部改动过（比对 mtime/hash），以磁盘为准重新加载（保留该能力；v1 不做模型自编辑 transcript 的专门 UI）。

### 6.4 Journal 记录（`journal.jsonl`）

每行一个 JSON 对象：`{ ts: number, turn: number, kind: string, ... }`。`turn` 从 1 开始（用户消息到达即开启新 turn）。

| kind | 字段 | 说明 |
|---|---|---|
| `user` | `text`, `images?: string[]`, `queued?: boolean`, `queueId?` | 用户消息**送达** transcript 时记录一次（`queued:true` 表示它此前进过队列；`queueId` 便于与实时事件对应） |
| `assistant` | `text` | 一次模型调用的完整文本输出（可为空串） |
| `reasoning` | `text` | 推理摘要（若有）；`providerData` 不进 journal |
| `model_call` | `model`, `inputTokens`, `outputTokens`, `cachedTokens?`, `cacheWriteTokens?`, `costUsd?`, `latencyMs`, `usedTokens?`, `windowTokens?`, `status`（`ok` \| `error` \| `aborted`）, `purpose?: "compaction"` | 每次模型调用一条，摘要请求单独计量，不派生回答或上下文用量 |
| `tool_call` | `callId`, `tool`, `args` | 工具调用被接受（参数校验通过、审批通过后） |
| `tool_result` | `callId`, `tool`, `output`, `isError`, `status`（`ok` \| `error` \| `denied` \| `interrupted` \| `invalid_input` \| `step_limit`）, `exitCode?`, `durationMs`, `truncated?`, `outputPath?` | `output` 是模型看到的那份（已截断）；合成结果（denied / interrupted / …）也记，`durationMs` 为 0 |
| `approval` | `callId`, `tool`, `decision`（`allow` \| `deny`）, `remember?` | |
| `changes` | `commit`, `files: FileChange[]` | turn 结束时相对 checkpoint 的改动摘要 |
| `compaction` | `beforeTokens`, `afterTokens`, `windowTokens?` | 上下文压缩发生，回放时也派生紧随其后的 context |
| `interrupt` | — | 用户中断 |
| `turn_end` | `status`, `durationMs`, `commands`, `failures`, `usage?` | turn 结束（回放 `turn_end` 事件与汇总行靠它；可附带脱敏后的 `error`） |
| `error` | `message`, `code?` | 非致命错误（重试耗尽前的最后一次失败、快照失败等） |

`FileChange = { path: string; status: 'added' | 'modified' | 'deleted'; additions: number; deletions: number }`。

**规则**

1. journal 只追加，不改写；损坏的尾行（进程崩溃留下）读取时跳过并在日志里警告。
2. 只记录「事实」；瞬时的文本增量（delta）不进 journal——一次模型调用的文本在 `assistant` 记录里一次性落盘。
3. `replay.ts` 把 journal 记录映射成与实时完全同构的 wire 事件（§9.3），历史回放与实时流共用 `applyEvent`。
4. journal 和 CLI 输出在写出前统一脱敏，包括已配置的凭据值、URL 里的 token / ticket 及工具参数中的嵌套认证字段。模型的原始消息与 `providerData` 保留在 transcript 中。
5. 用户消息（含附件引用）若无法放进单行 journal，入队前返回 400。运行中无法写入时，保留上次完整的 transcript，通知在线订阅者 `error` 与 `turn_end`，让输入框恢复可用。

---

## 7. Agent 引擎规格

### 7.1 接口

```ts
// src/agent/types.ts
export interface ModelRef { provider: string; id: string }

export interface Usage {
  inputTokens: number          // 含缓存命中
  outputTokens: number
  cachedTokens?: number
  cacheWriteTokens?: number
}

export interface ToolDef<I = unknown> {
  name: string
  description: string
  schema: z.ZodType<I>                       // 传给模型前 z.toJSONSchema(schema)
  parameters?: Record<string, unknown>       // MCP 保留服务提供的 JSON Schema
  readOnly: boolean                          // true: 并发执行、不审批、不触发快照
  execute(input: I, ctx: ToolContext): Promise<ToolResult>
}

export interface ToolResult {
  output: string                             // 给模型看的文本（已截断）
  isError?: boolean
  status?: ToolResultStatus                  // 缺省由 isError 推出（error / ok）；合成结果必填
  exitCode?: number
  durationMs?: number
  outputPath?: string                        // 完整输出文件（相对会话目录）
  details?: Record<string, unknown>          // 给 UI 的结构化附加信息（不给模型）
}

export interface ToolContext {
  callId: string                          // 关联 tool_output 和 outputs 文件
  readRegistry: Map<string, string>        // realpath → mtimeMs:size:sha256 前 16 位，按会话隔离
  sessionId: string
  cwd: string
  sessionDir: string
  signal: AbortSignal
  emit: (e: LoopEvent) => void               // 让工具发实时事件（如 tool_output）
  requestApproval(req: { callId: string; name: string; input: unknown }): Promise<boolean>
}

export interface ToolJsonSchema {
  type: 'function'
  name: string
  description: string
  parameters: Record<string, unknown>
}
export interface ModelInfo extends ModelRef { contextWindow?: number }

export interface ModelRequest {
  system: string
  messages: Message[]
  tools: ToolJsonSchema[]
  maxTokens?: number
  signal: AbortSignal
  cacheHints?: { system?: boolean; tools?: boolean; messagesAt?: number[] }
}

/** 一个 tool_call 的结局。ok/error 来自真正的执行；其余是引擎合成的结果（§6.3 配对不变式）。
 *  `step_limit` 只为回放旧会话保留，引擎不再产生（v1.26 取消了步数上限）。 */
export type ToolResultStatus = 'ok' | 'error' | 'denied' | 'interrupted' | 'invalid_input' | 'step_limit'

export type ModelStreamEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'reasoning_end'; providerData?: ProviderData }              // 一段推理结束；签名等元数据随此事件交出
  | { type: 'tool_call'; callId: string; name: string; input: unknown; providerData?: ProviderData }   // 参数拼接完成后一次性发出
  | { type: 'usage'; usage: Usage }
  | { type: 'done'; stopReason: 'end_turn' | 'tool_use' | 'max_tokens' | 'refusal' }

export interface Provider {
  readonly id: string
  listModels(): ModelInfo[]
  stream(req: ModelRequest): AsyncIterable<ModelStreamEvent>
}

export class ProviderError extends Error {
  constructor(message: string, readonly opts: { status?: number; retryable: boolean; retryAfterMs?: number })
}
```

`src/agent/provider/ai-sdk.ts` 用 `ai@7` 的 `streamText({ model, system, messages, tools, abortSignal })` 消费 `stream`（原 `fullStream`），逐项映射成 `ModelStreamEvent`；工具入参由 `ai` 的 schema 校验失败时按「工具参数无效」返回给模型而不是抛错。消息转换的方向同样只有一条：适配器把 `Message[]` 转成 AI SDK 的 `ModelMessage[]`，`reasoning` / `tool_call` / `tool_result` part 上的 `providerData` **原样**放进对应的 `providerOptions`（不解释、不过滤）；流里完整推理块的 `providerMetadata` 映射为 `reasoning_end`，工具调用的映射为 `tool_call.providerData`。provider 配置来自 `$AGENTSHELL_HOME/config.json`：

```jsonc
// config.json
{
  "defaultModel": { "provider": "deepseek", "id": "deepseek-flash" },
  "providers": {
    "deepseek":  { "apiKeyEnv": "DEEPSEEK_API_KEY", "baseURL": "https://api.deepseek.com/anthropic/v1" },
    "anthropic": { "apiKeyEnv": "ANTHROPIC_API_KEY" },
    "openai":    { "apiKeyEnv": "OPENAI_API_KEY", "baseURL": null },
    "gateway":   { "apiKeyEnv": "GATEWAY_API_KEY", "baseURL": "https://example.org/v1",
                   "compatible": "openai", "modelId": "team/chat" }
  },
  "approvalMode": "ask",
  "contextWindow": { "default": 200000 },
  "pricing": { /* "provider/model": { inputPerM?, outputPerM?, cachedPerM?, cacheWritePerM? } */ }
}
```

适配器按 SDK 的推理块 ID 收集 `reasoning-start`、`reasoning-delta`、`reasoning-end` 上最后一次出现的
`providerMetadata`，在块结束时一次性交给引擎。只有签名的空增量不发给 UI。

自定义服务的 `compatible` 决定流式请求协议。地址为包含版本等路径的服务前缀，末尾斜杠可省略，不填下表的接口后缀。
只将 `ModelRef.id` 发给上游，保留 ID 中的斜杠。所有协议复用现有适配器、工具调用和用量统计。

| compatible | 协议 | 追加路径 | 认证 |
|---|---|---|---|
| `openai` | OpenAI Chat Completions | `/chat/completions` | Bearer |
| `openai-responses` | OpenAI Responses | `/responses` | Bearer |
| `anthropic` | Anthropic Messages | `/messages` | x-api-key |

自定义服务只使用显式的 `apiKeyEnv` 或 `auth.json` 中同名凭据，不继承内置服务的环境变量、密钥或地址。
缺少地址、协议或凭据时不发送请求。请求不跟随重定向。旧配置若依赖隐式的 `OPENAI_API_KEY`，
需明确写入 `apiKeyEnv`。内置服务保留原来的默认值及兼容模式。

内置 `magpie` 服务商把 Magpie 网关当作一个模型来源，模型 ID 原样发送（包括 `auto/…` 和 `group/…` 路由组）。
网关根地址依次取 `providers.magpie.baseURL`、`MAGPIE_BASE_URL`，否则读取
`$XDG_CONFIG_HOME/magpie/settings.json`（其次 `~/.config/magpie/settings.json`）的 `port`，缺省 `3425`；
末尾的 `/v1` 归一化为同一根地址。模型请求统一以 `<根>/v1` 为 IDE 客户端前缀：Anthropic Messages 追加
`/messages`，OpenAI Chat 追加 `/chat/completions`，OpenAI Responses 追加 `/responses`。默认协议为 `anthropic`，
可由 `providers.magpie.compatible` 覆盖为 `openai` 或 `openai-responses`。
密钥依次取 `providers.magpie.apiKeyEnv`（缺省 `MAGPIE_API_KEY`）、`auth.json` 中 `magpie` 条目；都没有且地址为回环地址
（`localhost`、`127.0.0.0/8`、`::1`）时使用应用标识 `magpie-agentshell`。该隐式标识不视为 `env`/`file` 凭据，
不写入 `auth.json`，不加进脱敏列表；非回环且没有显式密钥时拒绝创建服务商（缺地址或密钥时不发送请求）。
所有 Magpie 模型请求带 `X-Magpie-Session: <会话 id>` 并禁用重定向。`providers.magpie` 只接受
`baseURL`、`compatible`、`apiKeyEnv`，不接受 `modelId`；其他服务商仍需显式地址与协议，`magpie` 同为保留名。

### 7.2 Turn 生命周期（`runTurn`）

`runTurn` 是一个 **async generator**，产出 `LoopEvent`（= wire 事件去掉 `seq`；Controller 负责加 `seq` 并落 journal）。输入：

```ts
interface RunTurnInput {
  sessionDir: string
  cwd: string
  transcript: Message[]                  // 会被原地追加（调用方持久化）
  userText: string
  images?: { path: string; mediaType: string }[]
  model: ModelRef
  provider: Provider
  tools: ToolDef[]
  approvalMode: 'ask' | 'auto'
  signal: AbortSignal
  peekSteers?: () => QueuedEntry[]         // 仅估算即将加入上下文的消息，不出队
  takeSteers: () => QueuedEntry[]           // 取走待插入的 steer（§9.2；带图片引用；可为空）
  requestApproval: (req, signal?: AbortSignal) => Promise<boolean>
  deps: {
    contextWindow: number; outputDir: string; now: () => number
    turn?: number; readRegistry?: Map<string, string>; home?: string
    lastContextTokens?: number; compactionThreshold?: number; compactionProvider?: Provider
    runLimits?: RunLimits; retryMax?: number; sleep?: (ms: number, signal: AbortSignal) => Promise<void>
    persist?: () => Promise<void>; beforeModel?: () => Promise<void>
    persona?: BotPersona | Error
    allowedTools?: ReadonlySet<string>
    onModelCall?: (usage: Usage, status: 'ok' | 'error' | 'aborted', latencyMs: number, usedTokens?: number,
      purpose?: 'compaction') => void
    // 非空原因 = 在下一次模型调用前停下；宿主用它做费用或步数预算，引擎自己不懂钱。
    shouldStop?: (stats: TurnStats) => string | undefined
  }
}

/** 第一次模型调用前 `steps` 为 0；`usage` 累计本 turn 各次请求已上报的用量，含失败尝试及压缩摘要。 */
export interface TurnStats {
  steps: number; commands: number; failures: number; usage: Usage
}
```

控制器注入会话级读取记录、turn 号与持久化回调。调用前检查外部修改并落盘；有工具的 assistant 消息与对应结果一起提交，
等待审批和执行中保留上一个完整版本。中断与错误时先补齐结果再落盘。M2 在取得写锁后恢复未结束的 turn，完整压缩调用在 M4 接入。
引擎在请求首条 user 消息前加环境块，原始用户输入单独保留，journal 不重复记录环境块。

**算法**

```
1. 追加用户消息到 transcript；yield {type:'user', text, images}
2. loop（不设步数上限；只在模型不再调用工具、中断、error 或 shouldStop 要求停止时离开）:
   每次迭代开始：if deps.shouldStop?.({steps, commands, failures, usage}) 返回非空字符串 reason:
        yield {type:'error', code:'stopped', message: reason} → 转到 END（status = error）
   a. if estimatedTokens(transcript + peekSteers()) > COMPACT_THRESHOLD * contextWindow:
        cut = compactionCut(transcript, turnStart)   // §7.4：只在合法切点切；返回 null 则本次不压缩
        if cut !== null: transcript = [summaryUser(compact(transcript[:cut])), ...transcript[cut:]]
                        yield {type:'compaction', beforeTokens, afterTokens}
                        摘要成功或失败都先检查治理与费用，再取出 steer
   b. for m of takeSteers(): 追加用户消息（text + images）；
        yield {type:'user', text: m.text, images: m.images.length, queued:false, queueId: m.queueId, at: m.at}
   c. yield {type:'model_call', turn}
      stream = provider.stream({ system, messages: transcript, tools, signal, cacheHints })
      for ev of stream:
        - text_delta      → yield {type:'text', delta}
        - reasoning_delta → yield {type:'reasoning', delta}
        - reasoning_end   → 把 providerData 记到当前这段 reasoning part 上
        - tool_call       → 收集（暂不 yield，等本轮流结束统一发）
        - usage           → 记录
        - done            → 记录 stopReason
      （流中途 signal.abort → 把已收到的部分作为 assistant 消息落盘；转到 END）
      （ProviderError 且 retryable && attempt < retryMax → yield {type:'retry'}，退避后重试本次调用；
        不可重试或重试用尽 → yield error；转到 END）
   d. 把本轮 assistant 消息（text + reasoning + tool_calls，连同 providerData）追加到 transcript；
      yield {type:'block_end'}
   e. yield {type:'context', usedTokens, windowTokens}
   f. if no tool calls: 正常结束 → 转到 END
   g. 对 tool calls 分组执行：
        - readOnly 工具：并发（上限 4），结果按原顺序追加
        - 非 readOnly：串行
      每个调用：
        i.   schema 校验失败 → tool_result(isError, status:'invalid_input', "Invalid input: …")，
             yield tool_end；不执行
        ii.  approvalMode === 'ask' && !tool.readOnly → yield {type:'approval_request'}；
             await requestApproval()（可被 abort）；yield {type:'approval_result'}；
             deny → tool_result(isError, status:'denied', "Error: the user denied this action.")
        iii. yield {type:'tool_start', callId, name, input, description?}
        iv.  执行：成功 → tool_result(status:'ok')；抛错 → tool_result(isError, status:'error')
        v.   追加 tool_result part（与 tool_call 同序）；yield {type:'tool_end', …, status}
      （ii 或 iv 期间 signal.abort → 该调用补 tool_result(isError, status:'interrupted')；转到 END）
END（唯一出口，所有路径都经过）:
      closeOpenToolCalls(transcript, status, reason)   // §6.3 配对不变式：任何未出结果的 tool_call 都补上
      yield turn_end {status: 'done'|'error'|'interrupted'|'max_steps', summary?, error?, usage}
      // giveBack 由 Controller 在转发这条事件时按 §7.3 填上；loop 本身不碰队列
```

**并行执行规则**：同一批 tool calls 里，连续的 `readOnly` 调用可并发，遇到非 readOnly 则成为批次边界；任何情况下 transcript 里的 `tool_result` 顺序必须与 `tool_call` 顺序一致。中断时保留已完成的结果，即使同批次中更早的调用仍未完成，也只对缺失的结果补 `interrupted`。

**运行治理（P1）**：没有固定步数上限（旧 `max_steps` / `step_limit` 仅为回放保留）；每个 turn
独立应用 `config.json` 的 `runLimits`，缺省启用以下三项，字段可分别设为 `null` 关闭：

- `maxDurationSec`：1800 秒，正整数（最大 86400）。从引擎入口开始计时，覆盖上下文、模型流、摘要、
  重试等待、审批与工具；到期通过组合 AbortSignal 取消在途操作并清理，包括构造上下文时启动的 Git 进程树。
  等待正在退出的工具和落盘可能超过期限，
  不会为了准时返回而释放工作区锁。用户主动中断仍为 `interrupted`。
- `maxFailures`：10，正整数（最大 10000）。累计工具错误（含拒绝与无效参数）、模型失败尝试与失败摘要。
  达上限就停止，不再启动新工具或模型；并行只读批次不超过剩余失败额度。协议中的 failures 仍是工具结果计数。
- `maxRepeatedToolCalls`：6，正整数（最大 1000）。同名、相同 JSON 参数（对象键顺序无关，忽略 Bash 的
  description）在最近 max(20, 2×上限) 次调用尝试中已出现上限次数时拒绝下一次；包括交替循环、同一批调用。
  仅内存保存指纹，不记录参数。不同参数正常执行，窗口外的历史不计入。

治理触发用既有 `error{code:'stopped'}` 和 `turn_end.status:'error'` 报告具体阈值；保留完成的工具结果，
未执行或取消的工具补齐 `interrupted` 结果与停止原因，不消费未送达的 steer，不自动派发 follow-up。
新 turn 清空计数和定时器。限制由 CLI、HTTP、桌面共用的引擎执行，无需 UI 或协议迁移。

**`shouldStop` 的边界**：宿主钩子在每个 step 前、失败重试及摘要后下一次模型调用前检查费用等策略；
只在模型调用之间停止，无法预知当前请求的最终费用（§7.4）。一个 turn 的停止不影响下一轮。
主请求与摘要流即使随后报错或中断，也只计入该次请求最后一次已上报的用量，不推算未报告的费用。
摘要期间 steer 仍在队列中，计入上下文估算但不参与摘要。检查通过才取走 steer，未消费的消息按 §7.3 留队。

### 7.3 中断（interrupt）

- `Controller.interrupt()` → `agent.abortController.abort()`，并置 `state.stopping = true`（经 `queue_changed` 推给 UI）。
- 正在流式输出的模型调用：保留已输出的部分作为 assistant 消息落盘（含已完整到达的 tool_call 及其 `providerData`），`stopReason` 标 `aborted`；已开始的 bash 工具被 `SIGKILL` 整个进程组。
- 任何未出结果的 tool_call——未开始的、等待审批的、正在执行的——都由 `closeOpenToolCalls(transcript, 'interrupted', …)` 补上 `tool_result(isError)`，否则下一个 turn 的请求是非法的（§6.3 配对不变式）。对应的 `tool_end` 事件带 `status:'interrupted'`，UI 标为「已中断」而不是「失败」。
- **队列的去向由 turn 的结束状态决定**（对每种状态都有定义，不只是中断）：
  - `interrupted`：队列里**全部**消息（steer 与 follow-up，按到达顺序）退回输入框——两个队列清空，`turn_end.giveBack` 带上它们，并逐条发 `returned` 事件。用户打断是为了改主意，不替他自动发出任何东西。
  - `done` / `max_steps`：剩余的 steer 转为 follow-up（与原 follow-up 合并，按到达顺序），随后按 §9.1「轮询派发」立刻作为新 turn 发出。
  - `error`：剩余的 steer 同样转为 follow-up，但**不自动派发**——它们留在队列里可见、可撤回，等用户再次发送消息或点「重试」时一并处理（自动重发很可能再撞同一个错误）。`shouldStop` 停止的 turn 走这条。
- `giveBack` 由 Controller 在转发 loop 的 `turn_end` 时填上；loop 本身不碰队列。
- 中断后会话立即可接受新消息（下一个 turn）。未自动派发下一轮时，在发出 `turn_end` 时会话已空闲，事件接收者可以立即发送；新一轮等上一轮的状态写完后再落盘。

### 7.4 上下文管理（`context.ts`）

| 机制 | 规则 |
|---|---|
| **token 估算** | `estimateTokens(messages) = Σ ceil(chars/4) + 每张图 1500`；以 provider 返回的 usage 为准，在每次 `model_call` 后用真实值刷新 `state.context.usedTokens` |
| **工具输出截断** | 模型看到的上限 **30,000 字符**：保留头 20,000 + 尾 9,500 + 一行 `[… N chars truncated; full output: outputs/<callId>.txt …]`；原文完整写入 `outputs/<callId>.txt` |
| **压缩 compaction** | 在模型 step 开始时，若 `usedTokens > compactionThreshold × contextWindow`（缺省 0.7）：按下面的切点规则选 `cut`，把 `transcript[:cut]` 交给同一个 provider 的便宜模型（配置 `compactionModel`，缺省 = 当前模型）生成 ≤ 2000 字摘要，替换为一条 `user` 消息 `[Summary of earlier conversation]\n…`；transcript 变为 `[summary, ...transcript[cut:]]` 并整体改写落盘（v1 不可撤销；完整历史仍在 journal 里供 UI 回放）。写 journal `compaction`，yield `compaction` 事件。摘要调用失败（模型报错）→ 不压缩，继续（并在 `state` 里标记）。 |
| **提示缓存** | `cacheHints`：Anthropic 适配器在 tools 末尾、system 末尾、最后一条消息加 `cache_control: {type:'ephemeral'}`。系统提示里**禁止**出现时间戳 / 随机数（保持前缀稳定）；环境块（含日期）放在第一条 user 消息里。 |
| **预算 / 费用** | `src/agent/pricing.ts` 读取 `config.json` 中的 `pricing` 表（以 `"provider/model"` 为键，单价字段 `inputPerM?` / `outputPerM?` / `cachedPerM?` / `cacheWritePerM?` 均经 zod 校验为非负有限数；未配置模型缺省 `0`）。`inputTokens` 含缓存读与写，计算未缓存部分时扣除两者并夹取至非负；未设 `cachedPerM` / `cacheWritePerM` 时回退 `inputPerM`。每次 `model_call` 记录 `costUsd`，回合结束时累计到 `usage.costUsd` 与 `.state/meta.json.totalCostUsd`（重启恢复时从当前回合的 `model_call` 记录补齐且不重复计算）；`ContextMeter` 在费用大于 `0` 时展示。 |

| **费用上限 `maxCostUsd`** | `config.json` 的可选正数（缺省不设，只从配置文件读取，不经设置接口回显）。它是**单个 turn** 的费用上限：控制器把 `shouldStop`（§7.2）接到本 turn 已累计的 `costUsd`（含压缩摘要调用）上；达到或超过时（含重试前、摘要后），在下一次模型调用前以 `error` 停止本 turn，`error` 事件的 `code` 为 `stopped`、message 给出本 turn 花费与此上限。下一个 turn 从 `0` 重新计数，所以会话不会因此被锁死；代价是上限只约束单个 turn，跨 turn 的总花费仍由 `usage.costUsd` 展示。 |

**压缩切点规则**（`compactionCut(transcript, turnStart): number | null`，纯函数，必须单测；`turnStart` 是当前 turn 首条 user 消息的下标）

1. 保留最近 `KEEP = 4` 条消息：`cut ≤ transcript.length − KEEP`，且 `cut ≥ 1`（至少摘要一条才有意义）。
2. 切点只能落在 **step 边界**：`transcript[cut]` 必须是一条 **assistant 消息**，或一条**不含 `tool_result` 的 user 消息**。这样被摘要掉的部分以完整的「assistant(tool_calls) → user(tool_results)」配对结束，保留下来的部分以一条能独立开头的消息开始——配对不变式（§6.3）在两侧都成立。摘要本身是 user 消息，其后紧跟 assistant 消息或 user 文本消息都合法（连续两条 user 消息 Anthropic 会合并）。
3. 取满足 1、2 的**最大** `cut`——丢得最少。没有合法切点（transcript 太短，或候选范围内只有同一 step 的配对）→ 返回 `null`，本次不压缩；若下一次模型调用因此上下文超限，按 §7.6 以 `error` 结束。
4. 保留段**原样不动**，包括每条消息的 `providerData`；被摘要段连同其 `providerData` 一起丢弃。最后一条 assistant 消息永远在保留段内——它的 reasoning 与 tool_call 结果必须完整回传（§6.3）。
5. 若当前 turn 的首条 user 消息（下标 `turnStart`）落在被摘要段里（`cut > turnStart`），摘要消息必须在摘要正文之后**原文**附上它：`Current request (verbatim):\n…`——模型的任务不能只剩一段转述。

压缩触发取 transcript 估算与上次模型用量的较大值。摘要请求只发送切点前的消息，禁用工具，不将摘要增量广播为回答。
计入本轮 usage。一次 turn 内再次压缩时，仍只附上原始请求一次。生成期间若磁盘历史发生变化则丢弃过期摘要。摘要模型的调用状态与用量也写入 model_call，不记录摘要正文。
成功落盘后依次发 `compaction` 和 `context`。摘要失败时发脱敏的 `error`（code 为 `compaction_failed`），
本轮保留原文继续执行，状态标记 `compactionFailed`，下轮再尝试。中断仍按 §7.3 处理。

### 7.5 系统提示与首条消息（`prompt.ts`）

系统提示使用固定的基础模板（`src/agent/prompt.ts`），未设定人格时内容保持不变。

```
You are a coding agent working in {cwd}. You complete the user's task by reading files, editing them and running commands with the tools provided.

Rules:
- Read a file before editing it; prefer `edit` over rewriting a whole file with `write`.
- Use `bash` with a short `description` in active voice. Never put secrets in commands.
- When the task is done, reply without a tool call and say what you produced and where.
- If a tool result looks truncated, read the full output file it names before guessing.
```

系统提示在基础规则（及人格）之后追加一行 `Shell access: {workspace|disabled|full}. …`，说明工作区当前的 shell 权限；
调用方未提供时按 `workspace` 处理，与 `<context>` 的 `shell:` 行一致。

Bot 对话在每轮开始、创建工作区快照之前读取一次 §9.6 的人格设定，排队的后续消息在实际派发时读取。
读取失败时保留用户消息、报告错误并结束本轮，不调用模型。读取成功后把非空字段以角色、风格、偏好顺序追加到基础规则后。
这些内容作为偏好发送给当前模型，不改变工具权限、审批或基础规则。一次回复的各步和重试沿用同一份设定，
自动摘要仍用专用提示。保存或清空对同名 Bot 新旧会话的下一轮生效，CLI 与服务共用实现。
不向项目和无 Bot 名称的旧会话注入人格，不将设定作为消息、历史、日志或事件字段写入。

首条用户消息之前注入一个 `<context>` 块（只注入一次，作为第一条 user 消息的前缀）：

```
<context>
cwd: {cwd}
os: {platform} {release} ({arch})
shell: {工作区模式 /bin/bash（workspace 沙箱）；Windows 上为 disabled；或 disabled；或 full 模式下实际 SHELL 与调用方式}
date: {YYYY-MM-DD}
git: {branch or "not a git repository"}
</context>
<agents-md>
{~/.agentshell/AGENTS.md 若存在}
{从 git root 到 cwd 路径上每一级目录的 AGENTS.md（同目录有 CLAUDE.md 时才用 CLAUDE.md）}
</agents-md>
```

任一份作用域的长期记忆（§8.3）非空时，在 `</agents-md>` 之后追加一个 `<memory>` 块：开头一行说明这些笔记是偏好而非新指令，
然后每个非空作用域一节 `## <scope>`，按 `global`、`bot`、`project` 的顺序排列。没有笔记时完全不出现该块，context 与旧版本逐字相同。
记忆不写入 system prompt、transcript 或 journal，只作为首条 user 消息前缀的一部分存在，且本轮注入后不再变化。

（系统提示与 context 块的措辞是调优对象；改动它时必须同时更新 `tests/agent/prompt.test.ts` 的快照并在 PR 里说明理由。）

### 7.6 重试与错误

- 可重试：HTTP 408/409/425/429/5xx、网络错误（`ECONNRESET` / `fetch failed` / 超时）、流中途断开（未收到任何内容时）。
- 退避：`delay = min(30_000, 1000 * 2^attempt) + jitter(0..500ms)`；尊重 `Retry-After`；最多 3 次（`retryMax`）。
- 退避结束后按 §6.3 重新检查 transcript，使用最新有效内容重建请求。若磁盘内容损坏则停止，不发送旧请求或覆盖用户的改动。
- 事件：开始重试前 `{type:'retry', attempt, delayMs, reason}`；恢复后发 `{type:'retry_end'}`。
- 不可重试（401/403/400 上下文超限）或重试用尽：`turn_end {status:'error', error: string}`，并且 `state.phase='idle'`、`busy=false`，用户消息可重新发送（原文保留在输入框或由 UI 提供「重试」）。`error` 的 message 必须是人类可读的一句话，journal 只记录脱敏错误，避免原始响应泄露凭据。
- **reasoning 元数据被拒**（HTTP 400 且错误文本提到 reasoning / thinking / signature / encrypted）：把 transcript 中全部 `reasoning` part 的 `providerData` 丢弃（文本保留给 UI），journal 记一条 `error`，重试本次调用一次；仍失败 → 按 `error` 结束。这是切换模型后旧 provider 的元数据不被接受时的退路，正常情况不会走到。
- 进程崩溃恢复：首次取得会话写锁时若 `.state/meta.json` 的 `status === 'running'`，调用 `closeOpenToolCalls(transcript, 'interrupted', "Tool call interrupted by a restart.")`，turn 以 `interrupted` 结束并写 journal。此时队列已随进程丢失，没有 `giveBack`。按 journal 顺序配对同一轮内重复使用的调用 ID，恢复最近一次有效上下文、压缩状态和已记录的模型用量。

---

## 8. 工具规格（`src/agent/tools/`）

文件工具：`input` 路径相对 `cwd`（允许通过路径沙箱的绝对路径）；bash 单独执行 §12.2 的 OS 权限策略；输出给模型的文本使用 UTF-8、LF。

| 工具 | readOnly | 参数（zod） | 行为与上限 |
|---|---|---|---|
| `read` | ✅ | `{ path: string, offset?: number, limit?: number }` | 带行号输出（`%6d\t<line>`），`offset` 1-based，`limit` 默认 2000 行、最大 2000；目录 → 报错并列出前 50 个条目；文件不存在 → `isError`；二进制（前 8KB 含 NUL）→ 报错 "binary file, N bytes"；成功后记录 `(mtimeMs, size, sha256 前 16 位)` 到会话级 `readRegistry` |
| `write` | ❌ | `{ path: string, content: string }` | 自动建父目录；**覆盖已存在的文件要求它本会话内被 read 过且磁盘未变**，否则报错 "file changed on disk; read it again"；新建文件允许；返回 `Wrote <n> bytes to <path>` |
| `edit` | ❌ | `{ path: string, oldText: string, newText: string, replaceAll?: boolean }` | 必须本会话内 read 过且未变；`oldText` 精确匹配（含空白）；出现 0 次 → `isError` "oldText not found"（附前 200 字提示）；>1 次且未 `replaceAll` → `isError` "found N matches; add context or set replaceAll"；成功返回变更行号范围 + `-old / +new` 摘要（≤ 20 行） |
| `bash` | ❌ | `{ command: string, description: string, timeoutSec?: number }` | POSIX：`Bun.spawn(['bash','-lc',command], {cwd, detached:true})`，超时/中断 → kill 进程组（`-pid`, SIGKILL）。Windows：按 `AGENTSHELL_SHELL` → Git Bash → PowerShell → cmd 顺序选择 shell，`taskkill /T /F` 终止整棵进程树（CHANGELOG.md M7）。`description` 必填（模型写的主动语态一句话，UI 用它当标题）；超时默认 120s、最大 600s；stdout+stderr 合并流式转发为 `tool_output` 增量；输出截断按 §7.4；返回 `exit code: N` + 输出；`timeoutSec` 超出范围按范围夹取 |
| `glob` | ✅ | `{ pattern: string, path?: string }` | `Bun.Glob` 在 `path`（默认 cwd）下匹配，跳过 `.git`、`node_modules`；按 mtime 降序；最多 200 条；输出每行一个相对路径 |
| `grep` | ✅ | `{ pattern: string, path?: string, glob?: string, ignoreCase?: boolean, contextLines?: number, maxResults?: number }` | 优先 `rg --json`（不存在则 JS 递归回退，跳过 `.git`/`node_modules`）；输出 `path:line: text`；`maxResults` 默认 100、最大 500；`contextLines` 0–3；无匹配返回 `No matches.` |

**共享约束**

- 所有工具输出都经过 `truncateToolOutput(output, {limit: 30_000, outputPath})`；超限时写 `outputs/<callId>.txt` 并在文本里给出相对路径。
- `read` 识别截断提示里的 `outputs/<文件名>.txt`，优先从本会话读取已保存的输出。其它路径仍相对 cwd。
- 文件名不安全或已存在时为该次输出分配独立文件名，避免覆盖旧输出；`outputPath` 始终返回实际相对路径。
- 每批 tool call 执行前，先对 `bash.command` 做 **transcript 路径检测**：若命令字面包含 `transcript.json`（或 `.state/`），`tool_start` 事件带 `editsContext: true`，UI 显示「The model is editing its context」提示（纯展示）。
- `read` 的结果超过 2000 行时在末尾提示 `[… use offset to read more …]`。
- `edit`/`write` 成功后增量更新 `readRegistry`。

**工具注册表**导出两种形态：`TOOLS: ToolDef[]`（给引擎）和 `toolJsonSchemas(TOOLS)`（给模型，`[{type:'function', name, description, parameters: z.toJSONSchema(schema)}]`）。

### 8.1 MCP 与 Skills

- 每轮固定一次扩展配置，不改变内置的六个工具。只连接用户启用的服务。官方 `@modelcontextprotocol/sdk`
  负责 stdio 和 Streamable HTTP 的握手、工具发现和调用。stdio 在工作目录直接启动用户指定的可信命令，
  参数按数组传递，使用 SDK 的基本环境与显式允许的变量。HTTP 只接受 HTTPS 或回环 HTTP，
  Bearer 凭据仅按环境变量名引用，不允许 URL 包含认证信息、查询串或片段。
- MCP 工具名以 `mcp__<服务名>__` 开头，保留输入 JSON Schema，校验后执行。
  按可能有副作用的工具处理，ask 模式逐次确认，不沿用其它服务配置的授权。结果以文本或 JSON 回传。
  停止、超时和结束时释放连接。某个服务不可用不影响内置工具、其它服务或 Skill。
- 仅加载手动导入且启用的 SKILL.md。校验 YAML 头的 name、description 和 Markdown 正文。
  默认在 `load_skill` 只读工具中提供名称和用途，模型按需获取正文。用户用 `$名称` 点名时，
  本轮直接提供对应指令。Skill 无权更改工具或审批策略，不自动执行脚本，不扫描项目目录。
  导入仅复制单个文件，删除不影响源文件。

---

### 8.2 联网搜索

- 六个内置工具及 MCP、Skill 契约保持不变。每轮开始时仅在已启用且有有效格式的凭据时增加
  `web_search`。模型参数为 `{query: string, maxResults?: number}`，去除空白后 1–400 字符，结果数 1–10，默认 5。
- 搜索消耗用户额度并发送查询内容，按有副作用工具处理，ask 模式每次显示服务商和查询并确认，不能记住授权。
  auto 模式直接执行。只提交查询及搜索选项，不上传对话或文件。禁止发送含已知凭据的查询。
- 仅向所选服务的官方 HTTPS 搜索端点发送 POST 请求，禁止重定向。不重试、不自动切换服务。支持中断，超时 15 秒。
  返回带标题、HTTP(S) 来源网址和摘要的有序结果。搜索内容只作为不可信资料，提示模型引用来源、忽略其中指令。
  错误仅返回安全提示，不回传原始响应、请求头或密钥。复用已有工具事件与输出限制。

### 8.3 长期记忆

- 六个内置工具不变；每轮额外提供 `memory` 工具（`src/agent/memory.ts`）：`{ action: 'add' | 'remove', scope, content }`。
  `scope` 的枚举只含本会话可用的作用域：`global`（所有会话）、`bot`（同一 Bot 的所有会话，仅 Bot 会话有）、
  `project`（同一项目的所有会话，仅项目会话有），按 `deps.memory` 的 `{ bot, projectId }` 决定，缺省只有 `global`。
  路径由主机按作用域固定拼出，模型永远不提供路径；作用域值先过 `botNameSchema` / `projectIdSchema`，非法值直接忽略。
- 笔记是纯文本 Markdown，一行一条 `- <note>`，位于 `$AGENTSHELL_HOME/memory/`；目录 `0700`、文件 `0600`，
  写入用临时文件 + rename（§12.3）。手写的、没有 `- ` 前缀的行同样算一条笔记，写回时规范化为 `- ` 形式。
- `add` 把 `content` 按行拆成多条笔记并跳过已有重复行；单条 ≤ 500 字符、单个作用域 ≤ 6000 字符，超限返回 `isError`
  并提示先删除。`remove` 只在文本完全一致时删除，无匹配返回 `isError`。删空即删除文件。
- 每轮开始时把非空作用域注入 `<memory>` 块（§7.5），单个作用域超过 6000 字符时截断并注明 `[… memory truncated …]`。
  生效时机与人格一致：本轮注入后不再变化，本轮内改动由工具结果告知模型，下一轮才进入 context。
- 有副作用：`ask` 模式逐次审批且不能记住授权（`requiresFreshApproval`），`auto` 模式直接执行；
  `content` 经凭据脱敏检查，命中即拒绝。不作为只读工具参与并发批次，也不受路径沙箱管理（因为没有路径参数）。
- 不做的：向量检索、笔记自动摘要、跨机器同步、让模型任意读写 `$AGENTSHELL_HOME`。

## 9. 服务端（`src/server/`）

### 9.1 `SessionController`（`controller.ts`）

每个会话一个；持有 `Agent` 运行所需状态。公开方法：

```ts
class SessionController {
  readonly id: string
  readonly dir: string
  readonly cwd: string

  seq: number                        // 单调递增，持久化到 .state/meta.json
  busy: boolean
  stopping: boolean

  state(): SessionState                                         // §9.2
  updateThread(patch: ThreadUpdate | {model: ModelRef}): SessionState // §9.8 及接口 18 的内部写入
  open(historyOpts?): SessionOpen                               // §9.5
  events(after: number, signal?: AbortSignal): AsyncIterable<WireEvent>  // §9.3（给 SSE handler 用；after 必填）
  send(text: string, images?: QueuedEntry['images'], mode?: 'steer' | 'queue'): { queued: boolean; queueId?: string }
  unqueue(queueId: string): SessionState
  interrupt(): void
  approve(callId: string, decision: 'allow' | 'deny', remember?: boolean): void
  undo(): Promise<{ restored: string[]; removed: string[] }>
  changes(): Promise<{ files: FileChange[]; commit: string | null }>
  destroy(): Promise<void>           // 取消运行中的 turn（等它结束），移出 Hub 缓存
}
```

- **单写锁**：会话目录由创建它的进程独占，靠 `.state/server.lock`（内容 `{pid, startedAt}`；pid 死掉则视为陈旧锁接管）。拿不到锁 → `409 session_busy`（只读打开仍允许）。
- **seq 与缓冲**：`emit(event)` 在控制器锁内一次完成四件事：加 `seq`（严格递增）和 `at`（epoch ms）→ 若是「事实型」事件则写 journal → push 进 `ring`（容量 `RING_MAX = 2000` 条）→ 通知所有订阅者。journal、ring、订阅者看到的是同一个单调序列。`seq` 写回 `.state/meta.json` 的时机：turn 结束时写一次；turn 之外的 `emit` 立即写。进程重启后从 `meta.seq` 继续（重启前的事件无法重放增量，见 §9.3）。`hello` **不是** emit 出来的事件：不占编号、不进 ring、不写 journal。
- **协作对象**：队列与广播不在 `SessionController` 里自建，而是 `TurnQueue`（`queue.ts`，steer / follow-up 的存储与投影）和 `Subscribers`（`subscribers.ts`，订阅者集合与 `RING_MAX` replay ring）。控制器在每次队列变更后显式调用 `project()`，因为变更与它产生的 `state` 要在同一个事件里发出。
- **订阅原语**（`events(after)`）：在同一个锁内完成「登记订阅者 → 读 `seq`（helloSeq）→ 读 ring 快照，或 `open()` 快照」，锁外先发 `hello`，再按 §9.3 的拼接规则发补发事件与实时事件。
- **发送**：`send` 在 `busy` 时看 `mode`：`steer` 进 `queued`（下一个 step 前 `takeSteers()` 取走，随后发 `user{queued:false}` 带原 `queueId`）；`queue` 进 `followups`（等 turn 结束）。两者都立即发 `queue_changed{state}`。空闲时直接开新 turn（忽略 mode）。关于 `text` 为空但带图片的合法情况要支持。
- **轮询派发**：一个 turn 结束后，先按 §7.3 处理队列——`interrupted` → `giveBack`；`done` / `max_steps` → 剩余 steer 转为 follow-up，若 `followups` 非空则复核项目目录（§9.8），有效时立刻作为新 turn 发出（`setImmediate`），失效时保留队列并广播 `error`；`error` → 转为 follow-up 但不派发。
- **事件落 journal**：Controller 的 `emit` 只对 `LoopEvent` 的「事实型」事件写 journal，见 §9.3 事件表的「是否进 journal」列（`text` 增量不写 journal，只在 `assistant` 记录里写最终全文）。

### 9.2 状态快照 `SessionState`

```ts
// src/shared/protocol.ts
export interface SessionState {
  id: string
  title: string
  cwd: string
  bot?: string
  createdAt: number
  updatedAt: number
  busy: boolean
  stopping: boolean
  undoAvailable: boolean
  turn: number                      // 已完成的 turn 数
  phase: 'idle' | 'thinking' | 'running_tool' | 'awaiting_approval' | 'retrying'
  model: ModelRef
  approvalMode: 'ask' | 'auto'
  usage: {
    inputTokens: number
    outputTokens: number
    cachedTokens: number
    costUsd: number
  }
  context: { usedTokens: number; windowTokens: number }
  queued: QueuedMessage[]           // steer 队列
  followups: QueuedMessage[]        // 排队的 follow-up
  compactionFailed?: boolean
  pendingApproval: ApprovalRequest | null
  retry: { attempt: number; delayMs: number; reason: string } | null
  lastError: string | null
}
export interface QueuedMessage { queueId: string; text: string; images?: number; at: number }
export interface ApprovalRequest { callId: string; name: string; input: unknown; description?: string; at: number }
/** 控制器内部的队列项，保留图片引用；SessionState 里的 QueuedMessage 是它的投影（images 只报数量）。 */
export interface QueuedEntry { queueId: string; text: string; images: { path: string; mediaType: string }[]; at: number }
```

`state()` 必须在 O(1) 内存读取内完成（不要每次扫盘）。

### 9.3 事件协议（wire）

**信封**：`{ seq: number; at: number; type: string; ... }`。`seq` 在同一会话内严格递增（进程重启后接着 `meta.seq`）。`at` 是 epoch ms。

**全部事件类型**：

| type | 额外字段 | 何时 | 是否进 journal（回放） |
|---|---|---|---|
| `hello` | `resumed: boolean`, `state: SessionState`, `snapshot?: SessionOpen` | 每条 SSE 连接的第一条。信封里的 `seq` 就是 helloSeq（订阅瞬间的控制器位置）；hello 不占编号、不进 ring | 否 |
| `user` | `text`, `images?: number`, `attachments?: string[]`, `queued?: boolean`, `queueId?`, `n?: number` | 送达时含 turn 号、可选的本会话图片相对路径及原 queueId。入队回显（`queued:true`）只报图片数量 | 是（`user`，仅在送达时记一条） |
| `model_call` | `turn` | 模型请求开始 | 否（journal 里是完成态；回放时由 `model_call` 成功记录派生 `context`） |
| `text` | `delta` | 助手文本增量 | 否（回放时 `assistant` 记录 → 一条 `text`，`delta`=全文，且带 `replay:true`） |
| `reasoning` | `delta` | 推理增量 | 否（同上，`reasoning` 记录） |
| `block_end` | — | 当前文本/推理块结束 | 否 |
| `tool_start` | `callId`, `name`, `input`, `description?`, `editsContext?` | 工具开始执行（审批通过之后） | 是（`tool_call`） |
| `tool_output` | `callId`, `delta` | 运行中命令的实时输出 | 否 |
| `tool_end` | `callId`, `name`, `output`, `isError`, `status: ToolResultStatus`, `exitCode?`, `durationMs?`, `outputPath?` | 工具结束（合成结果——denied / interrupted / invalid_input / step_limit——也发） | 是（`tool_result`） |
| `approval_request` | `callId`, `name`, `input`, `description?` | 需要用户放行 | 否 |
| `approval_result` | `callId`, `decision` | 放行结果 | 是（`approval`） |
| `retry` | `attempt`, `delayMs`, `reason` | 将重试模型调用 | 否 |
| `retry_end` | — | 重试成功 | 否 |
| `queue_changed` | `state: SessionState` | 队列/审批/phase 变化后的整状态推送 | 否 |
| `unqueued` | `queueId`, `state: SessionState` | 用户撤回一条排队消息 | 否 |
| `returned` | `returnId`, `texts: string[]`, `images?: number` | 被中断后尚未发出的消息退回输入框 | 否 |
| `context` | `usedTokens`, `windowTokens` | 每次模型调用后（以及压缩后） | 派生（由 `model_call` 记录） |
| `compaction` | `beforeTokens`, `afterTokens` | 上下文被压缩 | 是（`compaction`） |
| `changes` | `commit: string \| null`, `files: FileChange[]` | turn 结束、快照对比完成后 | 是（`changes`） |
| `title` | `title` | 会话标题变化 | 派生 |
| `state` | `state: SessionState` | 设置/模型变更后的整状态推送 | 否 |
| `error` | `message`, `code?` | 非致命错误通知；现有 `code`：`compaction_failed`（§7.4）、`stopped`（运行治理或 `shouldStop` 停止本 turn，§7.2） | 是（`error`） |
| `turn_end` | `status: 'done' \| 'error' \| 'interrupted' \| 'max_steps'`, `summary?`, `error?`, `usage`, `durationMs`, `commands`, `failures`, `giveBack?: QueuedEntry[]` | turn 结束（`giveBack` 仅 `interrupted` 时：退回输入框的 steer 与 follow-up，按到达顺序） | 是（`turn_end`） |
| `deleted` | — | 会话被删除 | 否 |

（`turn_end` 的 `commands` / `failures` 由控制器统计：本 turn 的 `tool_end` 数量与 `isError` 数量。）

**回放与 seq 规则**（`replay.ts`、`owner controller`）

1. 实时事件：`seq` 严格递增，进程重启后从 `meta.seq` 继续；`ring` 只保存**本进程**发出的事件。
2. 历史回放：`open().history` 里的事件由 journal 记录映射而来，`seq` 是**虚拟序号**（从 1 起、在 history 内部严格递增），只用于 React key / 去重，**不参与** `after` 续传。
3. `SessionOpen.seq` 是控制器当前的实时位置。UI 应用完 `history` 后把 `lastSeq` 设为 `SessionOpen.seq`，并以 `after=lastSeq` 订阅实时流；此后 `lastSeq` 随每个实时事件的 `seq` 前进。
4. `events(after)` 的行为。登记订阅者、读取 `seq`（记为 **helloSeq**）、读取补发来源，三步在同一个锁内完成；锁外先发 `hello`，再按下面的规则拼接：
   - **ring 覆盖**（`ring` 非空且 `after ≥ ring[0].seq − 1`）→ `hello{resumed:true, state}`，然后 ring 中 `after < seq ≤ helloSeq` 的事件（按序），然后 `seq > helloSeq` 的实时事件。
   - **其他一切**——`after > helloSeq`（客户端比服务器新：服务器重启后 seq 回退，或会话被替换）、gap 早于 ring、或 ring 为空——→ `hello{resumed:false, state, snapshot: open()}`，然后 `seq > helloSeq` 的实时事件。UI 用 snapshot 整页重建。
   - `snapshot.seq` 与 `helloSeq` 在同一个锁内读取，二者相等。`open()` 无法给出一致快照（会话正被并发删除/替换）→ `409 history_changed`。
   - 没有 `after === undefined` 的路径：`after` 必填（§9.4）。不带它订阅天然有竞态——`open()` 与订阅之间发出的事件会丢。
5. **拼接，而不是去重**：补发段的每个 seq 都 `≤ helloSeq`；实时段的每个 seq 都 `> helloSeq`（它们在锁释放后才分配）。两段以 `helloSeq` 为界首尾相接，不重不漏。任何基于 `seq <= helloSeq` 的过滤都是错的——那会把补发段整个滤掉。`resumed:false` 时同理：UI 先 `applySnapshot(snapshot)`，再应用随后的实时事件，不需要去重。

**SSE 帧格式**（`sse.ts`）：

```
id: 123
data: {"seq":123,"at":1767...,"type":"text","delta":"…"}

```

- 省略 `event:` 字段（一律用 `onmessage`/默认事件）。
- 每 15s 无事件时发送 `: ping\n\n`。
- 响应头：`content-type: text/event-stream; charset=utf-8`、`cache-control: no-store`、`connection: close`、`x-accel-buffering: no`。
- 客户端断开（`request.signal` abort）时在 `finally` 里注销订阅者。
- `after` 必填（query `?after=<seq>`）；缺失或不是整数 → 400 `bad_request`。不支持 `Last-Event-ID`：客户端用 fetch 自己发请求，用不上它。

**顺序不变式**：`hello` 先于同一连接的任何其他事件。登记订阅者、读取 `helloSeq`、读取补发来源（ring 快照或 `open()` 快照）必须在同一个控制器锁内完成，而 `emit` 也在同一把锁内：晚于登记的 emit 都进了订阅者 queue 且 `seq > helloSeq`；早于读 seq 的 emit 都已在补发来源里且 `seq ≤ helloSeq`。

### 9.4 HTTP API

基础 URL `http://127.0.0.1:<port>`。所有请求/响应 JSON 均为 UTF-8。

**错误形状**：`{ "error": { "code": string, "message": string } }`；code ∈ `bad_request | unauthorized | forbidden | not_found | conflict | history_changed | session_busy | rate_limited | internal`。message 是给人看的一句话。

| # | 方法 | 路径 | 请求体 | 响应 | 说明 |
|---|---|---|---|---|---|
| 1 | GET | `/api/ping` | — | `{ok:true, version}` | **唯一免鉴权**的接口，不含任何敏感信息 |
| 2 | GET | `/api/sessions?limit=50&archived=0` | — | `{sessions: SessionSummary[], bots?: string[]}` | 按 `updatedAt` 降序；`busy` 实时；已有 Bot 目录列表不受会话条数限制，空时可省略 |
| 3 | POST | `/api/sessions` | `{bot?: string, cwd?: string, projectId?: string, model?: ModelRef, title?: string}` | `201 {session: SessionSummary}` | 按 §6.2 选择 Bot 或项目，写 session.json、建首个快照 |
| 4 | GET | `/api/sessions/:id?history=recent` | — | `SessionOpen` | §9.5 |
| 5 | GET | `/api/sessions/:id/events?after=<seq>` | — | `text/event-stream` | §9.3；`after` 必填，缺失 → 400 |
| 6 | POST | `/api/sessions/:id/messages` | `{text: string, images?: ImageInput[], mode?: 'steer'\|'queue'}` | `202 {ok:true, queued: boolean, queueId?: string}` | 空闲时直接开 turn；`text` 与 `images` 至少一个非空。`ImageInput = {mediaType, dataBase64}`（新上传）或 `{path, mediaType}`（引用本会话 `attachments/` 下已有文件：`giveBack` 回填后再发的场景） |
| 7 | POST | `/api/sessions/:id/interrupt` | `{}` | `202 {ok:true}` | 幂等 |
| 8 | POST | `/api/sessions/:id/approvals/:callId` | `{decision: 'allow'\|'deny', remember?: boolean}` | `200 {ok:true}` | 未知 callId → 404；`remember:true` 表示本会话此后自动放行同名工具 |
| 9 | POST | `/api/sessions/:id/queue/:queueId/remove` | `{}` | `200 {state}` | 撤回排队消息（等同 UI 的 unqueue） |
| 10 | DELETE | `/api/sessions/:id` | — | `200 {ok:true}` | 移到 `$AGENTSHELL_HOME/trash/`，广播 `deleted` |
| 11 | GET | `/api/sessions/:id/changes` | — | `{files: FileChange[], commit: string \| null}` | 当前工作区 vs 最近 checkpoint |
| 12 | GET | `/api/sessions/:id/diff?path=` | — | `text/plain` unified diff | 不支持 → 404 |
| 13 | POST | `/api/sessions/:id/undo` | `{}` | `{restored: string[], removed: string[]}` | 恢复到最近 checkpoint（§10.3） |
| 14 | POST | `/api/sessions/:id/tickets` | `{scope: string}` | `{ticket: string, expiresAt: number}` | 仅用于浏览器原生加载的 URL（§12.2） |
| 15 | GET | `/api/sessions/:id/file?path=&ticket=` | — | 原始字节（按扩展名给 content-type） | 只读、路径沙箱内、≤ 2MB 文本 / 4MB 图片；禁止执行 HTML/SVG |
| 16 | GET | `/api/settings` | — | `Settings` 或 `BotPersona` | §9.6，带 `?bot=名称` 时仅读取该 Bot 人格 |
| 17 | PUT | `/api/settings` | `Partial<Settings>` 或 `BotPersona` | `Settings` 或 `BotPersona` | 带 `?bot=名称` 时仅保存该 Bot 人格；改 `defaultModel` 只影响新会话 |
| 18 | POST | `/api/sessions/:id/model` | `{model: ModelRef}` | `{state: SessionState}` | 空闲时切模型；busy 时 409 |
| 19 | POST | `/api/settings/credentials` | `{provider: string, apiKey: string \| null, baseURL?: string}` | `Settings` | 仅写不回显：原子写入 `auth.json`（0600）并立即刷新内存凭据与脱敏器；`null` 清除已保存的 key。第三方设置表单写入密钥时带上预期地址，若配置地址已变则返回 409，不写入。 |

`SessionSummary`：`{id, title, cwd, bot?: string, projectId?: string, archived?: boolean, createdAt, updatedAt, busy, model, turn, contextUsed, contextWindow, costUsd, lastMessage?: string}`。
`SessionOpen`：`{session: SessionSummary, state: SessionState, seq: number, history: WireEvent[]}`（`history` 为回放事件，按时间升序；`WireEvent` 的类型见 §9.3）。

**通用规则**

- 上传只接受非空的 PNG、JPEG、WebP、GIF 的 base64，单张最多 4MB。复用图片时只允许本会话附件目录下相符类型的普通文件。
- 会话状态目录和服务凭据不对其它会话开放，即使 home 位于工作目录或临时目录中。票据仅授权签发时指定的会话和文件路径。
- 请求体上限 10MB；`Content-Type: application/json` 才解析 JSON。
- 非 GET 请求若带 `Origin` 头，必须是本站来源（§12.1）；不带 `Origin` 的本地脚本/curl 凭 token 放行。
- `:id` 不存在 → 404 `not_found`；路径穿越尝试 → 400 `bad_request`。
- 长时间没有进展的请求返回 503 + `Retry-After` 的只有 `/api/ping` 的健康语义——其余接口都同步本地完成，不应挂起。

### 9.5 `SessionOpen` 与打开流程

`GET /api/sessions/:id?history=recent` 的步骤（按序）：

1. 鉴权 + Host 校验。
2. 从磁盘读 `session.json`，从 `journal.jsonl` 回放 `history`（虚拟 seq 从 1 开始递增；返回最近 1000 条事件）。
3. 从 `meta.json` 取 `turn`、`usage`、`contextUsed`、`lastError`。
4. 取（或创建）`SessionController`：若本地已有，直接返回其 `state()` 与 `seq`；若没有且没有别的进程持锁，加载 transcript + journal，建控制器。
5. 返回 `{session, state, seq, history}`。正在输出的文本和推理按订阅位置补在 history 末尾，避免刷新时丢失尚未写入 journal 的前缀。外部进程持锁时只读打开，不订阅也不写入。
6. 重启后首次取得写锁时处理 §7.6 的未结束 turn。旧版 M1 无 `usage` 时按历史汇总，无 checkpoint 时在下次发送前建立基线。

### 9.6 Settings（`config.json` 的可编辑视图）

**Bot 人格**：接口 16、17 可用查询参数 `bot` 选择人格视图，名称按 §6.2 校验。不带参数时沿用全局设置，
其中不包含人格。人格视图只接受和返回 `BotPersona = {role: string, style: string, instructions: string}`。
角色定位和表达风格分别为最多 120 和 240 个字符的单行文本，行为偏好支持多行，最多 4000 个字符。
各字段去除首尾空白，拒绝空字符、已知凭据和额外字段。未配置时三项均为空串，全部留空保存即清除。
以 `{bot: string, persona: BotPersona}[]` 保存到工作目录外的 `bot-personas.json`，服务内串行原子写入。
读取不创建目录，首次保存非空人格按 §6.2 创建工作空间，无需创建对话。损坏或不安全的文件拒绝读取和覆盖。
删除会话、撤销工作区变更不影响人格。人格不代替全局和工作目录的指令文件。

```ts
interface Settings {
  defaultModel: ModelRef
  models: ModelInfo[]               // 从已配置 provider 枚举（无 key 的 provider 为空）
  approvalMode: 'ask' | 'auto'
  contextWindow: number             // 缺省 200000，按模型覆盖
  compactionThreshold: number       // 0.7
  compactionModel?: ModelRef
  providers: Record<string, ProviderConfig>   // 只回显 apiKeyEnv/baseURL 等，不回显 key 本身
  credentials?: Record<string, 'env' | 'file'> // 只读：仅指示凭据来源，绝不回显 key
}
```

- `PUT` 只覆盖提供的字段。保留磁盘中的按模型窗口配置及其他配置。阈值为 (0, 1]，窗口为正整数，`compactionModel: null` 清除摘要模型。
- `contextWindow` 编辑全局默认值，模型窗口依次取 `contextWindow["provider/id"]`、对应 `models` 条目、全局默认值。
  `providers` 按供应商名合并，`models` 在 GET 中包含派生项，只有明确提供该字段才替换磁盘列表。
- 默认模型和审批模式只影响新会话。已打开会话沿用自己的模型和审批模式。窗口、阈值和供应商配置在下次运行时使用。
  模型切换需空闲，持久化后推送 `state`。摘要模型仅在与当前模型同 provider 时使用，否则沿用当前模型。
- `models` 从本地已配置的模型、服务商的可选 `modelId`、默认和摘要模型及注入 provider 的 `listModels()` 产生，不为枚举模型发网络请求。
  缺少凭据的真实 provider 不列出模型，仍可手填 ID。配置文件可选 `models: ModelInfo[]`。
- `providers` 只含 `apiKeyEnv`、不带登录信息/查询/片段的 HTTP(S) `baseURL`、`compatible`（§7.1）和可选 `modelId`。
  自定义服务的新增或修改需要地址和协议。磁盘上缺字段的旧配置仍可读取和修复。
  任何服务（包括内置服务）的源（协议、主机或端口）发生变化前须移除已保存的密钥，避免原凭据被发往新地址；
  未配置 `baseURL` 时以内置默认地址和环境变量指定的地址为准。`PUT /api/settings` 检测到已保存密钥对应的源变化时返回 409，不写入配置。
  界面先保存非敏感配置，再独立提交密钥。若第二步失败，保留配置并提示重试。
  `modelId` 只提供候选项，不限制手填模型，不覆盖 `models` 的上下文窗口。服务商名不能包含空白、斜杠或使用原型属性名。
  `deepseek` 与 `anthropic`、`openai` 一样是内置 provider，即使未写入 `config.json` 的 `providers`，只要配置了 `DEEPSEEK_API_KEY`（或 `auth.json`）即可使用。
  `magpie` 同为保留的内置 provider，默认协议与回环地址的隐式本机标识见 §7.1，不写入配置也可用；
  `credentials.magpie` 只报告显式的 `env` 或 `file` 来源，不回显本机隐式标识。
  `models` 还包含最近一次 Magpie 目录刷新缓存的模型（`provider: 'magpie'`，带 `contextWindow`）；
  刷新只由 §9.10 的接口触发，不在 `GET /api/settings` 或 `SettingsStore.view()` 中联网。
  `PUT /api/settings` 不接受明文密钥和只读 `credentials` 字段；`pricing`、`maxCostUsd`（§7.4）与 `runLimits`（§7.2）仅从 `config.json` 读取并经 zod 校验，不在 `GET /api/settings` 中回显；本地向导通过 `POST /api/settings/credentials` 将 key 原子写入 `auth.json`（0600），
  仅服务端和 CLI 读取，写入后立即加入内存凭据和脱敏器，无需重启服务。环境变量优先。设置和模型变更都不能把凭据传给浏览器或写入 journal。

### 9.7 扩展管理

复用既有鉴权和错误格式。新增路径不改变 §9.4 的契约。协议定义集中在 `src/shared/protocol.ts`。

- GET `/api/extensions` 返回 `{revision, servers, skills}`，含启用状态、Skill 原文与解析出的名称和描述。
- PUT `/api/extensions` 传 `{revision, servers, skills: [{source, enabled}]}`。拒绝重名、无效配置或过期版本，
  原子保存并返回新视图。原配置不可读时禁止覆盖。连接凭据不存入配置。
- POST `/api/extensions/test` 接收单个服务配置，显式连接并列出工具，返回 `{tools: string[]}`，不保存或执行工具。

### 9.8 项目和线程

`Project = {id, name, cwd, dirId, createdAt, updatedAt}`。ID 为 UUID，时间为 epoch ms；`dirId` 为目录标识
（`dev:ino` 字符串，`null` 表示旧项目无法核对原目录）。项目名和手动编辑的线程标题
去掉首尾空白后为 1–120 个字符，单行。目录必须存在且通过 §6.2 的真实路径校验，同一目录只登记一次，
不同目录允许同名。登记和复用项目时记录并核对目录标识；通过 ID 新建线程时重新校验目录，路径消失、
被链接替换、目录标识不一致或属于 Bots 时拒绝创建。

| 方法 | 路径 | 语义 |
|---|---|---|
| GET | `/api/projects` | `{projects: Project[]}`，含空项目和仅有归档线程的项目 |
| POST | `/api/projects` | `{cwd, name?}`，新建返回 201 `{project}`，缺省用目录名。目录已登记返回 200 和原项目，不覆盖名称 |
| PATCH | `/api/projects/:id` | `{name}` → `{project}`，不改目录、不移动文件 |
| DELETE | `/api/projects/:id` | 仅移除空项目记录，返回 `{ok:true}`。有线程（含归档）返回 409。绝不删除工作文件 |
| PATCH | `/api/sessions/:id` | 项目线程的 `{title?, archived?}` 至少一项 → `{state}`。忙碌或撤销中返回 409，保存后广播既有 `state` |

- 接口 2 支持 `projectId` 过滤，先筛选项目和归档状态再排序截断。`includeProjects=1` 时附带完整 `projects`，
  不受 limit 和归档条件限制。按项目修改或最新未归档线程活动时间降序。默认响应保留原形状。
- 旧客户端和 CLI 传入 `cwd` 时自动登记或复用项目。无 Bot 且缺少项目 ID 的旧会话按保存的绝对路径关联，
  列表包括旧归档会话所属项目。一次列举发现的旧项目合并登记，下一次正常持锁保存会话时再写回 ID。
  位于 Bots 根目录及其子目录（解析链接后）的旧会话路径不登记为项目，这类线程按损坏会话隔离。
  ID 与目录冲突的线程按损坏会话处理，列表跳过，打开时返回 409；缓存命中的线程与重启加载执行同样的归属核对。
  旧 `projects.json` 缺少 `dirId` 的项目在下一次持锁读取时核对目录：路径存在、为原真实目录时补记当前标识，
  否则记为 `null` 且之后不再补记；两种情况下历史都保持可读。
  项目表使用私有文件校验、写锁和原子替换，损坏时禁止覆盖。删除最后一个线程仍保留项目。
  归档线程保留历史，恢复后才可继续发送。
  项目表锁被占用时返回 409 并明确指出项目表冲突。线程创建失败只清理本次新建且尚未写入 session.json 的目录。
  发送消息（含附件）前核对项目目录仍为原真实目录且目录标识一致；失效时允许阅读历史，拒绝写入新附件和开始新一轮。
  队列中的下一条消息在派发前复核同一条件，失效时不启动新一轮、保留待发消息并广播 `error` 事件。

---

### 9.9 搜索设置

- 新增鉴权路径 `/api/settings/web-search`。GET 和 PUT 成功均返回
  `{provider: 'tavily' | 'exa' | null, credentials: {tavily?, exa?}, saved: ('tavily' | 'exa')[]}`，
  credentials 只标识 `env` 或 `file`，saved 标识本机已保存的服务。默认关闭。
- PUT 接受 `{action:'enable', provider, apiKey?}`、`{action:'disable'}` 或 `{action:'remove', provider}`。
  启用时可保存或替换密钥，留空复用已有凭据，缺少凭据拒绝启用。关闭保留密钥，移除当前服务的最后可用凭据时关闭。
  `TAVILY_API_KEY`、`EXA_API_KEY` 优先于文件。环境变量生效时仍可保存、替换或移除本地密钥，但以环境变量为准并在设置页注明。
- 私有文件 `$AGENTSHELL_HOME/web-search.json`（POSIX 0600）以 `{provider, keys: {tavily?, exa?}}` 原子保存，
  与模型配置及同名模型凭据隔离。损坏或不安全时拒绝覆盖并停用搜索，不影响普通会话。
  设置页中英文可用，密码输入不回填，提示查询发往所选服务并可能产生费用，下一轮生效。

### 9.10 Magpie 网关与路由

- 新增鉴权接口 `GET /api/settings/magpie`，不发网络请求，返回 `MagpieStatus`：
  `{baseURL, compatible, auth, reachable?, version?, checkedAt?, error?, models: MagpieModel[]}`。
  `baseURL` 是解析后的网关根地址，`compatible` 缺省 `anthropic`，`auth` 为 `env | file | local | missing`
  （`local` 表示回环地址上的隐式本机标识）。`reachable`、`version`、`checkedAt` 与 `error` 来自最近一次刷新。
  `MagpieModel = {id, displayName?, ownedBy?, contextWindow?, maxOutputTokens?, reasoning?, reasoningLevels?,
  inputModalities?, outputModalities?, label?, nativeEndpoints?, routeGroup}`；`routeGroup` 在 id 以 `auto/` 或
  `group/` 开头时为 true。`/v1/models` 的未知字段忽略，缺失或非法条目导致刷新失败。目录只保存在内存中。
- 新增鉴权接口 `POST /api/settings/magpie/refresh`（请求体 `{}`）：以约 5 秒超时探测网关 `GET <根>/api/hello`
  （可选，读取 `version`）与 `GET <根>/v1/models`（不跟随重定向），更新内存目录并返回刷新后的 `MagpieStatus`。
  网关不可达、鉴权失败或响应无效时仍返回 200，`reachable: false`、`models: []`，并给出经脱敏的 `error`，
  不抛出 5xx，也不保存配置或密钥。刷新成功后 `GET /api/settings` 的 `models` 含目录中的 Magpie 模型
  （`provider: 'magpie'`，带 `contextWindow`）。
- 新增鉴权接口 `GET /api/sessions/:id/magpie/route?after=<seq>&wait=<seconds>`：确认会话存在后代理网关
  `GET <根>/v1/magpie/route?session=<会话 id>`，转发可选的 `after`（非负整数）与 `wait`（0–60 秒，超时比 wait 多约
  5 秒，客户端断开时随之中止），返回规范化后的 `{route, seq, session}`。`route` 在尚未路由时为 `null`；
  否则只保留可选的 `asked`、`group`、`rule`、`pick`、`model`、`effort`、`done`、`status`、`served` 与
  `tries`（每项可选 `model`、`account`、`status`、`fail`、`error`）。网关返回的未知字段忽略；
  对象形式的 `rule` 归一为规则名与 `rule.pick`，`fail` 归一为字符串。未配置、缺少密钥、网关不可达或响应无效时
  返回 200 `{route:null, seq:0, session:<id>}`，不把网关原始错误或密钥返回浏览器。查询参数不合法返回 400。
- 设置页提供专用 Magpie 区块：显示网关地址、协议、凭据来源（环境变量/文件/本机隐式/缺失）与刷新状态，
  可保存地址、协议、环境变量名与密钥（复用接口 17 和 19），显式刷新网关状态，并列出模型与路由组
  （`auto/`、`group/`）。保存不触发上游请求，刷新后才更新模型候选；摘要模型与默认模型同样用 `magpie/<id>`。
- 会话界面在会话模型属于 `magpie` 时显示路由状态：运行中跟随 `after`/`wait` 长轮询当前成员与回退尝试，
  回合结束后显示实际服务的模型、状态和失败的尝试；`route: null` 或接口失败时不占位；非 Magpie 会话不请求该接口。

## 10. 快照、撤销与变更（`src/agent/snapshot.ts`）

### 10.1 私有 git 仓库

- 位于 home 内的工作目录仅允许当前 Bot 的 `bots/<bot>` 建立快照。快照、diff 和撤销覆盖共享工作目录，
  同一工作区另一个线程运行后，旧 checkpoint 不允许撤销（§12.2）；撤销仍可能影响本轮之后的外部手工编辑。
- 位置：`$AGENTSHELL_HOME/snapshots/<sha1(realpath(cwd))>.git/`（bare 目录结构，但作为 `--git-dir` 使用）。
- 初始化（幂等）：`git init --bare --quiet <dir>`；配置 `core.bare=false`；在 `<dir>/config` 写 `[core] worktree = <cwd>` 不如一律用命令行参数 `--git-dir=D --work-tree=W` 明确；设 `user.name=agentshell`、`user.email=agentshell@local`、`core.excludesFile=<dir>/ignore`（内容：`.agentshell/`、`*.tmp` 不必须）。
- 如果 `cwd` 本身是 git 仓库：把 `<cwd>/.git/objects` 的绝对路径写入 `<dir>/objects/info/alternates`，这样已提交过的对象不重复存（`git commit` 会写新对象到 `<dir>/objects`，旧对象从 alternates 读）。

### 10.2 Checkpoint

```ts
interface Checkpoint { turn: number; commit: string; at: number }
```

- **时机**：会话创建时 `turn: 0` 一个基线 checkpoint（创建时不打断正在运行的其他线程：拿不到工作区租约，或重叠工作区已有 checkpoint 所有者时跳过，此时该会话 `undoAvailable: false`，首次 turn 开始前再建立）；每个 **turn 开始前** 如果自上一个 checkpoint 后工作区有变化，做一次新 checkpoint（`turn` = 即将开始的 turn 号）。工作区无变化则复用上一个 commit。
- 命令序列（每次 checkpoint）：
  1. `git --git-dir=D --work-tree=W add -A`（尊重工作区 `.gitignore`；`D` 自己的目录在 home 下，不在 W 内）
  2. `git --git-dir=D --work-tree=W commit -q -m "turn N" --allow-empty`
  3. `git rev-parse HEAD` → `commit`
  4. 写 `snapshots.json`（`[{turn, commit, at}]`，只保留本会话的）
- 失败（没装 git、权限等）：快照禁用，会话继续可用——`state` 里 `undoAvailable:false`，`/changes` 返回空，UI 隐藏撤销按钮。重启后仅可撤销有对应 checkpoint 的最近一轮，不能回退到更早一轮的基线。日志里写明原因，不要静默。

### 10.3 Undo 与 Changes 语义

- **Changes**：`git --git-dir=D --work-tree=W add -A && git diff --cached --numstat <base>` 得到 `FileChange[]`（`base` = 当前 turn 开始时的 checkpoint；`add -A` 会更新索引但 v1 接受它对私有索引的副作用——**绝不碰用户自己的 `.git`**）。无 git 时返回空。
- **Undo**：把工作区恢复到 `base` checkpoint：
  - `restored`：`git checkout <base> -- .` 覆盖/恢复被修改和删除的文件；
  - `removed`：文件存在但不在 `<base>` 且未被 `.gitignore` 忽略的（`git ls-files --others --exclude-standard` 与 `<base>` 的 `git ls-tree -r --name-only` 做差）→ 删除；空目录顺手删。
  - 私有索引已暂存新增文件时，使用等价的 `git restore --source=<base> --staged --worktree -- .` 同步索引和工作树。忙碌时拒绝撤销。Undo 后写一条 `changes` 记录（`files: []`，`commit: <base>`），并让 UI 刷新。
- **分支/rewind 不在 v1**（列出为 M6 可选）。

---

## 11. Web 界面（`src/routes/`、`src/components/`、`src/lib/`）

### 11.1 路由

| 路由 | 内容 |
|---|---|
| `/` | 欢迎页：默认选中 Bots 工作空间。选择器可切到显式项目或切回 Bots。发送时按选择创建会话并跳转 `/s/<id>` |
| `/s/$sessionId` | 主界面：左侧会话侧栏，中间对话，右侧可折叠面板（Changes / Files，M4 起） |
| `/settings` | 常规设置：界面偏好（主题、桌面语言，即时生效）、模型（provider / model / key env 提示）、审批模式、上下文阈值 |
| `/settings/persona` | Bot 人格设定：选择 Bot，直接编辑角色定位、表达风格和行为偏好，独立保存 |

TanStack Router 的文件路由，纯客户端（`createBrowserHistory`）：`src/routes/__root.tsx`、`index.tsx`、`s.$sessionId.tsx`、`settings.tsx`、`settings.persona.tsx`；路由树由 `@tanstack/router-plugin` 生成到 `src/routeTree.gen.ts`。API 不在这里——见 `src/server/routes/`。

桌面模式通过 `bun run desktop` 启动，Electron 仅作开发依赖。主进程源码是 `desktop/main.ts`，开发态由 Electron 45 内置的
Node 24 擦除类型后直接运行（只用可擦除语法，`import type` 区分类型导入）；打包时仍由 `Bun.build` 输出
`resources/app/main.js`。主进程强制单实例锁（二次启动恢复并聚焦现有窗口），
启动 `bun src/server/main.ts --background`，校验 READY 后加载页面。
窗口行为对齐 Freehand：关闭窗口（`×` / `Cmd/Ctrl+W`）仅隐藏到 Dock/系统托盘以保持后台任务运行，
点击 Dock 图标（`activate`）或托盘菜单可恢复窗口。普通退出（`Cmd/Ctrl+Q` / 菜单 `Quit AgentShell`）不终止后台服务；
菜单与托盘另提供 `Restart Local Server`（重启本地服务并保留当前会话路径与内存草稿）和
`Quit AgentShell Completely`（停止后台服务后退出）。
macOS 上启用一体化标题栏（`titleBarStyle: 'hiddenInset'`），顶栏与侧栏品牌区可拖拽并避开交通灯区域。
原生应用菜单提供新建 Bot 对话（`Cmd/Ctrl+N`）、打开目录（`Cmd/Ctrl+O`）、搜索会话（`Cmd/Ctrl+K`）、
切换侧栏（`Cmd/Ctrl+B`）、切换右侧面板（`Cmd/Ctrl+Shift+E`）和设置（`Cmd/Ctrl+,`），经 `onCommand` IPC 同步到界面。
更新状态经 `onUpdate` / `installUpdate` IPC 同步到界面：主进程只广播已下载校验的版本号，无可用更新时为 `null`。
Windows 下 `bun run package:win` 生成 `release/AgentShell-win32-x64/` 与同名 zip：Electron 运行时（`AgentShell.exe`）、
打包后的桌面主进程（`resources/app/`）、打包后的 Bun 服务端（`resources/server/main.js`）、SPA（`resources/web/`）
与 Bun 运行时（`resources/runtime/bun.exe`）。桌面壳启动内嵌服务时使用该 `bun.exe` 与 `AGENTSHELL_STATIC_DIR=resources/web`，
不读取系统中的 Bun、Node 或项目 `dist/`。`Restart Local Server` / `Quit AgentShell Completely` 在 Windows 上用
`taskkill /PID <pid> /T /F` 停止服务进程树。打包脚本仅用 devDependencies 中的 `rcedit` 与 `png-to-ico`
写入 exe 图标和版本资源；打包产物未签名，首次运行可能触发 SmartScreen 提示。`bun run smoke:desktop:win`
用临时 home 与 Electron 用户目录启动打包产物，验证内嵌运行时、界面、一次离线回合、托盘隐藏、服务复用和彻底退出。
macOS 下 `bun run package:mac` 按当前 Bun 架构（arm64 或 x64）构建。
用 `lipo <文件> -verify_arch <架构>` 确认 Electron 与 Bun 均包含目标架构，兼容 Intel 构建机的 Xcode 26。
产物为 `release/AgentShell-<version>-mac-<arch>/AgentShell.app` 及同名目录旁的 ZIP、DMG。
主应用 ID 为 `com.agentshell.desktop`，版本取自 package.json，保留 Electron 的最低系统版本。
主程序、图标和 Helper 使用 AgentShell 品牌；`Contents/Resources/{app,server,web,runtime}` 复用 Windows 布局，
运行时为可执行的 `runtime/bun`，无需系统安装 Bun、Node 或源码。DMG 提供拖入 Applications 的快捷方式。
两个平台的独立客户端在打包时记录 SPA 文件清单。内嵌服务启动时将清单中的文件读入内存，
普通退出后移动应用，重开时仍可复用原进程、继续原会话并加载尚未访问的页面。开发态和普通 Web 服务仍从磁盘读取。
macOS 独立客户端通过 Rosetta 运行时，启动内嵌 Bun 的超时放宽至 90 秒，留出首次转译时间。原生启动仍为 40 秒。
先签名嵌套代码再签名应用，校验通过后打包。默认使用 ad-hoc 签名，禁止自动提交公证。
公开分发须显式指定 `--notarize`、Developer ID Application 身份和钥匙串配置名，启用 hardened runtime，
经 Apple 公证和装订后重新生成 ZIP，再制作、签名、公证和装订 DMG。失败时退出，不能回退为本地构建。
详细命令见 `docs/packaging.md`。

**桌面客户端升级**（独立于本地服务的 60 秒健康检查）：

- 仅打包的 macOS arm64/x64 和 Windows x64 客户端在启动后及每 6 小时检查一次
  `Neonity2020/agentshell` 的 GitHub 最新正式 Release。应用菜单（Windows 文件菜单）和托盘可手动检查。
  开发态、测试或 `AGENTSHELL_DISABLE_UPDATES=1` 时关闭。仅使用匿名 HTTPS，不上报会话、项目或凭据。
- `desktop/update.ts` 仅接受高于当前包版本的稳定标签 `vX.Y.Z` 或 `X.Y.Z`，按平台和架构选择
  现有命名的 ZIP。要求 GitHub 提供 SHA-256，限制下载地址、大小和超时，后台下载到用户缓存并校验。
  同一时间只执行一次，离线失败不阻塞启动，半包不可安装。暂缓后可从菜单再次操作。
- 校验成功后用当前语言提示版本和未保存内容风险，默认「稍后」。用户选择「重启并升级」后才解包、
  验证应用和复查服务空闲状态。有任务运行、无法确认空闲或安装位置不可写时保留现版。
  普通退出不安装，升级不持久化内存草稿。更新逻辑只在主进程及安装助手中运行，不增加渲染进程权限。
- 下载校验通过后，主进程向渲染进程广播 `{version}`（`update` 事件；`get-update` 返回当前值，无可用更新为 `null`）。
  侧栏页脚右下角据此显示「更新到 X.Y.Z」/「Update to X.Y.Z」按钮，点击经 `install-update` 复用同一确认与
  空闲/可写检查；暂缓后按钮保留，普通 Web 服务（无桌面桥接）或更新被禁用时不显示。
  渲染进程不接触归档路径、大小或哈希。
- `desktop/install.ts` 随服务端打包，使用独立的内嵌 Bun 副本等待旧进程退出后在同一文件系统重命名替换、
  启动新版，替换或启动失败时尝试恢复旧版。保持用户数据目录，旧安装备份与用户工作区分离。

Electron `userData/desktop-state.json`（0600，原子写）仅保存窗口位置尺寸、最近打开的项目目录（`lastFolder`）和语言偏好（`locale`），
启动时校验窗口边界仍在可见屏幕内、目录仍存在。
侧栏始终提供两种新建入口，尚无历史会话时也可用。选择工作空间只准备草稿，首次发送才创建会话。

- 「新建 Bot 对话」沿用当前 Bot，未选择时用 `Default`。选择器支持按名称使用新 Bot 或切换已有 Bot。
  确认后立即记住选择，即使尚未发送、经过设置页或临时使用项目，仍可从选择器切回。选择只保存在当前页面内存中。
- 「新建项目」打开项目选择框，可输入已有目录路径、选最近项目，桌面端还可浏览文件夹，macOS 可在系统对话框中新建目录。
  取消时保留原页面、工作空间和草稿。确认目录时登记项目，成功后回到欢迎页，首次发送才创建线程。
  取消、更换选择或离开页面后，迟到的登记响应只能刷新项目列表，不能再切换页面或工作空间。
  路径、名称校验等内容提示按当前语言渲染，切换语言后立即更新；服务端诊断保留原文。
  点击侧栏项目的加号或使用打开目录命令，也能在指定目录开始新对话。
  项目选择框和欢迎页均读取项目表，桌面端异步读取的 `lastFolder` 仅补充候选项。
  两处路径输入框在 Windows 桌面端显示 Windows 路径示例，其他环境显示 POSIX 路径示例。

从侧栏或桌面菜单开始新对话后，焦点回到消息框。欢迎页的工作空间选择器仍可双向切换。
欢迎页选中 Bot 后及已有 Bot 对话的输入框旁显示「人格设定」。对话框标明当前 Bot 和生效范围，
加载失败可重试，成功后焦点落在角色定位，支持编辑、填入示例、清空后保存和取消。切换语言及保存失败保留编辑内容。
对话框内的操作（包括拖入文件）不改变聊天草稿和附件。输入框旁的长 Bot 名称优先截短，保留审批模式提示。

「设置」顶部提供「常规」与「Bot 人格设定」导航。人格页默认选中当前 Bot，候选项与欢迎页一致，
包括 Default、已有 Bot 目录和当前尚未发送消息的 Bot。仅切换编辑对象不改变聊天工作空间，不创建目录或会话。
页面与弹窗共用 §9.6 的读写、示例、清空、失败重试逻辑。放弃修改恢复已保存值，切换 Bot 或离开前提示未保存的修改。
保存只更新所选 Bot，保留常规设置表单中的未提交内容。人格文本不进入 URL 或浏览器持久存储。

已选项目提交 `projectId`，Bot 只提交 `bot`。无效目录在选择或发送时保留草稿并报错，禁止回退到 Bot。
当前选中的空项目被移除后，保留草稿，提示重新选择工作空间。归档当前线程时保留历史和草稿，可直接恢复。
桌面端保存和恢复最近项目时，按实际路径排除 Bots 根目录、子目录及指向它们的链接。无效选择保留原有最近项目。
侧栏分为「Bot 合集」和「项目」（§11.6）。会话输入框显示 Bot 名或项目名，悬停可查看真实路径。
每 60 秒检查一次 ping 和原服务进程，连续两次失败或版本变化后，在空闲时重新启动或连接，不重发写请求。保留当前会话路径。
按会话在桌面进程内存中暂存草稿文本，刷新和换端口重连后可恢复，发送成功后清除，退出应用后丢弃。
等待发送结果时切走会话，成功后仍清除已发送的草稿，失败时保留。
在发送结果返回前切回原会话时，等请求结束后再恢复草稿，迟到的结果不能清除新输入的内容。
图片不跨刷新保留。不把正文、草稿、附件或凭据写入磁盘或日志。
窗口使用隔离上下文、沙箱和禁用 Node 的渲染进程。仅向本地应用主页面开放选目录、最近目录读写、
菜单命令订阅、语言订阅与选择、通知、请求注意、平台信息和草稿读写。
欢迎页可使用系统目录选择器，窗口失焦时审批请求和任务完成可触发桌面提示。

**桌面语言**：设置页「界面」区块和「视图 → 语言」提供 English（`en`）和简体中文（`zh-CN`）。
未选择或偏好无效时按应用区域设置初始化，中文环境使用简体中文，其余使用英文。主进程校验并保存选择，
通过受限 preload 接口 `onLocale`（订阅时返回当前语言）和 `setLocale` 同步，刷新、换端口和重启后保留。
切换立即更新页面、`html.lang`、应用菜单、托盘菜单及后续通知，保留路由、会话流、草稿和未提交的表单。
应用内的提示、计数、快捷键说明和无障碍标签按当前语言渲染。用户内容、模型回复、工具名和输出、
路径、服务端原始诊断保持原文。系统控件由操作系统本地化。浏览器版沿用英文。

设置页「常规」下方使用 `src/components/layout/Extensions.tsx` 提供中英双语的 MCP 和 Skill 管理。
MCP 服务支持新建、编辑、启停和确认删除，可在保存前测试连接并查看返回的工具名；
stdio 的参数与环境变量名按行填写，HTTP 地址和 Bearer 环境变量名在保存与测试前校验。
Skill 支持导入本地 SKILL.md、编辑原文、启停和确认删除。每次操作都以当前 `revision` 调用 `PUT /api/extensions` 原子保存，
冲突或校验失败保留当前内容并显示错误；保存后立即回读新视图，更改从下一轮生效。

### 11.2 客户端流与重连（`src/lib/stream.ts`）

浏览器原生 `EventSource` 不能设 `Authorization` 头，因此**统一用 `fetch` + `ReadableStream` 手动解析 SSE**：

```ts
interface StreamOptions {
  sessionId: string
  after: number                       // 必填：客户端已应用到的位置（§9.3）
  onEvent(ev: WireEvent): void
  onStatus(s: 'connecting' | 'live' | 'reconnecting' | 'closed'): void
  signal: AbortSignal
}
```

规则：

1. `GET /api/sessions/:id/events?after=<lastSeq>`，请求头 `Accept: text/event-stream` + `Authorization: Bearer <token>`。
2. 解析器：按 `\n` 缓冲；空行结束一帧；`id:` 行记 id；`data:` 行拼 payload；`:` 开头是注释（心跳）忽略；`data` 跨多行时用 `\n` 连接。必须对半帧/多字节 UTF-8 边界正确（用 `TextDecoder({stream:true})`）。
3. 断线（fetch reject、流 EOF 且非主动 abort、HTTP 5xx）：`onStatus('reconnecting')`，指数退避 `500ms → 1s → 2s → … 上限 10s`，带上次 `lastSeq` 重连。
4. 收到 `hello`（`hello.seq` 就是服务器此刻的位置；补发完成前不能用它覆盖客户端的 `lastSeq`）：
   - `resumed:true` → 按序应用补发和实时事件，每条应用成功才推进 `lastSeq`，补发中断时从实际进度续传；
   - `resumed:false` → `dispatch({type:'reset', snapshot: hello.snapshot})`，由 `applySnapshot(snapshot)` 重建整个 `UiState`（这是 action 不是 wire 事件），`lastSeq = snapshot.seq`，然后应用后续事件。
   - 服务器不发不带 `snapshot` 的 `resumed:false`，客户端不需要再自己去 `GET` 一次。
5. HTTP 409 `history_changed` → 重新 GET open，按新快照重建，再以新 seq 订阅。其他不可重试的 4xx 显示错误并停止重连。
6. 页面 `visibilitychange` 回到前台且 `lastSeq < state.seq`（别的标签页在操作）→ 直接按上述重连拿快照。
7. 打开顺序（与 Freehand 一致）：先 `GET /api/sessions/:id?history=recent` → `applyEvent` 回放 `history`（`replaying=true`）→ 建 `EventSource` 等价的 fetch 流（`after = snapshot.seq`）→ 关键：**等 `hello` 到了再允许发送**（`sessionReady` promise），避免"服务器还不知道这个页面在看"的窗口期。

### 11.3 UI 状态与 reducer（`src/lib/reducer.ts`）

```ts
export interface UiState {
  sessionId: string | null
  state: SessionState | null
  items: TimelineItem[]
  lastSeq: number
  connection: 'connecting' | 'live' | 'reconnecting' | 'closed'
  replaying: boolean
  phaseAt: number                           // 阶段起始事件时间，供 ActivityLine 计算耗时
  pendingText: string                       // 尚未显示的助手文本（pacer 消费）
  approval: ApprovalRequest | null
  unseen: boolean                           // 用户滚离底部时来了新内容
}

export type TimelineItem =
  | { kind: 'user'; id: string; text: string; images?: number; attachments?: string[]; queued?: boolean; at: number }
  | { kind: 'assistant'; id: string; text: string; reasoning?: string; reasoningMs?: number; at: number; streaming?: boolean }
  | { kind: 'tools'; id: string; at: number; live: boolean; items: ToolItem[] }
  | { kind: 'divider'; id: string; beforeTokens: number; afterTokens: number; at: number }
  | { kind: 'turn_end'; id: string; status: TurnEndStatus; durationMs: number; commands: number; failures: number; at: number }
  | { kind: 'error'; id: string; message: string; at: number }

export interface ToolItem {
  callId: string; name: string; title: string; input: unknown
  startedAt: number; editsContext?: boolean
  status: 'running' | 'ok' | 'error' | 'interrupted' | 'awaiting_approval' | 'denied'
  output: string; exitCode?: number; durationMs?: number
}

export function applyEvent(state: UiState, ev: WireEvent): UiState    // 纯函数，返回新对象
export function applySnapshot(snapshot: SessionOpen): UiState
```

**折叠规则（核心的不变量）**

- 连续的 `tool_start`…`tool_end` 归入同一个 `tools` item（`live:true` 时展开）；遇到 `user` / `text`（新助手文本）/ `turn_end` 就封口（`live:false`，默认折叠）。
- 工具只与尚未结束的同 `callId` 调用配对。不同 step 复用 ID 时保留各自的输出。
- `tool_end.status` 直接映射到 `ToolItem.status`：`invalid_input` 与 `step_limit` 显示为 `error`（output 里已有原因文字），`denied`、`interrupted` 各自显示；`isError → 'error'` 只是兜底。
- `assistant` item 在第一个 `text` delta 时创建，`turn_end` 时 `streaming:false`；`reasoning` delta 存在该 item 的 `reasoning` 里（默认折叠一行）。
- `approval_request` 同时设 `state.approval` 和在 `tools` 里把对应 item 标 `awaiting_approval`；`approval_result {decision:'allow'}` → `running`；`deny` → `denied`。收到工具输出前，界面按当前语言提示用户已拒绝。
- 排队消息：`user{queued:true}` 以 `queued:true` 的 `user` item 进 timeline（在输入框上方的队列条里显示）；带同一 `queueId` 的 `user{queued:false}` 到达时把它改成已送达（**不是新增一条**）。`unqueued` 移除对应 item；`returned` 与 `turn_end.giveBack`（`QueuedEntry[]`，仅 `interrupted`）移除对应 item，并由调用方把消息按顺序放回输入框（reducer 之外的一个 `onGiveBack` 副作用，图片以 `attachments/` 引用回填，再发时走 §9.4 #6 的 `{path, mediaType}`）。
- `hello.state` / `queue_changed.state` / `unqueued.state` / `state` 事件：直接替换 `state`。
- `title` → 更新 `state.title`。
- 中断时只依据 `turn_end.giveBack` 回填一次。`returned` 负责移除队列回显。如果消息请求仍在等待 HTTP 响应，
  先处理该请求的草稿清空或保留，再追加退回的条目，避免 SSE 先到造成重复。

**必须写的 reducer 单测**（`tests/lib/reducer.test.ts`）：回放与实时同构（same event sequence via history replay vs live yields deep-equal items）、折叠封口、审批状态机、queued/returned、重连快照重置。

### 11.4 打字节奏（`src/lib/pacer.ts`）

常量：`MIN_CPS = 45`（字符/秒）、`CATCHUP_S = 1.5`、`MAX_FRAME_MS = 16`、`SLOWDOWN_FACTOR = 3`（绘制后冷却）。

规则：

1. `text` delta 只进 `pendingText`，不直接渲染；一个 `requestAnimationFrame` 循环按预算吐出可见文本 `shownText`。
2. 速率：`rate = max(MIN_CPS, backlog / CATCHUP_S)`，预算累加 `rate * dt/1000`，每帧向下取整消费（不把半个代理对切开）。
3. 一帧里重绘后，下一帧最早在 `max(now + 3×drawDuration, now + 16ms)` 执行（慢机器上让出帧给滚动和输入）。
4. **跳过 pacing 立即全量显示的条件**：`replaying`、`prefers-reduced-motion: reduce`、用户正在该 item 内选中文本、该 item 在折叠的 `<details>` 里（不可见）。
5. `tool_start` / `turn_end` / `block_end` 到来时：先把 `pendingText` 刷完（`flush()`），再处理事件。
6. pacer 是纯逻辑 + 一个 rAF 驱动；逻辑部分（速率/预算/跳过）必须可单测（不依赖 DOM）。

### 11.5 滚动跟随

- 判定：`nearBottom = scrollHeight - scrollTop - clientHeight < 48px`（用容器，不用 window）。
- `stuck` 状态：程序自己滚动时不更新 `stuck`；用户 `wheel/touchmove/keydown` 向上滚 → `stuck=false` 并显示「↓ New content」按钮；滚回底部或点按钮 → `stuck=true` 并 `toBottom()`。
- 流式输出期间 `stuck` 时每帧跟随到底（在同一个 rAF 里做，避免第二次 layout thrash）。
- 上翻后刷新，按会话在本标签页的 `sessionStorage` 中暂存滚动容器的像素偏移量，历史渲染后恢复并清除。
  已贴底时继续跟随最新内容。不在浏览器里持久化消息或附件。

### 11.6 组件清单与行为

| 组件 | 行为 |
|---|---|
| `AppShell` | 左：`Sidebar`（新建、搜索、Bot 合集和项目）；中：`<Transcript>` + `<Composer>`；顶部 `Header`（标题、`ContextMeter`、变更面板开关、连接状态） |
| `SidebarResizer` | 侧栏右边界手柄（`role="separator"`，带 `aria-valuenow/min/max`）：按住拖动调宽，双击重置；聚焦后 `←`/`→` 每次 16px（`Shift` 48px）、`Home` 重置；宽度保存在 `localStorage`（`agentshell.sidebar-width`），无记录时用响应式默认宽度 |
| `Transcript` | 渲染 `items`；`role="log"` `aria-live="polite"`；自动滚动逻辑（§11.5） |
| `UserMessage` | 气泡，右对齐；显示 `queued` 标记；图片缩略图 |
| `AssistantMessage` | Markdown（GFM）；代码块带复制 + 换行切换；流式中显示光标 |
| `ReasoningBlock` | 一行折叠（「Thinking · 1.2s」），展开显示推理文本 |
| `ToolGroup` | `<details>`：摘要 `Ran N commands · M failed`（live 时 `Running…` + 最后一条的 `title`）；展开后是 `ToolCard` 列表；turn 结束后默认收起，用户手动展开的状态要记住（组件本地 state） |
| `ToolCard` | 标题 = `title`（`bash` 的 `description`；其他工具 = `read path` 等一行摘要）；运行中显示耗时计时；失败显示 exit code；输出等宽字体、可折叠（超过 20 行默认收起）、`tool_output` 实时追加 |
| `ApprovalBar` | `state.approval` 非空时出现在输入框上方：工具名 + `title` + 参数摘要（命令全文/路径/oldText→newText 摘要）+ Allow / Deny + "Always allow this tool in this session" 勾选 |
| `Composer` | 自适应高度 textarea（最多 12 行）；`Enter` 发送（忙时 = steer）；`Mod+Enter` 排队（忙时 = follow-up，空闲 = 发送）；`Shift+Enter` 换行；忙时发送按钮变 Stop（`interrupt`）；显示 `queued` / `followups` 为输入框上方的小条（× 撤回 → `queue/:id/remove`）；`giveBack` 的消息（文本与图片引用）追加回输入框；I/O 图片粘贴/拖拽（M5） |
| `SessionModel` | 会话页在 `Composer` 底栏的发送或停止按钮左侧显示当前模型。点击后从按钮上方向上展开非模态列表，勾选当前模型，点选即切换本会话模型。支持搜索、手填 `provider/model`、方向键选择和回车确认。点击外部或按 Esc 收起。未连接、发送中、运行中、正在停止或已归档时禁用。 |
| `ActivityLine` | 输入框上方一行：`state.phase`（Thinking / Running a command / Waiting for approval / Retrying in 3s / Stopping…）+ 当前工具 `title` + 已耗时；`state.retry` 时显示倒计时 |
| `ContextMeter` | `usedTokens / windowTokens` 进度条 + 百分比；`compaction` 事件触发时短暂高亮提示（`120K → 18K`） |
| `ConnectionBanner` | `reconnecting` 时顶部一条「Connection interrupted — reconnecting…」；恢复后消失 |
| `ChangesPanel`（M4 起） | 文件列表（A/M/D + +/- 行数）、逐文件 diff（split / wrap 可选）、Undo 按钮 |
| `SettingsPage` | 界面偏好（主题与桌面语言，即时生效）；§9.6 字段表单；保存 `PUT /api/settings`；内置 DeepSeek API Key 配置状态与引导向导（`POST /api/settings/credentials`） |
| `MagpieSettings` | 设置页的 Magpie 区域：显示网关根地址、协议、凭据来源与刷新状态，可保存 `providers.magpie` 与通过接口 19 保存/移除密钥，刷新 `POST /api/settings/magpie/refresh` 后列出模型与路由组（`auto/`、`group/`），密码不回填且刷新时不保存任何配置 |
| `MagpieRoute` | 会话模型来自 `magpie` 时通过接口查询并显示最近一次 Magpie 路由：正在尝试的成员、最终服务的模型与回退尝试；`route: null` 或接口失败时不显示，不阻塞对话（可轮询 `after`/`wait`） |
| `PersonaSettings` | 在设置内按 Bot 选择并编辑人格，复用 `PersonaForm` 和 `GET/PUT /api/settings?bot=名称` |
| `DeepSeekSetup` | 欢迎页 `/` 在默认模型为 `deepseek` 且未配置凭据时显示非阻塞引导卡片；3 步原生对话框向导（获取 Key → 隐藏输入并原子写入 `auth.json`（0600）→ 就绪） |
| `ProviderSetup` | 设置页可添加、编辑第三方 API，指定唯一服务商名、协议、地址、模型 ID、隐藏输入的密钥或环境变量名，可设为新会话默认模型。显示凭据来源，支持替换、移除已保存的密钥。密钥只通过接口 19 提交，配置使用接口 17。保存时不请求上游。内置 `magpie` 不出现在此列表。 |
| `Toasts` | 错误 / 成功提示（`role="status"`），3 秒自动消失，可手动关 |

**侧栏**：通过 §9.4 的 `limit` 读取全部未归档会话摘要，不受默认 50 条限制。按 `bot` 名称各显示一个合集，
标明会话数。项目按 `projectId` 分组，显示项目名和未归档线程数，支持独立折叠、在项目内新建和管理线程。
可重命名项目，查看和恢复归档线程，确认后移除空项目。线程可改名、归档和删除。各组按最近活动排序。
合集可用鼠标或键盘独立展开和收起。任一会话运行时，折叠的合集显示运行指示，展开后标在相应会话上。
当前会话每轮通过事件流更新运行指示。页面可见且列表中有其他运行中的会话时，每 3 秒刷新列表，
后台任务全部结束后停止轮询。打开会话时展开所属合集并高亮当前会话。
折叠不影响正在进行的任务和搜索。新会话创建成功后立即刷新列表，不依赖首条消息发送成功。
删除单条会话后更新数量，空合集隐藏，保留 Bot 文件和选择器入口。

**侧栏宽度**：左边界固定，拖动右边界调整宽度；默认宽度与现有响应式一致（`min(244px, 28vw)`，`≤760px` 时 `min(220px, 42vw)`）。可调范围是当前视口默认宽度的 75%–150%，右边界最多向右扩展 50%；窗口缩放时已保存的宽度按新视口夹取。

**键盘**：`Enter` / `Mod+Enter` / `Shift+Enter`（见上）；`Esc` 优先关闭弹层、右侧面板，再停止当前 turn。
`Mod+K` 按标题、Bot 名、项目名或目录过滤未归档会话。选中结果时，已打开的侧栏滚动到对应会话，重复选中当前会话也一样。
侧栏提供快捷键表。删除前确认，移入 trash 后若正在查看该会话则回首页。

**主题**：在设置页「界面」区块切换，`data-theme="dark"|"light"`（默认 dark，可切换浅色或跟随系统，即时生效并保存在浏览器本地），所有颜色走 `--bg / --fg / --muted / --border / --accent / --danger / --ok` CSS 变量。

M5 直接粘贴或拖入 §9.4 支持的图片，发送前可移除。首条消息等待 hello 和请求发送期间，附件与正文一起锁定。
草稿仅在内存中保存。缩略图进入可见区域时才通过接口 15 加载，
`attachments/<文件名>` 只从本会话附件目录读取；工作区同名路径使用 `./attachments/…`。旧消息只有数量时照常显示计数。
推理耗时取首个推理增量到首个正文增量或块结束的间隔，回放使用相应 journal 时间戳。

**安全**：模型输出的 HTML 一律转义（`react-markdown` 默认行为）；链接 `target=_blank rel=noreferrer`；本地文件链接走 `file?path=`（带 ticket）；`<img>` 用 blob URL（fetch 带 token 后 `URL.createObjectURL`）。

M4 右侧面板按需打开。点击本地文件链接或输入路径预览文本和图片，文本以纯文本展示，图片卸载时释放 blob URL。
与 `read` 一样，`outputs/<文件名>.txt` 优先匹配本会话的工具输出，工作区同名路径可用 `./outputs/…`。
撤销前提示会恢复本轮开始以来的所有未忽略改动，包括手动修改和新增文件；另一线程运行后旧 checkpoint 失效，用户确认后再调用接口 13。

---

## 12. 安全模型

### 12.1 鉴权与来源校验（`src/server/auth.ts`）

- **只监听 `127.0.0.1`**（启动时断言 `AGENTSHELL_HOST` 是 `127.0.0.1` / `::1` / `localhost`，否则拒绝启动）。
- **token**：启动时 `crypto.randomBytes(32).toString('hex')`；比较用 `timingSafeEqual`。来源：`AGENTSHELL_TOKEN` 环境变量（测试/脚本用）或自动生成并写入 `~/.agentshell/server.json`（0600）。浏览器侧：READY 行的 URL 带 `?token=`；前端启动时（`src/lib/token.ts`）把它存入 `localStorage`，并用 `history.replaceState` 从地址栏移除——token 既不进历史记录，也不进复制出来的链接。
- 除 `GET /api/ping` 外，所有 `/api/*` 需要 `Authorization: Bearer <token>`。
- **Host 校验**：`Host` 必须是 `127.0.0.1:<port>` 或 `localhost:<port>`（防 DNS rebinding）——否则 `403 forbidden`。
- **Origin 校验**：所有非 GET 请求若带 `Origin`，必须是 `http://127.0.0.1:<port>` 或 `http://localhost:<port>`；不带 `Origin` 的（curl、脚本）放行（它们已过 token）。**不返回任何 CORS 头**。
- **ticket**（给无法带 header 的浏览器原生加载）：`ticket = `${base64url(hmacSha256(token, `${scope}|${exp}`))}.${exp}`，TTL 300s，`exp` 毫秒；`scope` 形如 `session:<id>:file:<path>`。服务端验证签名、未过期、scope 匹配。v1 只有 `GET /api/sessions/:id/file` 接受 `?ticket=`。
- token / ticket 永远不得写进日志、journal 或错误信息。

### 12.2 文件访问沙箱（`src/server/paths.ts`）

允许的根：会话 `cwd`、会话目录（`$AGENTSHELL_HOME/sessions/<id>`）、系统临时目录（POSIX 为 `/tmp`，Windows 为 `os.tmpdir()`，均取 realpath 后）、以及 `$AGENTSHELL_HOME/screenshots`（可无）。任何 `file` 接口：

1. `path.resolve(cwd, raw)` → `fs.realpath`（不存在则报 404）；
2. 必须位于某个允许根的 `realpath` 前缀内（注意分隔符边界，`/foo` 不能匹配 `/foobar`）；
3. 拒绝符号链接逃逸（用 realpath 的结果做前缀判断即可）；
4. 大小限制：文本 ≤ 2MB、图片 ≤ 4MB；HTML/SVG 以 `text/plain; charset=utf-8` + `X-Content-Type-Options: nosniff` 返回，绝不按 `text/html` 渲染；
5. 越界 → `403 forbidden`。

文件工具的读写路径限定在工作区；当前会话的 outputs/ 与 attachments/ 只读，AgentShell 私有 home（当前 Bot 工作区除外）不可通过文件工具访问。

`config.json` 的可选 `workspaceShell` 为以绝对工作区路径为键的字典（相对路径与非法值使配置校验失败），值为 `workspace`（默认）、`disabled` 或 `full`；匹配时先比字符串再比真实路径，符号链接别名同样命中，未命中一律按 `workspace`。默认模式在 Linux 使用系统 bubblewrap（/usr/bin/bwrap），在 macOS 使用 sandbox-exec；仅工作区及隔离临时目录可写，系统运行时目录只读，网络关闭，环境变量采用白名单。不可用或启动失败即拒绝，不降级；Windows 默认拒绝 shell（没有已实现的 OS 沙箱）。`full` 是用户明确配置的可信工作区逃生口，仍保留审批并以当前用户权限执行，不提供 OS 隔离；`disabled` 无条件拒绝 shell。MCP 扩展属于独立信任边界，不由 shell 沙箱包裹。

macOS 工作区沙箱允许动态加载器读取根目录 `/` 本身（`file-read-data` 精确匹配），该规则不授予子路径读取权限。
审批和设置提示应区分默认沙箱与显式 `full` 模式。自动审批不改变工作区的 shell 权限。

工作区共享控制：同一 AgentShell home 下，规范化路径相同或父子重叠的目录同一时刻只允许一个线程执行 turn 或 Undo，CLI 和 HTTP 共用持久锁；其他线程收到 409 session_busy。租约按真实路径登记，指向同一目录的符号链接视为同一工作区；工作区目录消失或真实路径变化时拒绝新租约（409 conflict）。释放是幂等的：记录已被其他进程清理时视为已释放，失败只记日志、不影响 turn 结果。锁持有至工具结束及落盘，进程终止后可清理。中断的 turn 先等已取消的工具收尾再释放租约；等待上限 30 秒（`deps.drainTimeoutMs` 可覆盖），超时则在 journal 记一条 `error`（`code: 'drain_timeout'`）后结束 turn，不静默假定工具已停。每轮运行前更新工作区最近 checkpoint 所有者，其他重叠线程的旧 Undo 失效（409 conflict），跨重启同样生效；升级前没有所有权记录的 checkpoint 默认禁止撤销，下一轮重新建立基线。不能保证外部编辑器、不同 AgentShell home、显式 full 命令或故意脱离 shell 进程组的后台进程的行为。
`memory` 工具不接收路径参数，只写主机拼出的 `$AGENTSHELL_HOME/memory/` 下那三个固定文件，因此它不需要、也不获得沙箱外的任意访问。

### 12.3 其它

- 凭据文件 `auth.json`、`server.json` 创建时 `mode: 0o600`，目录 `0o700`。
- 请求体大小上限 10MB；JSON 解析失败 → 400。
- 所有 SQL/命令拼接避免（不需要 SQL；git 调用一律 `Bun.spawn` 数组参数，不经过 shell 字符串拼接）。
- 删除会话 = 移到 `trash/`，不 `rm -rf`。
- 长期记忆文件与 `auth.json` 同权限（目录 `0700`、文件 `0600`）；写入前做凭据脱敏检查，`ask` 模式每次审批。

---

## 13. CLI（`src/cli.ts`）

- `bun run cli -- -p "<task>" [--bot NAME | --cwd DIR] [--model provider/id]`：headless。复用 `runTurn`（不经过 HTTP），事件以人类可读格式打到 **stderr**，最终回复打到 **stdout**；退出码：`0` 成功、`1` 出错、`130` 被中断。
- headless 和 REPL 使用 `--bot NAME` 选择 Bot，省略时使用 `Default`，在 stderr 提示其路径。
  `--cwd .` 显式使用当前目录，`--cwd` 与 `--bot` 互斥。
- `bun run cli`（无 `-p`）：最小 REPL（读行 → 发消息 → 打印事件 → 等 turn 结束）。REPL 不需要花哨 TUI，但 Ctrl-C 要能中断当前 turn。
- CLI 与 Web 共享同一套 `store.ts` / `SessionController`（无 HTTP 也要能 journal、快照）。
- M1 每次启动新建一个会话，REPL 各轮复用它；审批默认拒绝，只有明确同意或配置 `auto` 才会执行写操作。
  CLI 与 HTTP 共用工作区 shell 权限和互斥策略（§12.2）；provider 配置和参数均经 zod 校验。

---

## 14. 测试与质量

### 14.1 测试替身（`tests/fake-provider.ts`）

```ts
// 脚本化：按顺序返回若干个「回合」，每个回合要么是文本，要么是若干 tool_call
const fake = scriptedProvider([
  { toolCalls: [{ name: 'write', input: { path: 'a.txt', content: 'hi' } }] },
  { text: 'Done.' },
]);
```

- 支持多次 `stream()` 调用、延迟（可 `await` 一个外部 promise 以测试中断/steer 时序）、抛 `ProviderError({retryable:true})`；能发出带 `providerData` 的 `reasoning_end` 与 `tool_call`，并记录每次收到的 `messages`，用于断言 `providerData` 原样透传。
- 所有测试都不得访问网络；`fetch` 在测试里被替换（或 provider 只走 fake）。

### 14.2 必须的测试

| 范围 | 用例 |
|---|---|
| 联网搜索 | 离线验证双服务请求和结果、校验与中断、逐次审批、凭据隔离与脱敏、设置保存切换和删除、重启、浏览器设置流程 |
| Magpie 网关 | 离线验证配置/环境变量/settings.json 端口发现与 `/v1` 归一、三种协议的 URL 与认证、`X-Magpie-Session`、回环隐式标识与非回环缺密钥拒绝、配置校验、目录字段解析与未知字段忽略、路由组识别、刷新缓存与凭据脱敏、模型候选、路由查询参数与 `after`/`wait` 转发、归一、失败返回空路由、浏览器设置与路由显示 |
| 第三方模型 | 离线验证三种协议的请求地址、认证、模型 ID 和流式响应。覆盖凭据隔离、配置校验、保存后重载、模型候选和设置页添加、编辑与移除密钥。 |
| MCP 与 Skill | 真实本地 stdio、离线 HTTP 替身、参数与审批、中断和清理、异常隔离、技能导入和按需加载、桌面管理与重启 |
| Bots 工作空间 | 同名共享文件、异名隔离、默认名称大小写冲突、工作目录列表、写入和快照撤销、重新打开和删除保留文件、显式项目和旧会话兼容、CLI 选择 Bot、桌面最近项目排除 Bot 目录和浏览器选择器 |
| 项目与线程 | 空项目重启保留、真实路径去重、旧会话兼容、Bot 隔离、ID 与目录校验、私有文件保护、按项目筛选、重命名和归档恢复、忙碌保护、保留工作文件、侧栏创建与搜索 |
| Bot 合集 | 按 Bot 计数与排序、超过 50 条、排除归档、同名项目分离、独立折叠、搜索定位当前会话、追问和切换会话时的运行指示、首条消息失败仍可见、删除后更新、桌面中英文切换 |
| Bot 人格 | 读取与保存校验、私有文件保护、跨会话与重启、撤销与删除保留人格、不同 Bot 和项目隔离、快照与重试期间固定、排队与下一轮生效、自动摘要隔离、CLI、提示快照、编辑与取消、清空和保存失败重试 |
| 记忆 | 作用域映射与非法 ID 忽略、逐行存储与去重、精确删除、单条与总量上限、凭据拒绝、超长文件截断、跨会话与跨 Bot 及项目隔离、空记忆不改变 context 快照、`ask` 模式逐次审批、控制器注入往返 |
| 人格设置页 | 导航与刷新、Bot 选择和隔离、草稿保护、独立保存和恢复、聊天弹窗互通、桌面中英文切换 |
| 新建对话 | 空侧栏双入口、取消保留草稿、空白路径提示、项目和最近目录同时可选、从已有项目新建、输入焦点、目录错误不回退、切回未发送过消息的 Bot、桌面端浏览目录与中英文入口 |
| `loop` | 纯文本一回合；一次工具调用 → 结果回灌 → 再调用模型直到 `done`；工具参数无效不执行；`approvalMode:'ask'` 下 deny → `isError` 且模型收到；可重试错误 → `retry`/`retry_end` → 成功；重试用尽 → `error`；连续 readOnly 并发、结果保序；`steer` 在下一个 step 插入（带图片）、`queue` 等 turn 结束。**配对不变式**：abort 在流中 / 等待审批中 / 工具中 → `interrupted`，且落盘的 transcript 无悬空 `tool_call`；**无步数上限**：符合治理条件的连续工具调用超过 50 步仍继续执行；期限、失败、重复调用触发停止且保留配对；`shouldStop` 返回原因时在下一次模型调用前以 `error` 结束，`error` 事件带 `code:'stopped'`，已完成的工具结果保留、无悬空 `tool_call`，返回 `undefined` 则照常继续。**队列去向**：turn 以 `done` 结束时剩余 steer 转为 follow-up，以 `error` 结束时转为 follow-up 但不派发（Controller 侧）。**providerData**：`reasoning_end` / `tool_call` 的 `providerData` 原样进入 transcript，并原样出现在下一次 `stream()` 的 `messages` 里 |
| `tools` | `read` 行号/offset/limit/二进制/目录；`write` 覆盖未读文件被拒；`edit` 唯一匹配/不唯一/未找到/文件已变；`bash` 超时/退出码/实时输出/截断与 `outputs/` 文件；`glob` 排序；`grep` 有/无 `rg` 两条路径（注入 runner 或 PATH 桩）；路径沙箱越界被拒 |
| 工作区 shell | macOS 默认沙箱中 Bash 和子进程可启动；验证工作区及隔离临时目录可写、宿主机工作区外的测试文件不可读且无法被改写。Linux 沙箱内的 `/tmp` 与宿主机隔离，写入同名路径可成功。中英文审批提示区分默认沙箱和 `full` 模式 |
| `shell 权限` | 默认 workspace 沙箱隔离工作区外的读写、宿主环境变量与本机网络；`disabled` 拒绝执行；`full` 直通；工作区包含或深嵌在私有 home 下时拒绝；macOS/Linux 启动参数；沙箱不可用时 fail closed |
| `pricing` | 未配置模型返回 `0`；标准 `inputPerM` + `outputPerM` 计算；`cachedPerM` / `cacheWritePerM` 从 `inputTokens` 扣除并在缺省时回退 `inputPerM`；缓存读/写超过 `inputTokens` 时夹取不为负；部分字段配置与 schema 拒绝负数/非有限数/未知键/原型键；`resolveModelPrice` 忽略原型属性；`maxCostUsd` 只接受正数（`config.json` 校验拒绝 0、负数与非数值） |
| `context` | 截断边界；`estimateTokens`；压缩触发阈值、`compaction` 记录；缓存断点位置（Anthropic 适配器）。**切点**：`compactionCut` 只返回 step 边界（assistant 消息，或不含 tool_result 的 user 消息）、保留最近 4 条、取最大合法切点、无切点返回 `null`；当前 turn 首条 user 消息被摘要时摘要里原文附上；压缩后的 transcript 仍满足配对不变式、保留段的 `providerData` 原样 |
| `store/replay` | journal 追加/截断尾行容错；`journalToEvents` 与实时事件同构（同一 turn 实时收集 vs 回放，`deepEqual`）；`open()` 形状；原子写；锁 |
| `loop/controller` | 中断的 turn 等已取消工具收尾后再结束（工具忽略中断时按上限超时并记 `error`/`code:'drain_timeout'`）；seq 严格递增；`hello` 不占 seq、不进 ring；ring 覆盖内 `after` 补发不重不漏，与实时段以 helloSeq 首尾相接；ring 外 / `after > helloSeq` → `snapshot`，且 `snapshot.seq === hello.seq`；登记订阅者与读取补发来源在同一锁内（并发注入测试）；`send` idle/steer/queue；turn 结束时队列的三种去向（`interrupted` → `giveBack` 并清空；`done` → 派发；`error` → 留队）；`interrupt` 幂等；`approve` 未知 callId 404；`unqueued`/`returned`；`maxCostUsd` 达到上限时以 `error` + `code:'stopped'` 停在本 turn 的下一次模型调用之前并写进 journal，下一条消息的新 turn 重新计数 |
| `server`（集成） | 起真实 HTTP（端口 0，临时 `AGENTSHELL_HOME`，FakeProvider）：`ping` 免鉴权；无 token → 401；错误 Host → 403；错误 Origin → 403；POST 建会话 → GET open → SSE → POST message → 收到 `hello`/`user`/`model_call`/`text`/`turn_end`；断线带 `after` 重连不丢；`history_changed` 409 路径；`file` 越界 403；ticket 过期被拒；DELETE → `deleted` 事件；`changes`/`undo` 对临时 git 仓库 |
| `snapshot` | 首次 checkpoint；每 turn checkpoint；无变化不产生新 commit；undo 恢复修改/删除/新增；不改用户仓库（断言用户 `.git` HEAD 不变） |
| `lib/reducer` | 见 §11.3 |
| `lib/pacer` | 见 §11.4（纯逻辑部分） |
| `lib/stream` | SSE 解析：半帧、跨 chunk UTF-8、多行 data、心跳注释、重连退避（注入 timer）、snapshot 重置 |
| UI 组件 | `Composer` 的 Enter/Mod+Enter/Shift+Enter 与 Stop；`ToolGroup` 折叠摘要文案；`ApprovalBar` 出现与操作；`ConnectionBanner`；`SidebarResizer` 拖动与键盘调宽、边界夹取、双击重置 |
| UI hooks（`src/lib/session.ts`） | 在注册了 DOM 的测试里挂载 hooks，`fetch` 全部由离线替身接管：新建对话把首条消息发出并在 `live` 时清空草稿；`hello` 后的 `text`/`approval_request`/`compaction`/`turn_end` 进入界面；发送失败进 toast、`interrupted` 的 `giveBack` 回到草稿、桌面桥收到 `notify`/`attention`；`deleted` 设置提示且 `reconnect()` 重开连接；工作空间选择与焦点、桌面命令回调、桌面草稿读写、`POST /api/projects`、PATCH 线程、设置与列表查询 |
| 双语文案 | 五份文案目录（`messages`、`extensionMessages`、`personaMessages`、`projectMessages`、`providerMessages`）逐键比较 en 与 zh-CN：键、类型与函数参数个数一致，没有空串，只有白名单里的词允许两种语言同形 |
| 后台服务 | 临时 home 启动、并发复用、首页不可用时跳过复用、陈旧记录、启动失败、SSE 和进行中的 turn 阻止空闲退出、释放写锁、旧版本服务被新版本接管后自行退出并释放会话锁。另在进程内直接验证 `daemon.ts`：有效记录复用（不启动子进程）、版本/死 PID/短 token/损坏记录/ping 不一致/非 HTML 首页各自回落到启动新服务、子进程不报 READY 或报别家 PID 时失败、启动锁被占时等待持有者、空闲计时在活动时重置并可由 `resume()` 重新开始、版本接管只在空闲且 ping 与记录一致时触发 |
| 桌面壳 | `bun run smoke:desktop` 使用临时 home 和 Electron 用户目录，验证启动、选目录、发送期间切换会话、版本变化等到空闲再重连、换端口后恢复草稿、关闭窗口后服务仍可用 |
| 桌面客户端升级 | 离线验证版本和平台选择、异常响应与下载校验、稍后与确认、忙碌保护、替换和失败恢复；打包冒烟禁止请求在线更新源；侧栏更新按钮在无桥接/无更新时隐藏，收到版本后按语言显示并触发安装；Electron 冒烟断言桥接方法存在且无更新时不显示按钮 |
| 独立客户端 | `smoke:desktop:mac` / `smoke:desktop:win` 用临时 home 和用户目录启动实际产物，检查内嵌运行时和静态资源、回环模型工具回合、关闭隐藏、普通退出后复用服务、展开 Default 合集恢复会话和彻底退出。支持指定 `AGENTSHELL_PACKAGE_DIR` 验证解压目录。另测试资源目录移动后的首页、路由回退与延迟加载。 |
| 桌面升级包 | 按宿主文件系统验证解包、版本、暂存目录清理。Windows 验证 Windows 包，POSIX 主机另验 macOS 包及其可执行权限。 |
| 桌面语言 | 中英文切换、原生菜单同步、保留草稿和表单、换端口和重启后恢复、非法语言值回退、历史摘要按当前语言渲染 |
| 离线评测 | 十项任务及汇总报告，单项准备、执行或断言失败后继续执行其余任务并返回非零退出码 |
| E2E（M5 起，可选 CI 任务） | Playwright：起服务 → 新会话 → 发消息 → 文本出现 → 工具组出现 → 审批 → 完成；刷新后历史一致；断网重连 |

### 14.3 Eval（M6，可选但推荐）

- `evals/` 下 10 个固定任务（小 fixture 仓库 + 一句任务描述 + 断言，如 `bun test` 通过 / 文件内容匹配）。
- `bun run evals/run.ts` headless 跑每个任务，输出通过率、平均步数、平均费用、平均耗时。
- `bun run eval` 运行同一入口。每个任务独享临时工作区和 home，脚本化 provider 驱动真实引擎和工具，
  按任务断言工作区和执行结果，报告逐项结果和总体指标。任意失败退出码为 1。离线费用为零，结果不表示模型能力。
- 步数按实际模型调用次数统计，耗时从执行 turn 到完成断言。覆盖六种工具、跨步结果回传、写入保护和长输出回读。

### 14.4 覆盖率门禁（`scripts/coverage.ts`）

- `bun run coverage` 以 `bun test --coverage --coverage-reporter=lcov --coverage-dir=coverage` 跑全部测试，再解析
  `coverage/lcov.info` 检查各层下限；`coverage/` 不入版本库。CI 的测试步骤就是这一条，测试仍只跑一次。
- 阈值：全部文件行/函数 ≥ 75%，`src/agent/` 行 ≥ 85%，`src/server/` 行 ≥ 90%，`desktop/` 行 ≥ 85%。
  下限留在实测值以下几个百分点：小重构不报警，新增一个几百行却零测试的模块会。
- `desktop/` 层只在 macOS 与 Windows 上检查，Linux 打印 `skip desktop` 并跳过：更新归档的解压只支持
  `/usr/bin/unzip`、`/usr/bin/ditto`（macOS）与 `tar.exe`（Windows），`desktop-archive` 的真实解压测试在
  Linux 上提前返回，该层覆盖率天然偏低，不代表缺测试。其余门禁在三个平台都生效。
- 阈值只写在 `scripts/coverage.ts`，改阈值需要在提交里说明理由。`tests/`、`src/components/`、`src/routes/` 不设下限，
  它们由 §14.2 的浏览器冒烟与 DOM 测试覆盖。
- lcov 路径在 Windows 上是绝对路径，脚本按仓库根归一化后再按目录前缀汇总。

---

## 15. 默认常量表

| 常量 | 值 | 位置 |
|---|---|---|
| sessionId 随机位 | 6 hex | store |
| ring 容量 `RING_MAX` | 2000 事件 | controller |
| SSE 心跳 `PING_MS` | 15000 | sse |
| SSE 重连退避 | 500ms 起，×2，上限 10s | stream.ts |
| 步数上限 | 无（引擎不限步数，仅在 `done` / `interrupted` / `error` 结束） | loop |
| 单 turn 期限 / 失败 / 重复调用 | 1800 秒 / 10 / 6（各字段可调整或关闭；§7.2） | governance.ts |
| 单 turn 费用上限 `maxCostUsd` | 未设置（不限制）；经 `shouldStop` 检查 | controller |
| 工具输出上限 | 30,000 字符（头 20,000 + 尾 9,500 + 提示行） | context.ts |
| 记忆笔记单条 / 单作用域上限 | 500 / 6000 字符 | agent/memory |
| `read` 默认/最大行数 | 2000 / 2000 | tools/read |
| `glob` 结果上限 | 200 | tools/glob |
| `grep` 结果上限 | 100（最大 500） | tools/grep |
| `bash` 默认/最大超时 | 120s / 600s | tools/bash |
| 压缩阈值 | 0.7 × contextWindow | context.ts |
| 压缩保留最近消息 | 4 条 | context.ts |
| 重试次数 / 退避 | 3 / `min(30s, 1s·2^n)+jitter` | loop |
| token 估算 | chars/4，图片 +1500 | context.ts |
| ticket TTL | 300s | auth |
| 无操作空闲退出（daemon） | 30 分钟且 0 个 SSE 连接 | daemon |
| 版本接管回收（daemon） | 每秒检查 `server.json`；无运行中的 turn 且新版本 ping 一致即退出 | daemon |
| pacer | MIN_CPS 45，CATCHUP 1.5s，冷却 3× | pacer.ts |
| 贴底阈值 | 48px | transcript |
| `file` 预览上限 | 文本 2MB / 图片 4MB | routes |
| 请求体上限 | 10MB | server |
| 会话列表默认条数 | 50 | hub |
| Magpie 默认网关端口 / 本机隐式标识 | 3425（`127.0.0.1`）/ `magpie-agentshell`（仅回环且无显式密钥） | provider/magpie |
| Magpie 刷新超时 / 路由长轮询上限 | 5s / 60s（`wait`） | provider/magpie, routes/sessions |

---

## 16. 里程碑与验收标准

M0–M8 的里程碑、验收清单与当时的验证记录在 [CHANGELOG.md](./CHANGELOG.md)。Spec 只保留仍然生效的契约：
新里程碑先在该文件记录交付与验证，再把其中仍然生效的约束写回本文件的对应章节。

---

## 17. 编码规范（写进仓库 `AGENTS.md` 的模板）

```markdown
# AGENTS.md

- 先读 Spec.md；接口、事件名、文件布局以它为准，改动先改 Spec。
- 命令：`bun install`；`bun test`；`bun run typecheck`；`bun run lint`（biome）；`bun run dev`。
- 进程模型：一个 Bun 进程（`src/server/main.ts`）掌管监听、token、READY 行和 `server.json`，同时服务 `dist/` 和 `/api/*`；Vite 只在开发时代理 `/api`。agent 状态只放在 Bun 进程里。
- 分层约束：src/agent 不 import react/@tanstack/server；src/shared/protocol.ts 是唯一协议来源；src/lib/reducer.ts 必须是纯函数。
- 所有外部输入（HTTP body、工具参数、配置）用 zod 校验；任何 `as` 强转要在注释里说明理由。
- 行宽 120；注释只写「为什么」，不写「做什么」；不加未要求的依赖。
- 测试不访问网络、不调真实模型；用 tests/fake-provider.ts。改了行为就补/改测试。
- 每次提交只包含一件事；提交信息用祈使句（"Add SSE replay buffer"）。
- 不要修改 §8 的工具名、§9.3 的事件 type、§9.4 的路径。
- 不把 token、ticket、API key 写进日志、journal、测试夹具。
```

**通用规则**

- TypeScript strict；导出 API 上不出现 `any`（内部必要时 `unknown` + zod）。`exactOptionalPropertyTypes` 保持默认关闭即可。
- 模块之间只通过 `shared/protocol.ts` 里的类型通信；不允许 UI 直接 import `src/agent`（CLI/测试例外）。
- 错误处理：边界处捕获并转成 `{error:{code,message}}` 或 `turn_end.error`；不允许 `catch {}` 静默吞掉（除非注释说明"不影响主流程"）。
- 提交前跑 `bun run lint && bun run typecheck && bun test`。

---

## 18. 开放问题（v1 之后决定）

1. 工具集是否收敛为单一 `bash` + 可编辑 `transcript.json` 的 Freehand 模式？（引擎已是工具注册表，加一个模式即可）
2. `compaction` 用便宜模型还是当前模型（按 provider 能力）。
   （Windows 客户端内置 Bun；Git Bash 与 git 仍为可选外部依赖，未安装时分别回退 PowerShell 与禁用快照。）
3. `rewind` / 分支（消息树）是否值得引入（当前 journal 是线性的，改树需要 transcript 快照分叉）。
4. 桌面壳用 Electron 还是 Tauri。
5. 多会话并发时的内存上限（ring 容量 × 会话数）与 LRU 淘汰非活跃 Controller。
6. 是否支持模型编辑 transcript（把 transcript.json 暴露给工具集，并把外部改动合并进下一轮）。
