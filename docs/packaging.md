# AgentShell 桌面客户端打包方案（Windows / macOS）

本文只讲**打包与分发**；协议、接口、桌面运行行为以 [Spec.md](../Spec.md) 为准。两个平台共用同一套桌面程序、资源构建脚本和离线冒烟测试。

| 项目 | Windows | macOS |
| --- | --- | --- |
| 状态 | **已实现并验证** | **已实现，已验证 Apple Silicon 本地构建** |
| 入口命令 | `bun run package:win` | `bun run package:mac` |
| 构建主机 | Windows 10/11 + Bun | macOS + Xcode Command Line Tools + Bun |
| 产物 | `AgentShell-win32-x64/` 目录 + zip | `AgentShell.app` + dmg + zip |
| 内嵌服务端运行时 | `resources/runtime/bun.exe` | `Contents/Resources/runtime/bun` |
| 架构 | win32-x64（Electron/Bun 均为 x64） | arm64、x64 分别构建（可选后续做 universal） |
| 签名 | 可选 Authenticode（`signtool`）；当前构建未签名 | 默认 ad-hoc；公开分发需 Developer ID、hardened runtime 和公证 |
| 停止服务 | `taskkill /PID <pid> /T /F` | `SIGTERM`，3 秒后 `SIGKILL` |
| 构建脚本 | `scripts/package-windows.ts` | `scripts/package-macos.ts` |

---

## 0. 两个平台共用的设计

### 0.1 打包后的资源布局

桌面主进程 `desktop/main.ts` 在 `app.isPackaged === true` 时只认 `process.resourcesPath`，不再读仓库目录、`node_modules` 或全局 Bun：

```
<安装位置>/resources/                 macOS: AgentShell.app/Contents/Resources/
├── icon.icns                         仅 macOS，供主应用的 Info.plist 引用
├── app/
│   ├── package.json                  { type: "module", main: "main.js", version }
│   ├── main.js                       Bun.build 打包后的桌面主进程（electron 外部化，update.ts、zod、TS 辅助模块内联）
│   ├── preload.cjs                   受限 preload（原 desktop/preload.js）
│   ├── icon.png                      BrowserWindow / Dock / Tray 运行时图标
│   └── icon.ico                      仅 Windows，写入 exe 的图标
├── server/
│   ├── main.js                       Bun.build 打包后的 src/server/main.ts（含 ai SDK、zod 等全部依赖）
│   └── install.js                    Bun.build 打包后的 desktop/install.ts，由内嵌 Bun 单独运行
├── web/
│   └── ...                           vite build 的 dist/ 全部文件
└── runtime/
    └── bun.exe / bun                 Bun 运行时（Windows 带 .exe，macOS 无后缀且 chmod +x）
```

对应 `desktop/main.ts` 中的路径：

- `entry = resources/server/main.js`
- `staticDir = resources/web`，启动服务时强制注入 `AGENTSHELL_STATIC_DIR`，不信任外部值
- `bunExecutable = resources/runtime/bun(.exe)`；服务由它执行 `server/main.js --background`
- `appDir = resources/app`，preload 用 `resources/app/preload.cjs`，图标用 `resources/app/icon.png`
- 更新安装助手为 `resources/server/install.js`，由 `resources/runtime/bun(.exe)` 执行，替换安装目录并启动新版
- 后台服务入口 `src/server/daemon.ts` 用 `process.argv[1]` 重新启动自己，因此开发态的 `main.ts` 与打包后的 `main.js` 都能工作
- 刻意**不使用 asar**：当前 `main.js` 直接从 `resources/app/` 取 preload 和图标。若以后启用 asar，需要把这两处改为基于 `app.getAppPath()` 的解析，并同步更新 Windows/macOS 两个打包脚本与冒烟测试。

### 0.2 两平台都要遵守的约束

- 打包后的服务只监听 `127.0.0.1`，token 由桌面壳经 READY 行接收，不写日志。
- 不把 token、草稿、API key 写进打包产物或 `desktop-state.json`。
- 桌面冒烟测试必须使用临时 `AGENTSHELL_HOME` 和临时 Electron 用户目录，绝不碰真实的 `~/.agentshell`。
- 版本号统一取 `package.json` 的 `version`。归档文件名使用 `AgentShell-<version>-<platform>-<arch>`。
- 两平台共用 `scripts/package-desktop.ts` 检查 Electron 并构建资源。构建产物留在 `release/`，不提交到 Git。

---

## 1. Windows 打包方案（已实现）

### 1.1 前置条件

- Windows 10/11 x64 构建机
- Bun >= 1.5（`bun install` 后可用）
- 首次构建时 `node_modules/electron/dist/electron.exe` 不存在也可以：`scripts/package-windows.ts` 会调用 `node_modules/electron/install.js` 下载 Electron 运行时
- 打包工具只出现在 devDependencies：`rcedit`（写 exe 图标/版本资源）、`png-to-ico`（由 `desktop/icon.png` 生成多尺寸 `.ico`）

### 1.2 命令与产物

```powershell
bun install
bun run package:win          # = bun run build && bun run scripts/package-windows.ts
bun run smoke:desktop:win    # 打包后冒烟（可选：AGENTSHELL_PACKAGE_DIR 指向解压目录）
```

产物：

```
release/
├── AgentShell-win32-x64/
│   ├── AgentShell.exe        重命名并写入图标/版本资源的 Electron 主程序
│   ├── README.txt            使用说明（含 SmartScreen / Git 可选说明）
│   ├── resources/
│   │   ├── app/{package.json, main.js, preload.cjs, icon.png, icon.ico}
│   │   ├── server/main.js
│   │   ├── web/               dist/
│   │   └── runtime/bun.exe
│   └── ...                   Electron 自带 DLL、locales、resources.pak 等
└── AgentShell-0.1.0-win32-x64.zip
```

zip 用系统自带 `C:\Windows\System32\tar.exe -a -c -f ...` 生成（bsdtar 支持 zip），不引入压缩依赖。

### 1.3 `scripts/package-windows.ts` 流程

1. 检查在 Windows 上运行、`dist/index.html` 存在；必要时触发 Electron 二进制安装。
2. 清理旧的 `release/AgentShell-win32-x64/`。若目录被正在运行的 `AgentShell.exe` 占用，脚本会明确提示先关闭它再重试。
3. 复制 `node_modules/electron/dist` 到输出目录；删除 `resources/default_app.asar`；把 `electron.exe` 改名为 `AgentShell.exe`。
4. 把 `dist/` 复制到 `resources/web/`。
5. `Bun.build` 打包两个入口：
   - `src/server/main.ts` → `resources/server/main.js`，`target: 'bun'`
   - `desktop/main.ts` → `resources/app/main.js`，`target: 'node'`、`format: 'esm'`、`external: ['electron']`
6. 写 `resources/app/package.json`（`type: module, main: main.js`），复制 `preload.js → preload.cjs`、`icon.png`。
7. `png-to-ico` 生成 `icon.ico`；`rcedit` 写入 exe 图标、FileVersion/ProductVersion、ProductName、FileDescription 等资源管理器可见信息。
8. 复制当前 Bun 可执行文件（`process.execPath`）到 `resources/runtime/bun.exe`。
9. 写 `README.txt`，用 bsdtar 生成 zip，并打印 exe 路径和 zip 大小。

### 1.4 Windows 运行时行为（已配套实现）

- 后台服务由 `resources/runtime/bun.exe` 启动，不依赖系统 PATH 中的 Bun。
- 启动后台服务时 `execFile(..., { windowsHide: true })`，`Bun.spawn` 后台子进程也带 `windowsHide`，不会闪控制台窗口。
- 退出/重启服务使用 `taskkill /PID <pid> /T /F`，连同服务启动的工具子进程一起清理。
- 关闭窗口只隐藏到系统托盘，服务继续运行；`Quit AgentShell` 退出桌面壳但保留服务；`Quit AgentShell Completely` 先停服务再退出。
- `app.setAppUserModelId('com.agentshell.desktop')`，使 Windows 通知和任务栏分组正常；菜单为 Windows 提供显式“最大化/还原”（`zoom` role 仅 macOS 有效）。
- 桌面客户端运行时可选依赖：
  - Git for Windows：提供 Git Bash（`bash` 工具优先使用）与 `git`（checkpoint / diff / undo）。未加入 PATH 的标准安装目录也会被发现。
  - 没有 Git Bash 时 `bash` 工具回退到 Windows PowerShell，再回退到 `cmd`；超时/中断用 `taskkill /T /F` 或 MSYS 进程组清理。`AGENTSHELL_SHELL` 可强制指定 shell，`AGENTSHELL_GIT` 可指定或禁用 `git`（见 README）。
  - 没有 `git` 时快照功能禁用，会话仍可使用，并在日志中说明原因。

### 1.5 验证

- `bun run lint`、`bun run typecheck`、`bun test`（Windows 上 197 项通过）。
- `bun run smoke:desktop`：开发态 Electron 全流程（目录选择、关闭到托盘、草稿、版本变化等空闲重连、连续两次探测失败后换端口恢复、关闭后服务存活）。
- `bun run smoke:desktop:win`：
  - 检查资源齐全；
  - 用临时 home/userData 启动 `AgentShell.exe`，验证内嵌 Bun 与 `resources/server/main.js` 进程命令行；
  - 本地回环 Anthropic 兼容流驱动一次完整回合：UI 发送 → 模型请求工具 → `bash` 执行 `echo packaged-shell-ok` → 最终文本；
  - 验证静态资源（`/`、`/settings` 回退、`no-store`）、关闭窗口后服务仍在、普通退出保留服务、重开复用同一服务进程、`Quit AgentShell Completely` 停掉服务；
  - 已额外验证：把 zip 解压到带空格和中文的路径后同样通过。

### 1.6 Windows 公开发布补充（当前未做）

当前 exe 未签名，首次运行可能触发 SmartScreen。正式对外分发时在**生成 zip 之前**追加 Authenticode 签名步骤：

```powershell
signtool sign /fd SHA256 /td SHA256 /tr http://timestamp.digicert.com /f cert.pfx /p <password> `
  release\AgentShell-win32-x64\AgentShell.exe
```

签名会改变 exe 内容，所以顺序必须是：`rcedit` → `signtool` → zip。若需要开始菜单/卸载器，可在同一脚本后用 NSIS/electron-builder 生成安装器，但当前便携目录 + zip 是主方案。

### 1.7 CI

- 现有 `windows-latest` 在 lint → build → typecheck → coverage → 浏览器冒烟后运行 `bun run smoke:desktop`，
  再复用本次 SPA 构建运行 `scripts/package-windows.ts`，并用产物运行 `bun run smoke:desktop:win`。
- GitHub 托管的 Windows runner 提供交互式桌面会话，桌面 GUI 冒烟可以直接运行；本地发布前仍按 §5 清单复验。
- 发布流水线（tag 触发）增加 Windows job：`bun run package:win` → 可选 `signtool` → 上传 zip。

---

## 2. macOS 独立客户端

### 2.1 本地构建

在安装了 Bun、Xcode Command Line Tools 的 Mac 上运行以下命令。首次安装 Electron 可能需要下载运行时。

```bash
bun install
bun run package:mac
bun run smoke:desktop:mac
```

构建取当前 Bun 的架构。Apple Silicon 使用 `arm64`，Intel 使用 `x64`。
脚本用 `lipo` 检查 Electron 与 Bun 是否包含目标架构。若不匹配，请用同一架构安装依赖并构建。
最低 macOS 版本沿用 Electron 自带的 `LSMinimumSystemVersion`。

```
release/
├── AgentShell-0.1.0-mac-arm64/
│   └── AgentShell.app/
│       └── Contents/
│           ├── Info.plist
│           ├── MacOS/AgentShell
│           ├── Frameworks/           Electron Framework、AgentShell Helper 等
│           └── Resources/            见 §0.1
├── AgentShell-0.1.0-mac-arm64.zip
└── AgentShell-0.1.0-mac-arm64.dmg
```

默认的 ad-hoc 签名用于本机测试。这个命令不会提交 Apple 公证，产物不能直接用作公开发行包。
可直接打开生成的 `AgentShell.app`，或打开 DMG，将应用拖到 Applications。
普通退出会保留后台服务。替换正在使用的版本前，可从菜单选择「彻底退出 AgentShell」。

### 2.2 构建与校验

1. `package:mac` 先运行 Vite 构建。打包脚本在 `release/` 下的独立临时目录中工作。
   `ditto` 保留 Electron Framework 的相对符号链接。主程序和各 Helper 的文件名、标识、版本写入各自的 Info.plist。
   主应用 ID 为 `com.agentshell.desktop`。脚本移除示例应用及其完整性记录。
2. 复制 SPA 和内嵌 Bun，打包服务与桌面入口。`sips` 和 `iconutil` 从 `desktop/icon.png` 生成多尺寸图标。
   Electron 和 Chromium 的许可文件保留在 Resources 目录。
3. 从内到外签名。Bun、Electron Helper 与主应用共用 `desktop/entitlements.mac.plist` 的 JIT 权限。
   动态库、框架内部程序和各框架单独签名。`codesign --verify --deep --strict` 检查应用，
   另行检查内嵌 Bun 签名并执行 `bun --version` 比对版本。
4. 用 `ditto` 创建 ZIP，保留顶层 AgentShell.app。DMG 另含指向 `/Applications` 的快捷方式。
   优先用 `diskutil image create from`，旧构建机回退到 `hdiutil create`。磁盘映像通过
   `hdiutil verify` 后，才替换同版本、同架构的构建产物。

### 2.3 公开分发

此步骤会把包含应用的 ZIP 和 DMG **发送给 Apple**。公开分发前需在构建机安装 Developer ID Application 证书，
并用 `xcrun notarytool store-credentials` 将公证凭据存入钥匙串。只传身份名称和钥匙串配置名。
请勿将证书、私钥或密码写进仓库、脚本或构建日志。

```bash
bun run package:mac --notarize "$IDENTITY" "$KEYCHAIN_PROFILE"
```

`IDENTITY` 是以 `Developer ID Application: ` 开头的完整签名身份名称。
`KEYCHAIN_PROFILE` 是上述钥匙串配置名。显式指定此模式时，脚本会完成以下步骤。

1. 为嵌套代码和应用启用 hardened runtime 和时间戳，使用指定的身份签名。
2. 将临时 ZIP 提交公证并等待 `Accepted`。对应用运行 `stapler staple`、`stapler validate` 及
   `spctl --assess --type execute`，再从已装订的应用生成最终 ZIP。
3. 创建并签名 DMG，单独提交公证，装订并验证，通过 `spctl` 检查磁盘映像。

失败时命令以非零状态退出，不会自动改用 ad-hoc 签名。不要将之前留下的同名本地包当作发布产物。
这条命令不创建 GitHub Release。当前本地只验收了 ad-hoc 构建，正式签名与公证仍需在发行环境实测。

### 2.4 验证范围

`bun run smoke:desktop:mac` 在临时 home 和临时 Electron 用户目录中启动打包应用，限制 PATH 到系统目录。
它检查应用和内嵌 Bun 签名、静态资源、实际服务进程路径、离线模型与 shell 工具回合、隐藏窗口、退出后复用和彻底退出。
可用以下命令复验 ZIP 解压目录或从 DMG 复制出的应用。变量指向包含 `AgentShell.app` 的目录。

```bash
AGENTSHELL_PACKAGE_DIR="/path/to/extracted folder" bun run smoke:desktop:mac
```

Apple Silicon 上已通过直接启动、ZIP 解压和从 DMG 复制到临时目录后的测试，覆盖含空格及中文的路径。
CI 复用现有的 `macos-26-intel`，在测试后运行 `scripts/package-macos.ts` 并用本地签名产物运行
`smoke:desktop:mac`；开发态桌面冒烟也在同一 runner 上运行。Developer ID 签名与公证留给发行构建机。

---

## 3. 关键差异对照

| 关注点 | Windows | macOS |
| --- | --- | --- |
| 外壳获取 | `node_modules/electron/dist` 直接复制并改名 | 用 `ditto` 复制 `Electron.app`，重写 Info.plist 与 Helper |
| Bun 运行时文件名 | `resources/runtime/bun.exe` | `resources/runtime/bun`（chmod 755） |
| 图标 | `png-to-ico` 生成 `.ico`，`rcedit` 写入 exe | `iconutil` 生成 `.icns`，plist/icon 写入 `.app` 包 |
| 版本/元数据 | exe VersionInfo（rcedit） | `Info.plist` 的 `CFBundleShortVersionString` / `CFBundleVersion` |
| 架构 | x64（当前） | arm64 / x64 分开构建；universal 需要双 Bun 运行时，后置 |
| 进程清理 | `taskkill /PID /T /F`；Git Bash 用 MSYS `kill -<pgid>` | `SIGTERM` 等待 3 秒，随后 `SIGKILL` |
| 关闭窗口 | 隐藏到系统托盘 | 隐藏到 Dock/托盘，`activate` 恢复 |
| 签发 | 可选 Authenticode `signtool` | 本地 ad-hoc；公开分发用 Developer ID、hardened runtime、公证与装订 |
| 分发 | 便携目录 + zip | `.app` + DMG + zip |
| 构建机 | Windows | macOS（公开分发需签名和公证） |

## 4. 桌面客户端自动更新

打包后的 macOS（arm64/x64）和 Windows（x64）客户端在启动后及每 6 小时检查一次
`Neonity2020/agentshell` 的 GitHub 最新正式 Release（Spec §11.1）。应用菜单、Windows 文件菜单和托盘提供
「检查更新」。开发态、测试（`NODE_ENV=test`）或 `AGENTSHELL_DISABLE_UPDATES=1` 时关闭。

发布新版本时：

1. 将 `package.json` 的 `version` 更新为 `X.Y.Z`，在对应平台分别执行 `package:mac` / `package:win`。
2. 创建正式 GitHub Release，标签为 `vX.Y.Z` 或 `X.Y.Z`（不能是 draft 或 prerelease）。
3. 上传现有命名的 ZIP：`AgentShell-X.Y.Z-mac-arm64.zip`、`AgentShell-X.Y.Z-mac-x64.zip`、
   `AgentShell-X.Y.Z-win32-x64.zip`。GitHub Release API 必须为该资源返回 `sha256:...` 的 `digest`，
   没有摘要的资源会被客户端拒绝。
4. 如需公开分发 macOS 包，先按 §2.3 完成 Developer ID 签名与公证再上传。

客户端只接受高于当前版本且匹配当前平台/架构的资源，下载到用户数据目录的 `updates/` 并在后台校验大小和
SHA-256；校验通过后以当前语言询问，默认「稍后」。用户选择「重启并升级」后才解包到安装目录旁的临时目录、
校验应用布局与版本、复查本地服务空闲，再由内嵌 Bun 运行 `server/install.js` 等待旧进程退出、重命名替换并启动
新版；启动失败时恢复旧安装。普通退出不会安装更新，也不会保存内存中的草稿。

离线验证见 `tests/ui/desktop-update.test.ts` 与 `tests/ui/desktop-install.test.ts`；打包冒烟测试通过
`AGENTSHELL_DISABLE_UPDATES=1` 禁止访问在线更新源。

---

## 5. 发布前验收清单

**Windows**

- [ ] `bun run lint && bun run typecheck && bun test`
- [ ] `bun run smoke:desktop`
- [ ] `bun run package:win`
- [ ] `bun run smoke:desktop:win`（并在解压 zip 后重跑一次）
- [ ] （公开分发）`signtool verify /pa /v AgentShell.exe` 与 SmartScreen 检查

**macOS**

- [ ] 在对应架构 runner 上 `bun run lint && bun run typecheck && bun test`
- [ ] `bun run package:mac` 产出 `AgentShell.app`，检查 `Contents/Resources/{app,server,web,runtime}` 布局
- [ ] 打包冒烟：临时 home/userData 启动，完成一次离线工具回合，关闭/重开/彻底退出均符合 Spec
- [ ] `codesign --verify --deep --strict --verbose=2 AgentShell.app`
- [ ] `notarytool submit --wait` 成功，`stapler validate` 通过
- [ ] `spctl -a -vvv` 对 `.app` 与 `.dmg` 均 accepted
- [ ] 在未安装 Bun 的干净 Intel/Apple Silicon Mac 上验证 DMG 安装、首次启动、UI 与工具回合
