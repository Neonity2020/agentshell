import { spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import pngToIco from 'png-to-ico'
import { rcedit } from 'rcedit'

/**
 * Builds the self-contained Windows desktop client under release/:
 *   release/AgentShell-win32-x64/AgentShell.exe   Electron shell + bundled Bun server, runtime and SPA
 *   release/AgentShell-<version>-win32-x64.zip    the same folder for copying to another PC
 *
 * `bun run package:win` runs the Vite build first. Final users do not need Bun, Node or this repository.
 */
if (process.platform !== 'win32')
  throw new Error('package:win must run on Windows (it packages the win32-x64 runtime).')

const root = resolve(import.meta.dir, '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
const releaseRoot = join(root, 'release')
const outName = 'AgentShell-win32-x64'
const outDir = join(releaseRoot, outName)
const zipPath = join(releaseRoot, `AgentShell-${pkg.version}-win32-x64.zip`)
const electronDist = join(root, 'node_modules', 'electron', 'dist')
const electronExe = join(electronDist, 'electron.exe')

if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('Missing dist/. Run `bun run build` first.')
if (!existsSync(electronExe)) {
  const installer = join(root, 'node_modules', 'electron', 'install.js')
  const installed = spawnSync(process.execPath, [installer], { cwd: root, stdio: 'inherit' })
  if (installed.status !== 0 || !existsSync(electronExe))
    throw new Error('Electron runtime is missing. Run `bun install` and retry.')
}

console.log('[package:win] preparing', outName)
try {
  rmSync(outDir, { recursive: true, force: true })
} catch (err) {
  const code = err instanceof Error && 'code' in err ? err.code : undefined
  if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')
    throw new Error('Close any running AgentShell.exe from release/ before packaging, then retry.')
  throw err
}
rmSync(zipPath, { force: true })
mkdirSync(releaseRoot, { recursive: true })

// 1. Electron runtime (the exe is renamed so Chromium loads resources/app instead of default_app.asar).
cpSync(electronDist, outDir, { recursive: true })
rmSync(join(outDir, 'resources', 'default_app.asar'), { force: true })
const exePath = join(outDir, 'AgentShell.exe')
renameSync(join(outDir, 'electron.exe'), exePath)

// 2. Web UI and bundled Bun server entry.
cpSync(join(root, 'dist'), join(outDir, 'resources', 'web'), { recursive: true })
const serverBuild = await Bun.build({
  entrypoints: [join(root, 'src', 'server', 'main.ts')],
  outdir: join(outDir, 'resources', 'server'),
  target: 'bun',
  naming: 'main.js',
})
if (!serverBuild.success) {
  for (const log of serverBuild.logs) console.error(log)
  throw new Error('Server bundle failed.')
}

// 3. Bun runtime used to launch the server; nothing is resolved from the user's PATH.
mkdirSync(join(outDir, 'resources', 'runtime'), { recursive: true })
copyFileSync(process.execPath, join(outDir, 'resources', 'runtime', 'bun.exe'))

// 4. Desktop main process (bundled with zod and shared message/ready helpers) and its restricted preload.
const appDir = join(outDir, 'resources', 'app')
const mainBuild = await Bun.build({
  entrypoints: [join(root, 'desktop', 'main.js')],
  outdir: appDir,
  target: 'node',
  format: 'esm',
  naming: 'main.js',
  external: ['electron'],
})
if (!mainBuild.success) {
  for (const log of mainBuild.logs) console.error(log)
  throw new Error('Desktop main bundle failed.')
}
writeFileSync(
  join(appDir, 'package.json'),
  `${JSON.stringify(
    {
      name: 'agentshell',
      productName: 'AgentShell',
      version: pkg.version,
      private: true,
      type: 'module',
      main: 'main.js',
    },
    null,
    2,
  )}\n`,
)
copyFileSync(join(root, 'desktop', 'preload.js'), join(appDir, 'preload.cjs'))
copyFileSync(join(root, 'desktop', 'icon.png'), join(appDir, 'icon.png'))
const iconIco = join(appDir, 'icon.ico')
writeFileSync(iconIco, await pngToIco(join(root, 'desktop', 'icon.png')))

// 5. Native exe icon, Explorer metadata and version resource.
const numericVersion = /^\d+(?:\.\d+){3}$/.test(pkg.version) ? pkg.version : `${pkg.version}.0`
await rcedit(exePath, {
  icon: iconIco,
  'file-version': numericVersion,
  'product-version': numericVersion,
  'version-string': {
    CompanyName: 'AgentShell',
    FileDescription: 'AgentShell local-first coding agent workbench',
    ProductName: 'AgentShell',
    OriginalFilename: 'AgentShell.exe',
    InternalFilename: 'AgentShell',
  },
})

writeFileSync(
  join(outDir, 'README.txt'),
  [
    'AgentShell for Windows',
    '',
    'Run AgentShell.exe to start the desktop client. It starts its own local server (bundled Bun runtime) and',
    'opens the workspace UI. Closing the window hides it to the system tray; use the tray menu to reopen or quit.',
    'Normal Quit leaves the background server running for active tasks; "Quit AgentShell Completely" stops it.',
    '',
    'Optional external tools: Git for Windows (Git Bash for shell commands, git for checkpoints/diffs/undo).',
    'Without Git Bash, commands fall back to PowerShell. This build is not code-signed, so Windows SmartScreen',
    'may warn on first launch.',
    '',
  ].join('\r\n'),
)

// 6. Zip with the built-in bsdtar so copying to another Windows PC is one file.
const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
const archived = spawnSync(tar, ['-a', '-c', '-f', zipPath, '-C', releaseRoot, outName], { stdio: 'inherit' })
if (archived.status !== 0) throw new Error('Could not create the release zip.')

const mb = (path: string) => `${(statSync(path).size / (1024 * 1024)).toFixed(1)} MB`
console.log(`[package:win] app:  ${exePath}`)
console.log(`[package:win] zip:  ${zipPath} (${mb(zipPath)})`)
