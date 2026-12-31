import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import pngToIco from 'png-to-ico'
import { rcedit } from 'rcedit'
import pkg from '../package.json'
import { buildResources, electronRuntime, releaseRoot } from './package-desktop'

if (process.platform !== 'win32')
  throw new Error('package:win must run on Windows (it packages the win32-x64 runtime).')

const outName = 'AgentShell-win32-x64'
const outDir = join(releaseRoot, outName)
const zipPath = join(releaseRoot, `AgentShell-${pkg.version}-win32-x64.zip`)
const electronDist = electronRuntime()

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

cpSync(electronDist, outDir, { recursive: true })
const exePath = join(outDir, 'AgentShell.exe')
renameSync(join(outDir, 'electron.exe'), exePath)

const appDir = await buildResources(join(outDir, 'resources'))
const iconIco = join(appDir, 'icon.ico')
writeFileSync(iconIco, await pngToIco(join(appDir, 'icon.png')))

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

// Windows ships bsdtar with zip support.
const tar = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
const archived = spawnSync(tar, ['-a', '-c', '-f', zipPath, '-C', releaseRoot, outName], { stdio: 'inherit' })
if (archived.status !== 0) throw new Error('Could not create the release zip.')

const mb = (path: string) => `${(statSync(path).size / (1024 * 1024)).toFixed(1)} MB`
console.log(`[package:win] app:  ${exePath}`)
console.log(`[package:win] zip:  ${zipPath} (${mb(zipPath)})`)
