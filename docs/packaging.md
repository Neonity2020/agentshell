# AgentShell 桌面客户端打包方案（Windows / macOS）

本文只讲**打包与分发**；协议、接口、桌面运行行为以 [Spec.md](../Spec.md) 为准。两个平台共用同一套桌面程序和三块资源，只是外壳（Electron 可执行文件/应用包）与签名体系不同。

| 项目 | Windows | macOS |
| --- | --- | --- |
| 状态 | **已实现并验证** | **方案已定，待在 macOS 构建机实现** |
| 入口命令 | `bun run package:win` | `bun run package:mac`（待新增） |
| 构建主机 | Windows 10/11 + Bun | macOS + Xcode Command Line Tools + Bun |
| 产物 | `AgentShell-win32-x64/` 目录 + zip | `AgentShell.app` + dmg + zip |
| 内嵌服务端运行时 | `resources/runtime/bun.exe` | `Contents/Resources/runtime/bun` |
| 架构 | win32-x64（Electron/Bun 均为 x64） | arm64、x64 分别构建（可选后续做 universal） |
| 签名 | 可选 Authenticode（`signtool`）；当前构建未签名 | Developer ID Application + hardened runtime + 公证（公开发布必需） |
| 停止服务 | `taskkill /PID <pid> /T /F` | `SIGTERM`，3 秒后 `SIGKILL` |
| 构建脚本 | `scripts/package-windows.ts` | `scripts/package-macos.ts`（待新增） |

---

## 0. 两个平台共用的设计

### 0.1 打包后的资源布局

桌面主进程 `desktop/main.js` 在 `app.isPackaged === true` 时只认 `process.resourcesPath`，不再读仓库目录、`node_modules` 或全局 Bun：

```
<安装位置>/resources/                 macOS: AgentShell.app/Contents/Resources/
├── app/
│   ├── package.json                  { type: "module", main: "main.js" }
│   ├── main.js                       Bun.build 打包后的桌面主进程（electron 外部化，zod/TS 辅助模块内联）
│   ├── preload.cjs                   受限 preload（原 desktop/preload.js）
│   ├── icon.png                      BrowserWindow / Dock / Tray 运行时图标
│   └── icon.ico / icon.icns          可执行文件/应用包图标（Windows 为 .ico，macOS 为 .icns）
├── server/
│   └── main.js                       Bun.build 打包后的 src/server/main.ts（含 ai SDK、zod 等全部依赖）
├── web/
│   └── ...                           vite build 的 dist/ 全部文件
└── runtime/
    └── bun.exe / bun                 Bun 运行时（Windows 带 .exe，macOS 无后缀且 chmod +x）
```

对应 `desktop/main.js` 中的路径：

- `entry = resources/server/main.js`
- `staticDir = resources/web`，启动服务时强制注入 `AGENTSHELL_STATIC_DIR`，不信任外部值
- `bunExecutable = resources/runtime/bun(.exe)`；服务由它执行 `server/main.js --background`
- `appDir = resources/app`，preload 用 `resources/app/preload.cjs`，图标用 `resources/app/icon.png`
- 后台服务入口 `src/server/daemon.ts` 用 `process.argv[1]` 重新启动自己，因此开发态的 `main.ts` 与打包后的 `main.js` 都能工作
- 刻意**不使用 asar**：当前 `main.js` 直接从 `resources/app/` 取 preload 和图标。若以后启用 asar，需要把这两处改为基于 `app.getAppPath()` 的解析，并同步更新 Windows/macOS 两个打包脚本与冒烟测试。

### 0.2 两平台都要遵守的约束

- 打包后的服务只监听 `127.0.0.1`，token 由桌面壳经 READY 行接收，不写日志。
- 不把 token、草稿、API key 写进打包产物或 `desktop-state.json`。
- 桌面冒烟测试必须使用临时 `AGENTSHELL_HOME` 和临时 Electron 用户目录，绝不碰真实的 `~/.agentshell`。
- 版本号统一取 `package.json` 的 `version`；产物文件名使用 `AgentShell-<version>-<platform>-<arch>`。
- 服务端、前端、桌面主进程分别在两个平台独立打包（Bun.build + Vite），不提交构建产物；最终安装包作为 CI artifact 或 release asset 上传。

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
   - `desktop/main.js` → `resources/app/main.js`，`target: 'node'`、`format: 'esm'`、`external: ['electron']`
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

### 1.7 CI 建议

- 现有测试 CI 已包含 `windows-latest`（lint → build → typecheck → test）。
- 发布流水线（tag 触发）增加 Windows job：`bun run package:win` → 可选 `signtool` → 上传 zip。桌面 GUI 冒烟依赖交互式桌面会话，建议在自托管 Windows runner 或本地发布前执行；无 GUI 的 CI 只做打包与产物存在性检查。

---

## 2. macOS 打包方案（待实现，在 macOS 构建机执行）

macOS 没有 Windows 那种“绿色目录 exe”，必须产出签名的 `.app` 应用包（再包成 DMG/zip），且签名、公证只能使用 macOS 工具完成。**本仓库当前只有开发态 `bun run desktop`，尚未新增 macOS 打包脚本；以下为落地规格。**

### 2.1 目标与边界

- 分发方式：**Developer ID 分发**（`.dmg` / `.zip`），不面向 Mac App Store。原因是应用会 `spawn` 自带的 Bun 运行时执行本地服务与 shell 工具，App Sandbox / App Store 审核不适合该模型。
- 架构：**arm64 与 x64 分别构建、分别发布**（Apple Silicon 与 Intel 各用匹配的 Electron 和 Bun，避免 Rosetta）。
  - 暂不做 universal：Electron 可以 lipo 成 universal，但 Bun 运行时也是架构相关的；后续若做 universal，应在 `resources/runtime/` 同时放 `bun-arm64` 与 `bun-x64`，由 `desktop/main.js` 按 `process.arch` 选择，两个都签同一 Developer ID。第一版保持简单，分别打包。
- 最低系统版本：跟随 Electron 45 的要求，在 `Info.plist` 写 `LSMinimumSystemVersion`（以 Electron 45 官方最低支持版本为准；该 macOS 方案尚未在真实 macOS 上实测）。
- 产物命名：`AgentShell-<version>-mac-arm64.dmg` / `.zip`、`AgentShell-<version>-mac-x64.dmg` / `.zip`。

### 2.2 `.app` 目标布局

```
release/AgentShell-0.1.0-mac-arm64/
└── AgentShell.app/
    └── Contents/
        ├── Info.plist                 CFBundleIdentifier=com.agentshell.desktop,
        │                              CFBundleExecutable=AgentShell, CFBundleIconFile=icon.icns,
        │                              CFBundleShortVersionString / CFBundleVersion = package.json version
        ├── MacOS/
        │   └── AgentShell              Electron 主可执行文件（由 Electron 改名/重写 helper）
        ├── Frameworks/                 Electron Framework 与 Helper .app（按产品名重命名）
        ├── Resources/
        │   ├── app/
        │   │   ├── package.json       { type: "module", main: "main.js" }
        │   │   ├── main.js             Bun.build 结果，external: ["electron"]
        │   │   ├── preload.cjs
        │   │   ├── icon.png
        │   │   └── icon.icns
        │   ├── server/main.js          Bun.build 结果，target: "bun"
        │   ├── web/                    vite build 的 dist/
        │   └── runtime/
        │       └── bun                 当前架构的 Bun（chmod 755）
        └── _CodeSignature/             codesign 生成
```

`desktop/main.js` 已经按这套布局实现：非 Windows 的打包分支取 `resources/runtime/bun`（无 `.exe`），`stopServerProcess` 走 POSIX `SIGTERM`；`app.dock.setIcon` 使用 `resources/app/icon.png`；`app.isPackaged` 分支与窗口菜单的 macOS 分支（`hiddenInset` 标题栏、`zoom` role、`Cmd+Q` 等）保持现有行为。**只要打包脚本产出上面的目录，主进程代码无需改动。**

### 2.3 前置条件

- macOS 构建机（arm64 产物用 Apple Silicon；x64 产物用 Intel，或使用下载的 x64 Electron 与 `bun-darwin-x64`）
- Xcode Command Line Tools：`codesign`、`xcrun notarytool`、`xcrun stapler`、`hdiutil`、`ditto`、`iconutil`、`sips`、`/usr/libexec/PlistBuddy`
- Bun >= 1.5、仓库依赖（`bun install`）
- 公开发布还需要：Apple Developer Program 账号、`Developer ID Application` 证书（导入构建机 keychain 或 CI secret）、App Store Connect API Key（用于 `notarytool`）
- 建议新增 devDependencies（仅构建期）：`@electron/packager`（生成/重命名 `.app`、Helper、Info.plist、图标）。如果坚持零新增依赖，也可以直接复制 `node_modules/electron/dist/Electron.app` 并手工重命名，但 helper 名称、Info.plist 与签名容易遗漏，推荐前者。

### 2.4 推荐打包流程（`scripts/package-macos.ts` 待新增）

`package.json` 增加：

```json
"package:mac": "bun run build && bun run scripts/package-macos.ts"
```

脚本只在 `process.platform === 'darwin'` 运行，按以下步骤：

1. **校验与清理**：确认 `darwin`、`dist/index.html` 存在；根据 `process.arch`（`arm64` 或 `x64`）生成 `release/AgentShell-<version>-mac-<arch>/`；清理旧目录并给出被占用时的明确错误。
2. **构建两个 bundle**（与 Windows 完全相同的 `Bun.build` 参数）：
   - `src/server/main.ts` → 临时目录 `server/main.js`（`target: 'bun'`）
   - `desktop/main.js` → 临时目录 `app/main.js`（`target: 'node'`、`format: 'esm'`、`external: ['electron']`）
   - 写 `app/package.json`、复制 `desktop/preload.js → app/preload.cjs`、复制 `desktop/icon.png`。
3. **生成 `.icns`**：
   - 用 `sips -z N N desktop/icon.png --out ...` 生成 `icon.iconset/icon_{16,32,128,256,512}x{...}{,@2x}.png`（或直接准备 `desktop/icon.icns` 并提交）；
   - `iconutil -c icns icon.iconset -o app/icon.icns`；把 `icon.icns` 交给打包器设置 `Contents/Resources/icon.icns` 与 `CFBundleIconFile`。
4. **生成 `AgentShell.app` 骨架**：用 `@electron/packager`（或等价脚本）以 `electron` 版本 45.8.3 为源，`platform: 'darwin'`、`arch: 'arm64' | 'x64'`，设置：
   - `appBundleId: 'com.agentshell.desktop'`、`appVersion: <package.json version>`、`appName: 'AgentShell'`
   - `icon: <icon.icns>`
   - **不要启用 asar**（`asar: false`），保持 `Contents/Resources/app/` 目录，与现有 `desktop/main.js` 路径一致
   - `extraResource` 或打包后复制：`server/`、`web/`、`runtime/bun`（`bun` 为 `process.execPath`，复制后 `chmod 0o755`）
   - 把 `app/` 放到 `Contents/Resources/app/`
   - 产物重命名为 `AgentShell.app`，确认 `Contents/MacOS/AgentShell` 可执行、`Info.plist` 中 `CFBundleExecutable` 与之一致。
5. **先自检未签名产物**：用与 `tests/ui/desktop-package.ts` 同构的冒烟测试（临时 `AGENTSHELL_HOME`、临时 `--user-data-dir`，本地回环模型流执行一次 `bash` 工具回合）启动 `AgentShell.app/Contents/MacOS/AgentShell`，验证打包路径、静态资源、关闭到 Dock/托盘、服务复用和彻底退出。
6. **签名**（见 2.5）。
7. **公证、打包 DMG/zip**（见 2.6）。

> 说明：Electron 二进制本身来自 `node_modules/electron`（安装时按当前主机架构下载）。如果要在同一台 Apple Silicon 上产出 x64 包，需要用 `@electron/get` 显式下载 `darwin-x64` 的 Electron zip，同时从 Bun 发布页获取 `bun-darwin-x64`；为避免跨架构特例，**推荐用 arm64 与 x64 两个 CI runner 各自构建原生包**。

### 2.5 签名方案（Developer ID + Hardened Runtime）

公开发布必须签名并开启 Hardened Runtime，否则公证会被拒绝。签名顺序是从内到外，**不要依赖 `--deep` 代替逐个签名**：

1. **Bun 运行时**（`Contents/Resources/runtime/bun`）单独签名，并带 JIT 权限：
   ```bash
   codesign --force --timestamp --options runtime \
     --entitlements desktop/entitlements.bun.plist \
     --sign "$IDENTITY" "AgentShell.app/Contents/Resources/runtime/bun"
   ```
   `desktop/entitlements.bun.plist`（待新增）：
   ```xml
   <key>com.apple.security.cs.allow-jit</key><true/>
   <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
   ```
2. **Electron 嵌套代码**（`Contents/Frameworks` 下的 Helper `.app`、Electron Framework、动态库、crashpad 等），全部用同一 `$IDENTITY`、`--options runtime --timestamp`、应用 entitlements 逐个签名。`desktop/entitlements.mac.plist`（待新增）至少包含 Electron/V8 需要的：
   ```xml
   <key>com.apple.security.cs.allow-jit</key><true/>
   <key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
   ```
   > 应用不启用 App Sandbox（需要启动本地 Bun 服务、读写用户工作区、执行 shell 命令）。如果后续引入原生模块导致库校验失败，再评估 `disable-library-validation`，不要默认放开。
3. **主程序与 `.app`**：
   ```bash
   codesign --force --timestamp --options runtime \
     --entitlements desktop/entitlements.mac.plist \
     --sign "$IDENTITY" "AgentShell.app/Contents/MacOS/AgentShell"
   codesign --force --timestamp --options runtime \
     --entitlements desktop/entitlements.mac.plist \
     --sign "$IDENTITY" "AgentShell.app"
   codesign --verify --deep --strict --verbose=2 "AgentShell.app"
   ```
   `$IDENTITY` 形如 `Developer ID Application: <Team Name> (<TEAMID>)`，从 `security find-identity -v -p codesigning` 获取。

### 2.6 公证与 DMG/zip

推荐流程（先公证 `.app` 并 staple，再制作并公证 DMG；这样离线首次启动也能通过 Gatekeeper）：

```bash
# 一次性：把 Apple ID / App Store Connect API Key 存进 keychain profile
xcrun notarytool store-credentials "AC_PASSWORD" --apple-id ... --team-id ... --password ...

# 1) 打包并公证 app
ditto -c -k --keepParent "AgentShell.app" "AgentShell-0.1.0-mac-arm64.zip"
xcrun notarytool submit "AgentShell-0.1.0-mac-arm64.zip" --keychain-profile "AC_PASSWORD" --wait
xcrun stapler staple "AgentShell.app"
xcrun stapler validate "AgentShell.app"

# 2) 制作 DMG（srcfolder 是包含 AgentShell.app 的暂存目录）
hdiutil create -volname "AgentShell" -srcfolder stage -ov -format UDZO "AgentShell-0.1.0-mac-arm64.dmg"
codesign --force --timestamp --sign "$IDENTITY" "AgentShell-0.1.0-mac-arm64.dmg"
xcrun notarytool submit "AgentShell-0.1.0-mac-arm64.dmg" --keychain-profile "AC_PASSWORD" --wait
xcrun stapler staple "AgentShell-0.1.0-mac-arm64.dmg"
xcrun stapler validate "AgentShell-0.1.0-mac-arm64.dmg"

# 3) Gatekeeper 验收
spctl -a -vvv -t install "AgentShell.app"
spctl -a -vvv -t open --context context:primary-signature "AgentShell-0.1.0-mac-arm64.dmg"
```

同时保留 zip（Squirrel/自动更新或直接分发用）与 DMG（普通用户下载拖入 Applications）。

### 2.7 本地/内部测试（无 Developer ID）

- 内部验证可只做 ad-hoc 签名：`codesign --force --deep --sign - AgentShell.app`；或完全不签。
- 未公证的包在其他 Mac 上会被 Gatekeeper 拦截，需要右键“打开”或 `xattr -dr com.apple.quarantine`；**不能作为公开分发方案**。
- 任何情况下都不要把签名证书、证书密码、App Store Connect API Key 写入仓库、打包产物或日志；CI 中只从 Secrets 注入临时 keychain。

### 2.8 CI 矩阵建议

- **PR/主分支测试**：保持现有测试矩阵，并补一个 macOS 打包检查 job（不签名）：
  - `macos-14`（Apple Silicon，`arm64`）→ `bun run package:mac` → 上传未签名 zip 作为 artifact；
  - `macos-26-intel`（本仓库已有 Intel runner）→ `bun run package:mac` → 上传未签名 zip；
  - 可选：在 runner 上运行 Playwright `_electron` 冒烟（将 `tests/ui/desktop-package.ts` 泛化为 `desktop-package.mac.ts`，菜单文案/路径断言按平台区分）。
- **tag 发布 job**（需配置 Secrets）：
  - 两个 runner 分别导入 Developer ID 证书与 notarytool 凭据；
  - 执行签名 → 公证 → staple → DMG/zip → 上传 GitHub Release；
  - 发布前校验 `codesign --verify --deep --strict`、`spctl -a -vvv`、`stapler validate`，以及打包冒烟。
- 与 Windows 的发布 job 合并为一个 `release` workflow，按 `v*` tag 触发，两端产物版本号一致。

### 2.9 macOS 落地时需要新增/修改的文件清单

- [ ] `scripts/package-macos.ts`（新增，流程见 2.4）
- [ ] `package.json`：增加 `package:mac`，必要时加 `@electron/packager` devDependency
- [ ] `desktop/entitlements.mac.plist`、`desktop/entitlements.bun.plist`（新增）
- [ ] `desktop/icon.icns`（可提交，或在脚本内用 `iconutil` 生成）
- [ ] `tests/ui/desktop-package.mac.ts`（或把现有 `desktop-package.ts` 按平台参数化）
- [ ] `.github/workflows/`：macOS 打包/发布 job（可选签名 Secrets）
- [ ] `Spec.md` §11.1、§16 与 `README.md`：把 macOS 从“待实现方案”改为“已实现”并记录实测结果
- [ ] 现有 `desktop/main.js`、`src/server/daemon.ts`、`src/agent/shell.ts` 原则上无需改动；若打包器启用 asar 或重命名后路径变化，再同步调整 `appDir` 解析

---

## 3. 关键差异对照

| 关注点 | Windows | macOS |
| --- | --- | --- |
| 外壳获取 | `node_modules/electron/dist` 直接复制并改名 | `Electron.app` 整体复制/由 `@electron/packager` 生成，需重写 Info.plist/Helper |
| Bun 运行时文件名 | `resources/runtime/bun.exe` | `resources/runtime/bun`（chmod 755） |
| 图标 | `png-to-ico` 生成 `.ico`，`rcedit` 写入 exe | `iconutil` 生成 `.icns`，plist/icon 写入 `.app` 包 |
| 版本/元数据 | exe VersionInfo（rcedit） | `Info.plist` 的 `CFBundleShortVersionString` / `CFBundleVersion` |
| 架构 | x64（当前） | arm64 / x64 分开构建；universal 需要双 Bun 运行时，后置 |
| 进程清理 | `taskkill /PID /T /F`；Git Bash 用 MSYS `kill -<pgid>` | `SIGTERM` 等待 3 秒，随后 `SIGKILL`（POSIX 进程组） |
| 关闭窗口 | 隐藏到系统托盘 | 隐藏到 Dock/托盘，`activate` 恢复 |
| 签发 | 可选 Authenticode `signtool` | 必需 Developer ID + hardened runtime + notarytool 公证 + staple |
| 分发 | 便携目录 + zip | `.app` + DMG + zip |
| 构建机 | Windows | macOS（签名/公证强制） |

## 4. 发布前验收清单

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
