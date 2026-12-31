import { spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import pkg from '../package.json'

export const root = resolve(import.meta.dir, '..')
export const releaseRoot = join(root, 'release')

export function electronRuntime() {
  const electronDist = join(root, 'node_modules', 'electron', 'dist')
  const electronExe = join(
    electronDist,
    process.platform === 'win32' ? 'electron.exe' : 'Electron.app/Contents/MacOS/Electron',
  )
  if (!existsSync(join(root, 'dist', 'index.html'))) throw new Error('Missing dist/. Run `bun run build` first.')
  if (!existsSync(electronExe)) {
    const installer = join(root, 'node_modules', 'electron', 'install.js')
    const installed = spawnSync(process.execPath, [installer], { cwd: root, stdio: 'inherit' })
    if (installed.status !== 0 || !existsSync(electronExe))
      throw new Error('Electron runtime is missing. Run `bun install` and retry.')
  }

  return electronDist
}

export async function buildResources(resources: string) {
  rmSync(join(resources, 'default_app.asar'), { force: true })
  const web = join(resources, 'web')
  cpSync(join(root, 'dist'), web, { recursive: true })
  const serverBuild = await Bun.build({
    entrypoints: [join(root, 'src', 'server', 'main.ts')],
    define: { AGENTSHELL_WEB_FILES: JSON.stringify([...new Bun.Glob('**/*').scanSync(web)]) },
    outdir: join(resources, 'server'),
    target: 'bun',
    naming: 'main.js',
  })
  if (!serverBuild.success) {
    for (const log of serverBuild.logs) console.error(log)
    throw new Error('Server bundle failed.')
  }
  const installBuild = await Bun.build({
    entrypoints: [join(root, 'desktop', 'install.ts')],
    outdir: join(resources, 'server'),
    target: 'bun',
    naming: 'install.js',
  })
  if (!installBuild.success) {
    for (const log of installBuild.logs) console.error(log)
    throw new Error('Install helper bundle failed.')
  }

  mkdirSync(join(resources, 'runtime'), { recursive: true })
  copyFileSync(process.execPath, join(resources, 'runtime', process.platform === 'win32' ? 'bun.exe' : 'bun'))

  const appDir = join(resources, 'app')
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
  return appDir
}
