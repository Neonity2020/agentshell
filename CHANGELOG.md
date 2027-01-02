# AgentShell 变更与里程碑

按里程碑和版本记录已经交付并验收的内容。当前生效的契约（接口、事件、路径、行为）以 [Spec.md](./Spec.md) 为准；
本文件只记录历史，旧条目不再随实现变化而改写。

新里程碑先在这里记录交付与验证，再把其中仍然生效的约束写回 Spec 的对应章节。

## Unreleased — P1 Agent 运行治理

- 默认单轮运行期限 30 分钟、累计失败上限 10、近期相同工具调用上限 6；`config.json.runLimits` 支持独立调整或关闭。
- 期限覆盖模型、摘要、重试、审批和工具；失败和重复检测在同批工具及跨模型调用生效，保留已完成结果与配对。
- 费用钩子增加失败重试和摘要之后的检查；停止沿用 `error/stopped`，保留队列、禁止自动派发、下轮重新计数。
- 新增离线治理、配置、控制器和 CLI 回归测试，不改变事件协议或工具名。

## Unreleased — 工作区权限与线程隔离的审查修正

- 文件工具按真实路径判定会话目录，符号链接形式的 `AGENTSHELL_HOME` 不再误报"磁盘已变更"；会话目录被换成链接仍会被拒绝。
- 工作区租约按真实路径登记（符号链接别名算同一工作区）；工作区消失或真实路径变化返回 409 conflict，占用时统一返回 409 session_busy 与面向用户的文案；释放幂等，释放失败只告警、不改变 turn 结果。
- 中断的 turn 等待已取消工具收尾后再释放租约，等待上限 30 秒，超时写一条 `error`（`code:'drain_timeout'`）而不是永久占锁。
- `workspaceShell` 配置键按真实路径匹配（符号链接别名同样命中），未命中仍回落到 `workspace`；Linux 沙箱只读挂载补上 `/etc`；`disabled`/`full` 不再创建临时 scratch 目录。
- 系统提示始终声明生效的 shell 权限；`<context>` 的 `shell:` 在 Windows 上写为 disabled。Spec §6.1 补上 `workspace-locks.json` / `workspace-locks.lock`，并记录新建线程跳过基线 checkpoint 的条件。
- 新增测试：符号链接 home 下的文件工具、drain 等待与超时、租约规范化与幂等释放、配置键匹配、沙箱环境变量与回环网络隔离、私有 home 作为项目目录被拒。

## Unreleased — P0 工作区权限与线程隔离

- 默认工作区 shell 权限使用 Linux bubblewrap / macOS sandbox-exec；缺失或不支持时拒绝，而不是退回宿主权限。配置文件可按规范化工作区路径选择 workspace、disabled 或明确可信的 full；不改变工具名与 HTTP 路径。
- 文件工具不可访问 AgentShell 私有状态，会话输出和附件仅可读。
- 新增同一 home 内跨进程、重叠路径的工作区互斥；另一个线程使用工作区后，旧 checkpoint 的 Undo 被拒绝，包括重启之后。
- 中断时宿主等待正在退出的工具完成清理再释放工作区。新增沙箱、跨进程锁、线程冲突及重启后的 Undo 回归用例。

## M0 — 脚手架与骨架（已完成，2026-12-30）
- [x] 按 §4.3 搭骨架：Vite 8 + React 19 + TanStack Router（SPA），`biome` / `tsconfig` strict 生效。
- [x] `bun run dev` 能打开 `/`（欢迎页占位）与 `/settings`；`bun run lint`、`bun run typecheck`、`bun test` 全绿（41 个测试）。
- [x] `GET /api/ping` 返回 `{ok:true, version}`；其余 `/api/*` 无 token 一律 401；Host / Origin 校验与路径穿越拒绝均有测试。
- [x] 生产入口 `bun run start`：READY 行、`server.json`（0600）、`dist/` 静态文件 + SPA 回退、SIGTERM 退出，有端到端测试。
- [x] CI：`.github/workflows/ci.yml`（lint → build → typecheck → test，macOS + Linux），在 `Neonity2020/agentshell` 的每次推送和 PR 上运行。

## M1 — 引擎 + 工具 + CLI（已完成，2026-12-30）
- [x] `src/shared/protocol.ts`、`src/agent/types.ts` 按 §6/§7 定义完整。
- [x] `runTurn` 按 §7.2 实现，通过 `FakeProvider` 的全部 `loop` 测试（含 steer/queue/abort/retry/审批、配对不变式、`providerData` 透传）；`compactionCut` 通过 `context` 的切点测试。
- [x] 六个工具按 §8 实现并通过 `tools` 测试；截断 + `outputs/` 落盘。
- [x] 系统提示 + context 块（§7.5）；`prompt.test.ts` 快照测试。
- [x] `bun run cli -- -p "…" --cwd /tmp/x` 用真实模型手动冒烟通过（不进 CI）；FakeProvider 版 CLI 测试进 CI。
- [x] **DoD**：全部 `loop`/`tools`/`prompt` 测试绿；`agent/` 无框架 import（可用 grep 断言）。

本地验收通过 lint、构建、类型检查和 96 项测试。真实模型仅在临时空目录手动运行一次，返回预期文本，未调用工具。
离线测试另用 Anthropic SDK 验证了读取文件后第二次请求中的推理签名和工具结果。

## M2 — 会话服务：store / controller / SSE / API（已完成，2026-12-30）
- [x] `store.ts`（会话目录、原子写、journal、锁）、`replay.ts`、`controller.ts`、`sse.ts`、`auth.ts`、`hub.ts`。
- [x] §9.4 的接口 1–15 全部实现并有集成测试（真实 HTTP + 临时 home + FakeProvider）。
- [x] `after` 重连、`snapshot` 重置、`history_changed`、`hello` 顺序、以 helloSeq 为界的拼接、队列在 turn 结束时的去向，全部有测试。
- [x] 打开流程：`GET open` → `events?after=seq` → 收到 `hello`；controller 懒加载；跨进程锁。
- [x] 删除会话移入 trash；`deleted` 广播。
- [x] **DoD**：集成测试覆盖 §14.2 的 `controller` 与 `server` 两行全部用例；`bun run start` 打印 READY 行并能用 curl 走通全流程。

本地通过 lint、生产构建、类型检查和 120 项测试。生产冒烟在临时 home 和工作区用 `bun run start` 启动，
经 `curl` 和本地 OpenAI 兼容替身验证创建、打开、SSE、审批写文件、回放、diff、撤销、删除和 SIGTERM 退出。
24 帧 SSE 顺序连续，空闲 15 秒收到心跳。没有调用真实模型。

## M3 — Web UI：对话可用（已完成，2026-12-30）
- [x] `lib/stream.ts`、`lib/reducer.ts`、`lib/api.ts` 完成并有单测。
- [x] 页面 `/s/$sessionId`：打开回放 → 实时流 → `UserMessage` / `AssistantMessage`（Markdown）/ `ToolGroup`+`ToolCard` / `ApprovalBar` / `Composer`（Enter/Mod+Enter/Stop）/ `ActivityLine` / `ConnectionBanner` / `Toasts`。
- [x] 新会话流程：`/` 输入 → `POST /api/sessions` → 跳转 → 自动发送首条消息。
- [x] 断线重连：杀服务重启后页面自动恢复到一致状态（manual + 注入测试）。
- [x] **DoD**：`tests/ui/*` 组件测试绿；Playwright smoke（起服务 + FakeProvider）走通「发消息 → 文本 → 工具 → 审批 → 完成」；§11.3 的 reducer 用例全绿。

本地通过 lint、生产构建、类型检查和 141 项测试。用 `bun run smoke` 复验浏览器流程（需本机安装 Playwright Chromium）。
测试只使用回环 HTTP、临时工作区和 FakeProvider，覆盖首条消息等待 hello、失败保留草稿、流式 Markdown、
刷新后审批、允许与拒绝、排队与撤回、停止后回填、会话切换。独立的生产服务进程被强制结束后，页面自动重连到
同地址、同凭据的服务，恢复历史并继续发送。设置表单和本地文件预览留在 M4。

## M4 — 上下文、健壮性、快照（已完成，2026-12-30）
- [x] 截断/`outputs/`、token 估算、`context` 事件、`ContextMeter`。
- [x] `compaction`（阈值、摘要调用、事件 + divider、journal）；测试。
- [x] 重试/退避/`retry`/`retry_end`/`turn_end.error`；崩溃恢复（补 tool_result）；测试。
- [x] 缓存断点（Anthropic）与提示缓存测试（请求体断言）。
- [x] `ChangesPanel` 最小可用，接入 M2 的快照接口 11–13，回归验证用户 `.git` 不变。
- [x] 接入 M2 的票据与文件预览（接口 14–15）；`/settings` 页 + 接口 16–18。
- [x] **DoD**：§14.2 `context`/`store`/`snapshot` 行全绿；`file` 越界/HTML 不执行 测试绿。

本地通过 lint、生产构建、类型检查、158 项测试和 Playwright Chromium 冒烟测试。
离线模型与回环 HTTP 覆盖设置合并、凭据权限与脱敏、空闲切换模型、摘要计量与失败恢复。
浏览器验证了压缩提示与刷新回放、逐文件 diff、撤销确认与取消、票据、纯文本 HTML、图片和工具完整输出。
临时 Git 仓库的 HEAD 和原索引保持不变。未调用真实模型。

## M5 — 交互打磨（已完成，2026-12-30）
- [x] `pacer.ts` 按 §11.4 接入和单测，支持减少动态效果、选中文字时立即显示和块结束时刷新。
- [x] 贴底滚动、上翻后恢复阅读位置和「New content」按钮（§11.5）。
- [x] `ToolGroup` 摘要文案（`Ran N commands · M failed` / `Running…`）、`ReasoningBlock` 折叠、turn 结束汇总行。
- [x] 队列条、撤回、`giveBack` 回填、`Esc` 停止和快捷键表。支持粘贴、拖放和重发图片。
- [x] 会话侧栏按 cwd 分组，支持搜索、切换、删除，标题取首条消息前 60 字。
- [x] 深色、浅色和跟随系统的主题，`aria-live` 和发送后输入框焦点恢复。
- [x] `changes` 面板支持逐文件 diff、分栏、换行和撤销。
- [x] **DoD**：§14.2 的 `lib/pacer`、`lib/stream`、UI 组件测试及 E2E 刷新一致性用例全部通过。

本地通过 lint、生产构建、类型检查、165 项测试和 Playwright Chromium 冒烟测试。
浏览器覆盖流式输出期间刷新、断线重连、上翻后刷新、排队请求返回前中断、带图草稿回填与重发。
测试使用临时目录、回环 HTTP 和 FakeProvider，未调用真实模型。

## M6 — 可选增强（v1.8 选定的三项已完成）
- [x] 桌面壳（Electron）支持后台启动、READY 校验、空闲时重连、受限的 preload 接口、内存草稿与原生窗口/Dock 图标（§11.1）。图标源为 `icon.svg`，运行时使用同目录的 PNG 资源。
- [x] 后台服务支持 `--background` 启动、`server.json` 复用和空闲退出（§4.2）。
- [x] `bun run eval` 运行 10 项离线任务，逐项报告结果并汇总通过率、步数、费用和耗时（§14.3）。

分支/rewind、MCP 和 `/compact` 手动命令未纳入 v1.8。

## M7 — Windows 桌面客户端（v1.12）
- [x] 修复 Windows 运行时：私有文件读取不依赖 POSIX mode/uid（拒绝符号链接）、临时目录使用 `os.tmpdir()`、
  Git 根与路径比较按平台规范化、锁与进程存活检测兼容 Windows。
- [x] `bash` 工具在 Windows 上发现 Git Bash（含未加入 PATH 的标准安装目录），否则回退 PowerShell 或 cmd；
  超时、中断与清理用 `taskkill /T /F` 终止整棵进程树；上下文块如实报告所用 shell。
- [x] 桌面壳在 Windows 上使用内嵌 Bun 与打包服务，后台进程不弹出控制台窗口，设置 AppUserModelID，
  重启/彻底退出时终止服务进程树；关闭窗口隐藏到系统托盘，服务继续运行。
- [x] `bun run package:win` 产出可独立运行的 `release/AgentShell-win32-x64/AgentShell.exe` 与 zip，
  不依赖开发目录或系统 Bun；桌面冒烟测试在 Windows 上通过。
- [x] Windows 下 `bun run lint`、`bun run typecheck`、`bun test` 全绿，CI 增加 `windows-latest`。

本地通过 lint、生产构建、类型检查、171 项测试和 Playwright Chromium、Electron 冒烟测试。
桌面端验证了目录选择、发送期间切换会话、版本变化后等待空闲、连续两次探测失败后换端口恢复会话与草稿。
重连没有重复发送消息，关闭窗口后后台服务仍可用。
临时 home 下验证了 IPv4、IPv6 和 localhost 并发启动复用。断开 SSE 后任务继续完成，复用和重启均可回放。
用加速时钟验证了 30 分钟空闲退出和会话锁释放。离线评测通过 10/10，平均 3.0 步，费用为零。
注入准备错误和断言错误后，报告仍包含全部 10 项，进程以 1 退出。全程未调用真实模型。

## M8 — macOS 桌面客户端（v1.14）
- [x] 两个平台共用资源构建和打包冒烟，保持 Windows 产物和开发态启动方式不变。
- [x] macOS 生成应用、ZIP 和 DMG，验证嵌套签名、内嵌 Bun 与磁盘映像。CI 在现有 macOS、Windows 构建机增加打包步骤。
- [x] Apple Silicon 本地通过独立应用、ZIP 解压及 DMG 复制后的离线冒烟测试。
- [x] 区分本地签名和显式公证流程。公开发布前须另在对应架构验证 Developer ID、公证和 Gatekeeper。

本地 arm64 构建通过 lint、类型检查、201 项测试、10 项离线评测及 Chromium 和 Electron 冒烟测试。
ZIP 和 DMG 中的应用均在含中文和空格的临时目录运行，确认服务使用包内的 Bun 和服务端入口。
本次使用 ad-hoc 签名。公证接受、拒绝及系统评估失败的分支只用离线替身验证，未向 Apple 提交。
Intel Mac 和 Windows 打包步骤尚待对应平台实测。

以下 v1.15–v1.23 于 2027-01-01 按 Spec 顶部的版本说明与提交记录回填。当时的本地验证记录没有写入本文件，
这里不复述；只有 v1.23 的提交信息保存了验证结果。

## v1.15 — Bot 合集侧栏与新建入口（2026-12-31）
- [x] 侧栏按 Bot 折叠、计数和搜索未归档对话，项目仍按目录分组（§11.1、§11.6）。
- [x] 「新建 Bot 对话」和「新建项目」共用欢迎页与首条消息发送流程，支持直接在已有项目目录中新建对话；未选择项目时沿用当前 Bot。
- 会话协议、数据格式和默认值不变。提交：`16db798`、`132e485`。

## v1.16 — Bot 人格设定（2026-12-31）
- [x] 欢迎页和 Bot 对话可编辑角色定位、表达风格和行为偏好；同名 Bot 的所有对话从下一轮起共用设置（§7.5、§9.6）。
- [x] 显式项目和未设定人格的 Bot 沿用原提示；工具、事件和 HTTP 路径不变。提交：`ee3af28`。

## v1.17 — 人格设置页（2026-12-31）
- [x] 「设置」新增独立的「Bot 人格设定」页，支持选择 Bot，与欢迎页和对话框共用编辑表单及保存流程（§11.1）。
- 只新增前端页面，沿用 §9.6 的存储和接口。提交：`12085a6`。

## v1.18 — MCP 工具与 Skill（2026-12-31）
- [x] 合并 MCP 工具与 Skill 管理：Agent、Web 会话和 CLI 按轮加载已启用的 MCP 服务与导入的 SKILL.md，复用已有审批、工具事件和结果截断逻辑（§8.1、§9.7）。
- [x] ask 模式下 MCP 工具逐次确认；本地 API 暴露私有扩展设置与连接测试。提交：`655fdfe`，`9f14517` 合并。

## v1.19 — 扩展管理界面与密钥保护（2027-01-01）
- [x] 设置页接入扩展管理界面，支持 MCP 服务与 SKILL.md 的新建、编辑、启停、删除、连接测试和导入编辑（§11.1）。提交：`7362fda`。
- [x] 已保存的密钥对所有服务（包括内置服务）生效；修改源（协议、主机或端口）前须先移除密钥，否则 `PUT /api/settings` 返回 409（§9.6）。提交：`5bf8d83`，`3120bad` 合并。

## v1.20 — 桌面客户端自动升级（2027-01-01）
- [x] 独立客户端从本仓库的 GitHub Releases 获取稳定版 ZIP，后台下载校验，用户确认且服务空闲后重启升级；复用既有平台包（§11.1）。
- Web、CLI、本地服务的接口与事件不变。提交：`5d72582`。

## v1.21 — 项目与线程（2027-01-01）
- [x] 项目有独立的名称、ID 和固定工作目录，可以先创建项目再开启线程；项目内的每个线程沿用一个会话（§6.2、§9.8、§11.6）。
- [x] 旧项目会话自动关联；支持重命名、归档、恢复线程以及移除空项目。提交：`b8f260b`，评审修复 `f1960fc`，`20e2f53` 合并。

## v1.22 — 联网搜索（2027-01-01）
- [x] 设置里可为 Tavily 和 Exa 分别提供密钥，选择一项启用 `web_search` 或关闭搜索；Web、桌面端和 CLI 共用设置，默认关闭（§8.2、§9.9）。
- [x] 环境变量生效时仍可保存、替换或移除本地密钥，但以环境变量为准。提交：`59635bb`、`e0fd297`。

## v1.23 — Magpie 网关与路由组（2027-01-01）
- [x] 新增内置 `magpie` 模型服务商：自动发现本机 Magpie 网关并读取 `/v1/models` 的模型与路由组，以 `magpie/<id>` 使用；请求携带 `X-Magpie-Session`，不跟随重定向（§7.1）。
- [x] 新增设置状态、目录刷新与路由查询接口，设置页 Magpie 区块与会话界面的路由组实际模型显示（§9.10、§11.6）；不改变既有工具名、事件 type 与接口路径。

验证（提交 `3702e23` 记录）：`bun run lint`、`bun run typecheck`、`bun run build`、`bun run coverage` 全部通过（293 项测试，四道分层门禁全绿），
含发现、凭据、请求头、目录刷新与路由轮询的离线 agent、server 与 DOM 测试。

## v1.24 — 取消单文件行数上限（2027-01-01）
- [x] 移除 Spec §17「文件 ≤ 600 行；超过就拆」的编码约定。该上限从未由 `biome.json` 或 CI 强制，仓库内已有 5 个文件超过：`desktop/main.ts`、`desktop/update.ts`、`src/shared/protocol.ts`、`Extensions.tsx`、`messages.ts`。
- 仅改文档：不改代码，接口、事件、工具名与路径不变。
- 发布：`package.json` 的 `version` 对齐为 `1.24.0`，首个 GitHub Release `v1.24.0` 提供 `AgentShell-1.24.0-mac-arm64.zip` 与 `.dmg`（本地 ad-hoc 签名，未公证）。

## v1.25 — 侧栏更新入口（2027-01-01）
- [x] 桌面端下载并校验更新后，侧栏页脚右下角显示「更新到 X.Y.Z」/「Update to X.Y.Z」按钮；点击经主进程复用原有的重启确认、服务空闲与安装位置检查；暂缓后按钮保留，没有可用更新、Web 模式或更新被禁用时不显示（§11.1）。
- [x] 新增 `get-update` / `install-update` IPC 与 preload 的 `onUpdate` / `installUpdate`；渲染进程只接收版本号，归档路径、大小和哈希留在主进程。
- [x] 覆盖率门禁的 `desktop/` 层只在 macOS 与 Windows 上检查，Linux 跳过并打印原因（§14.4）：更新归档解压仅支持这两个平台，Linux 上真实解压测试提前返回使该层天然低于阈值；阈值本身不变。CI 的 `check` job 增加 25 分钟超时。
- 发布：`package.json` 的 `version` 升为 `1.25.0`，GitHub Release `v1.25.0` 提供 `AgentShell-1.25.0-mac-arm64.zip` 与 `.dmg`（本地 ad-hoc 签名，未公证）。

本地通过 lint、类型检查、构建和 296 项测试（新增 `tests/ui/update-button.test.tsx` 覆盖无桥接/无更新隐藏、语言切换、异常载荷、点击安装与取消订阅）。
macOS arm64 打包产物通过打包冒烟；离线注入假 Release 与假对话框验证了主进程广播、侧栏按钮显示、点击后弹出重启确认，以及选择「稍后」后按钮保留。

## v1.26 — 取消引擎步数上限（2027-01-02）
- [x] `runTurn` 不再有 `MAX_STEPS`（原 50 步）：模型持续调用工具就一直执行，直到它不再调用工具（`done`）、用户中断（`interrupted`）或出错（`error`）；`RunTurnInput.deps.maxSteps` 与 `closeOpenToolCalls` 的 `step_limit` 分支一并移除（§7.2、§15）。
- [x] `turn_end.status` 的 `max_steps` 与 tool_result 的 `step_limit` 仍留在协议与界面文案里，只为回放旧会话与旧 journal；引擎不再产生。工具名、事件 type 与接口路径不变。
- [x] 测试改为断言无上限：`tests/agent/loop.test.ts` 连续 60 步工具调用后以 `done` 结束，`tests/server/controller.test.ts` 用 55 步的 turn 验证单轮完成且迟到的 steer 在 `done` 之后起新 turn。
- 发布：与 v1.27 一同发布为 `v1.27.0`（见下）。

本地通过 lint、类型检查与 303 项测试。

## v1.27 — turn 费用上限（2027-01-02）
- [x] `runTurn` 新增宿主钩子 `deps.shouldStop(stats)`：每个 step 的模型调用前询问一次，返回非空原因就以 `error` 结束本 turn，先发 `error` 事件（`code:'stopped'`，message 即原因）；检查在取走 steer 之前，未消费的 steer 按 §7.3 的 `error` 规则留队（§7.2）。
- [x] `config.json` 的可选 `maxCostUsd` 由此生效：它是**单个 turn** 的费用上限（含压缩摘要调用），达到或超过就在下一次模型调用前停下，下一个 turn 从 0 重新计数；只从配置文件读取，不经设置接口回显，缺省不设（§7.4、§9.6）。
- [x] 引擎仍不设步数上限，`turn_end.status` 的取值、工具名、事件 type 与接口路径均不变。
- 测试：`loop.test.ts` 断言 `shouldStop` 停在第二次模型调用前、错误码与统计快照；`controller.test.ts` 断言 `maxCostUsd` 停在本 turn 且下一个 turn 重新计数；`config.test.ts` 断言 `maxCostUsd` 只接受正有限数。
- 发布：`package.json` 的 `version` 升为 `1.27.0`，GitHub Release `v1.27.0` 提供 `AgentShell-1.27.0-mac-arm64.zip` 与 `.dmg`（本地 ad-hoc 签名，未公证）；同时带上尚未发布的 v1.26（取消引擎步数上限）。

本地通过 lint、类型检查与 306 项测试。


## v1.28 — 长期记忆（2027-01-02）
- [x] 新增 `memory` 工具与 `$AGENTSHELL_HOME/memory/` 笔记：`global`、`bots/<bot>`、`projects/<projectId>` 三个作用域，纯文本 Markdown、一行一条；路径由主机按作用域固定拼出，模型不提供路径，作用域值先过 `botNameSchema` / `projectIdSchema`（§8.3、§6.1）。
- [x] 每轮开始时把非空作用域以 `<memory>` 块追加在 context 的 `</agents-md>` 之后；没有笔记时该块不出现，`prompt.test.ts` 快照不变（§7.5）。
- [x] `add` 按行拆条并去重，单条 ≤ 500 字符、单作用域 ≤ 6000 字符；`remove` 只在文本完全一致时删除；写入前做凭据脱敏检查；`ask` 模式逐次审批且不能记住授权（`requiresFreshApproval`）（§8.3、§12.3）。
- [x] 引擎只增加可选 `deps.memory`（`{ bot?, projectId? }`），控制器为每个会话追加 `memory` 工具；六个内置工具、事件 type 与接口路径不变。
- 测试：新增 `tests/agent/memory.test.ts`（作用域映射与非法 ID、去重与精确删除、单条与总量上限、凭据拒绝、截断注入、跨作用域隔离、逐次审批）与 `tests/server/memory.test.ts`（Bot 会话写入后同一 Bot 的下一会话注入、异名 Bot 不可见）。

- 发布：`package.json` 的 `version` 升为 `1.28.0`，GitHub Release `v1.28.0` 提供 `AgentShell-1.28.0-mac-arm64.zip` 与 `.dmg`（本地 ad-hoc 签名，未公证）。

本地通过 lint、类型检查、314 项测试与覆盖率门禁（`src/agent` 90.36%、`src/server` 96.67%）。
