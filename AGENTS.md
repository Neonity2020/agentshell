# AGENTS.md

- 先读 Spec.md；接口、事件名、文件布局以它为准，改动先改 Spec。
- 命令：`bun install`；`bun run dev`（API 服务 + Vite 一起启动，打印要打开的 URL；也可分开跑 `bun run dev:api` 和 `bun run dev:web`）；`bun test`；`bun run typecheck`；`bun run lint`（biome）；生产是 `bun run build && bun run start`。
- 进程模型：一个 Bun 进程（`src/server/main.ts`）掌管监听、token、READY 行和 `server.json`，同时服务 `dist/` 里的 SPA 和 `/api/*`。Vite 只在开发时代理 `/api`，生产不运行 Vite。agent 和控制器的状态必须放在不会被 HMR 重新加载的模块里（它们只在 Bun 进程中）。
- 分层约束：`src/agent` 不 import react/@tanstack/server；`src/shared/protocol.ts` 是唯一协议来源；`src/lib/reducer.ts` 必须是纯函数。
- 所有外部输入（HTTP body、工具参数、配置）用 zod 校验；任何 `as` 强转要在注释里说明理由。
- 行宽 120；注释只写「为什么」，不写「做什么」；不加未要求的依赖。
- 测试不访问网络、不调真实模型；测试里把 `AGENTSHELL_HOME` 指到临时目录，永远不要碰真实的 `~/.agentshell`。
- 每次提交只包含一件事；提交信息用祈使句（"Add SSE replay buffer"）。
- 不要修改 §8 的工具名、§9.3 的事件 type、§9.4 的路径。
- 不把 token、ticket、API key 写进日志、journal、测试夹具。READY 行是唯一有意的例外：它就是 token 交给浏览器的方式。
