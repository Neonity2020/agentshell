import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { accessSync, constants, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { mkdir, open, rename, rm } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import { z } from 'zod'

export const RELEASES_REPO = 'Neonity2020/agentshell'
export const UPDATE_API_URL = `https://api.github.com/repos/${RELEASES_REPO}/releases/latest`
export const UPDATE_INTERVAL_MS = 6 * 60 * 60 * 1000
export const API_TIMEOUT_MS = 15_000
export const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
export const MAX_API_BYTES = 1024 * 1024
export const MAX_ARCHIVE_BYTES = 512 * 1024 * 1024
const MAX_REDIRECTS = 5
const MAX_ARCHIVE_ENTRIES = 100_000

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export class UpdateError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'UpdateError'
    this.code = code
  }
}

const stableVersionPattern = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

export type ParsedVersion = readonly [number, number, number]

export function parseStableVersion(value: string): ParsedVersion | null {
  const match = stableVersionPattern.exec(value)
  if (!match) return null
  const parts = [match[1], match[2], match[3]].map((part) => (part === undefined ? Number.NaN : Number(part)))
  const [major, minor, patch] = parts
  if (major === undefined || minor === undefined || patch === undefined) return null
  if (![major, minor, patch].every((part) => Number.isSafeInteger(part))) return null
  return [major, minor, patch]
}

export function isNewerVersion(candidate: string, current: string): boolean {
  const next = parseStableVersion(candidate)
  const existing = parseStableVersion(current)
  if (!next || !existing) return false
  for (let index = 0; index < 3; index++) {
    const left = next[index]
    const right = existing[index]
    if (left === undefined || right === undefined) return false
    if (left !== right) return left > right
  }
  return false
}

export interface UpdateTarget {
  platform: 'darwin' | 'win32'
  arch: 'arm64' | 'x64'
}

export function updateTarget(platform: string, arch: string): UpdateTarget | null {
  if (platform === 'darwin' && (arch === 'arm64' || arch === 'x64')) return { platform: 'darwin', arch }
  if (platform === 'win32' && arch === 'x64') return { platform: 'win32', arch: 'x64' }
  return null
}

export function assetNameFor(target: UpdateTarget, version: string): string {
  if (target.platform === 'darwin') return `AgentShell-${version}-mac-${target.arch}.zip`
  return `AgentShell-${version}-win32-x64.zip`
}

export interface UpdateEnableOptions {
  packaged: boolean
  platform: string
  arch: string
  env: Record<string, string | undefined>
}

export function isUpdateEnabled({ packaged, platform, arch, env }: UpdateEnableOptions): boolean {
  if (!packaged) return false
  if (env.AGENTSHELL_DISABLE_UPDATES === '1') return false
  if (env.NODE_ENV === 'test') return false
  return updateTarget(platform, arch) !== null
}

const releaseAssetSchema = z.object({
  name: z.string().min(1),
  size: z.int().nonnegative(),
  browser_download_url: z.string().min(1),
  digest: z.string().nullable().optional(),
})
const releaseSchema = z.object({
  tag_name: z.string(),
  draft: z.boolean().optional(),
  prerelease: z.boolean().optional(),
  assets: z.array(releaseAssetSchema),
})

export interface AvailableUpdate {
  version: string
  tag: string
  name: string
  url: string
  size: number
  sha256: string
}

export interface VerifiedUpdate extends AvailableUpdate {
  zipPath: string
}

export interface CheckForUpdateOptions {
  currentVersion: string
  platform: string
  arch: string
  fetchImpl?: FetchLike
  timeoutMs?: number
}

function userAgent(version: string): string {
  return `AgentShell/${version}`
}

async function readResponseText(response: Response, limit: number): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => {})
      throw new UpdateError('response_too_large', 'Update response is too large.')
    }
    text += decoder.decode(value, { stream: true })
  }
  text += decoder.decode()
  return text
}

function allowedDownloadHost(hostname: string): boolean {
  return (
    hostname === 'github.com' ||
    hostname === 'objects.githubusercontent.com' ||
    hostname === 'release-assets.githubusercontent.com' ||
    hostname === 'github-releases.githubusercontent.com'
  )
}

function validateDownloadUrl(value: string, tag?: string, asset?: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new UpdateError('invalid_url', 'Update download URL is invalid.')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash) {
    throw new UpdateError('invalid_url', 'Update download URL is not an allowed HTTPS address.')
  }
  const hostname = url.hostname.toLowerCase()
  if (!allowedDownloadHost(hostname)) {
    throw new UpdateError('invalid_url', 'Update download URL host is not allowed.')
  }
  if (hostname === 'github.com' && !url.pathname.startsWith(`/${RELEASES_REPO}/releases/download/`)) {
    throw new UpdateError('invalid_url', 'Update download URL is not from this repository.')
  }
  if (tag !== undefined && asset !== undefined) {
    const expected = `/${RELEASES_REPO}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(asset)}`
    if (url.pathname !== expected || url.search !== '') {
      throw new UpdateError('invalid_url', 'Update download URL does not match the selected asset.')
    }
  }
  return url
}

export async function checkForUpdate(options: CheckForUpdateOptions): Promise<AvailableUpdate | null> {
  const target = updateTarget(options.platform, options.arch)
  if (!target) return null
  const fetchImpl = options.fetchImpl ?? fetch
  const response = await fetchImpl(UPDATE_API_URL, {
    method: 'GET',
    headers: {
      accept: 'application/vnd.github+json',
      'user-agent': userAgent(options.currentVersion),
    },
    redirect: 'error',
    signal: AbortSignal.timeout(options.timeoutMs ?? API_TIMEOUT_MS),
    credentials: 'omit',
  })
  if (response.status !== 200) {
    if (response.body) await response.body.cancel().catch(() => {})
    throw new UpdateError('http_error', `Update check failed with HTTP ${response.status}.`)
  }
  const text = await readResponseText(response, MAX_API_BYTES)
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new UpdateError('invalid_response', 'Update service returned invalid JSON.')
  }
  const parsed = releaseSchema.safeParse(raw)
  if (!parsed.success) throw new UpdateError('invalid_response', 'Update service returned an invalid release.')
  const release = parsed.data
  if (release.draft === true || release.prerelease === true) return null
  if (!parseStableVersion(release.tag_name)) return null
  if (!isNewerVersion(release.tag_name, options.currentVersion)) return null
  const versionString = release.tag_name.startsWith('v') ? release.tag_name.slice(1) : release.tag_name
  const name = assetNameFor(target, versionString)
  const matches = release.assets.filter((asset) => asset.name === name)
  if (matches.length === 0) return null
  if (matches.length > 1) throw new UpdateError('invalid_release', 'Release contains duplicate update assets.')
  const asset = matches[0]
  if (!asset) return null
  const digest = /^sha256:([0-9a-fA-F]{64})$/.exec(asset.digest ?? '')
  const checksum = digest?.[1]
  if (!checksum) throw new UpdateError('missing_digest', 'Update asset does not include a SHA-256 digest.')
  if (asset.size <= 0 || asset.size > MAX_ARCHIVE_BYTES) {
    throw new UpdateError('invalid_asset', 'Update asset size is outside the allowed range.')
  }
  validateDownloadUrl(asset.browser_download_url, release.tag_name, name)
  return {
    version: versionString,
    tag: release.tag_name,
    name,
    url: asset.browser_download_url,
    size: asset.size,
    sha256: checksum.toLowerCase(),
  }
}

export interface DownloadUpdateOptions {
  cacheDir: string
  fetchImpl?: FetchLike
  timeoutMs?: number
  maxBytes?: number
}

async function writeChunk(handle: Awaited<ReturnType<typeof open>>, chunk: Uint8Array): Promise<void> {
  let offset = 0
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, offset, chunk.byteLength - offset)
    if (bytesWritten <= 0) throw new UpdateError('download_failed', 'Could not write the update archive.')
    offset += bytesWritten
  }
}

export async function downloadUpdate(update: AvailableUpdate, options: DownloadUpdateOptions): Promise<VerifiedUpdate> {
  const maxBytes = options.maxBytes ?? MAX_ARCHIVE_BYTES
  if (update.size <= 0 || update.size > maxBytes) {
    throw new UpdateError('invalid_asset', 'Update asset is too large.')
  }
  if (!/^AgentShell-[0-9A-Za-z._-]+\.zip$/.test(update.name) || update.name.includes('..')) {
    throw new UpdateError('invalid_asset', 'Update asset name is invalid.')
  }
  validateDownloadUrl(update.url, update.tag, update.name)
  const fetchImpl = options.fetchImpl ?? fetch
  const signal = AbortSignal.timeout(options.timeoutMs ?? DOWNLOAD_TIMEOUT_MS)
  const headers = { 'user-agent': userAgent(update.version), accept: 'application/octet-stream' }
  let currentUrl = update.url
  let response: Response | undefined
  for (let redirects = 0; ; redirects++) {
    try {
      response = await fetchImpl(currentUrl, {
        method: 'GET',
        headers,
        redirect: 'manual',
        signal,
        credentials: 'omit',
      })
    } catch {
      throw new UpdateError('network_error', 'Could not download the update.')
    }
    const status = response.status
    if (status !== 301 && status !== 302 && status !== 303 && status !== 307 && status !== 308) break
    if (response.body) await response.body.cancel().catch(() => {})
    if (redirects >= MAX_REDIRECTS) throw new UpdateError('too_many_redirects', 'Update download redirected too often.')
    const location = response.headers.get('location')
    if (!location) throw new UpdateError('invalid_redirect', 'Update download redirect has no target.')
    let next: URL
    try {
      next = new URL(location, currentUrl)
    } catch {
      throw new UpdateError('invalid_redirect', 'Update download redirect is invalid.')
    }
    if (next.protocol !== 'https:' || next.username || next.password || next.port || next.hash) {
      throw new UpdateError('invalid_redirect', 'Update download redirect is not allowed.')
    }
    if (!allowedDownloadHost(next.hostname.toLowerCase())) {
      throw new UpdateError('invalid_redirect', 'Update download redirect host is not allowed.')
    }
    if (
      next.hostname.toLowerCase() === 'github.com' &&
      !next.pathname.startsWith(`/${RELEASES_REPO}/releases/download/`)
    ) {
      throw new UpdateError('invalid_redirect', 'Update download redirect is not from this repository.')
    }
    currentUrl = next.href
  }
  if (response?.status !== 200) {
    if (response?.body) await response.body.cancel().catch(() => {})
    throw new UpdateError('http_error', `Update download failed with HTTP ${response?.status ?? 0}.`)
  }
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null) {
    const declared = Number(contentLength)
    if (!Number.isSafeInteger(declared) || declared !== update.size) {
      if (response.body) await response.body.cancel().catch(() => {})
      throw new UpdateError('size_mismatch', 'Update download size does not match the release metadata.')
    }
  }
  if (!response.body) throw new UpdateError('download_failed', 'Update download returned no content.')
  await mkdir(options.cacheDir, { recursive: true, mode: 0o700 })
  const finalPath = join(options.cacheDir, update.name)
  const partPath = `${finalPath}.part-${randomUUID()}`
  const handle = await open(partPath, 'wx', 0o600)
  const hash = createHash('sha256')
  let total = 0
  try {
    const reader = response.body.getReader()
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > update.size || total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new UpdateError('size_mismatch', 'Update download is larger than expected.')
      }
      hash.update(value)
      await writeChunk(handle, value)
    }
    if (total !== update.size) throw new UpdateError('size_mismatch', 'Update download is incomplete.')
    const checksum = hash.digest('hex')
    if (checksum !== update.sha256) throw new UpdateError('checksum_mismatch', 'Update checksum does not match.')
    await handle.sync()
    await handle.close()
    await rm(finalPath, { force: true })
    await rename(partPath, finalPath)
    return { ...update, zipPath: finalPath }
  } catch (error) {
    await handle.close().catch(() => {})
    await rm(partPath, { force: true }).catch(() => {})
    if (error instanceof UpdateError) throw error
    throw new UpdateError('download_failed', 'Could not save the update archive.')
  }
}

const APP_ROOT_NAME: { darwin: 'AgentShell.app'; win32: 'AgentShell-win32-x64' } = {
  darwin: 'AgentShell.app',
  win32: 'AgentShell-win32-x64',
}

type SupportedPlatform = keyof typeof APP_ROOT_NAME

function supportedPlatform(platform: string): SupportedPlatform {
  if (platform !== 'darwin' && platform !== 'win32') {
    throw new UpdateError('unsupported_platform', 'Desktop updates are not available on this platform.')
  }
  return platform
}

export interface InstallTarget {
  platform: SupportedPlatform
  target: string
  parent: string
  executable: string
}

export function resolveInstallTarget(platform: string, exePath: string): InstallTarget {
  const supported = supportedPlatform(platform)
  const paths = supported === 'win32' ? win32 : posix
  const resolved = paths.resolve(exePath)
  if (supported === 'win32') {
    const executable = paths.basename(resolved)
    if (executable.toLowerCase() !== 'agentshell.exe') {
      throw new UpdateError('invalid_install', 'The running executable is not a packaged AgentShell build.')
    }
    const target = paths.dirname(resolved)
    return { platform: supported, target, parent: paths.dirname(target), executable }
  }
  const executable = posix.basename(resolved)
  const macos = posix.basename(posix.dirname(resolved))
  const contents = posix.basename(posix.dirname(posix.dirname(resolved)))
  const bundle = posix.dirname(posix.dirname(posix.dirname(resolved)))
  if (executable !== 'AgentShell' || macos !== 'MacOS' || contents !== 'Contents' || !bundle.endsWith('.app')) {
    throw new UpdateError('invalid_install', 'The running executable is not inside a packaged AgentShell application.')
  }
  return {
    platform: supported,
    target: bundle,
    parent: posix.dirname(bundle),
    executable: 'Contents/MacOS/AgentShell',
  }
}

export function isWritableDirectory(path: string): boolean {
  try {
    if (!statSync(path).isDirectory()) return false
    accessSync(path, constants.W_OK)
    return true
  } catch {
    return false
  }
}

export function validateArchiveListing(entries: string[], platform: string): void {
  const supported = supportedPlatform(platform)
  if (entries.length === 0) throw new UpdateError('invalid_archive', 'Update archive is empty.')
  if (entries.length > MAX_ARCHIVE_ENTRIES) {
    throw new UpdateError('invalid_archive', 'Update archive has too many entries.')
  }
  const root = APP_ROOT_NAME[supported]
  for (const raw of entries) {
    if (!raw || raw.includes('\0') || raw.includes('\\')) {
      throw new UpdateError('invalid_archive', 'Update archive contains an invalid path.')
    }
    if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
      throw new UpdateError('invalid_archive', 'Update archive contains an absolute path.')
    }
    const cleaned = raw.endsWith('/') ? raw.slice(0, -1) : raw
    const parts = cleaned.split('/')
    if (parts.some((part) => part === '' || part === '.' || part === '..')) {
      throw new UpdateError('invalid_archive', 'Update archive contains an unsafe path.')
    }
    if (parts[0] !== root) {
      throw new UpdateError('invalid_archive', 'Update archive does not contain the expected application.')
    }
  }
}

function runCommand(command: string, args: string[], timeoutMs: number, capture: boolean): string {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'ignore',
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error || result.status !== 0) {
    throw new UpdateError('tool_failed', `Update tool failed: ${command}`)
  }
  return capture ? (result.stdout ?? '') : ''
}

function windowsSystemTool(name: string): string {
  return win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', name)
}

export function listArchiveEntries(zipPath: string, platform: string): string[] {
  const supported = supportedPlatform(platform)
  const output =
    supported === 'darwin'
      ? runCommand('/usr/bin/unzip', ['-Z1', zipPath], 30_000, true)
      : runCommand(windowsSystemTool('tar.exe'), ['-tf', zipPath], 30_000, true)
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
}

export function extractArchive(zipPath: string, destination: string, platform: string): void {
  const supported = supportedPlatform(platform)
  if (supported === 'darwin') {
    runCommand('/usr/bin/ditto', ['-x', '-k', zipPath, destination], 180_000, false)
    return
  }
  runCommand(windowsSystemTool('tar.exe'), ['-xf', zipPath, '-C', destination], 180_000, false)
}

function plistString(plist: string, key: string): string | undefined {
  const pattern = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`)
  return pattern.exec(plist)?.[1]?.trim()
}

function requireFile(path: string, minSize = 1): void {
  try {
    const info = statSync(path)
    if (!info.isFile() || info.size < minSize) throw new Error('missing')
  } catch {
    throw new UpdateError('invalid_package', 'Update archive is missing required application files.')
  }
}

export interface VerifyAppOptions {
  platform: string
  version: string
}

export function verifyExtractedApp(appPath: string, options: VerifyAppOptions): void {
  const platform = supportedPlatform(options.platform)
  try {
    if (!statSync(appPath).isDirectory()) throw new Error('missing')
  } catch {
    throw new UpdateError('invalid_package', 'Update archive is missing the application bundle.')
  }
  const resources = platform === 'darwin' ? join(appPath, 'Contents', 'Resources') : join(appPath, 'resources')
  const required = [
    'app/package.json',
    'app/main.js',
    'app/preload.cjs',
    'app/icon.png',
    'server/main.js',
    'server/install.js',
    'web/index.html',
    platform === 'darwin' ? 'icon.icns' : 'app/icon.ico',
    platform === 'darwin' ? 'runtime/bun' : 'runtime/bun.exe',
  ]
  for (const file of required) requireFile(join(resources, file))
  let metadata: unknown
  try {
    metadata = JSON.parse(readFileSync(join(resources, 'app', 'package.json'), 'utf8'))
  } catch {
    throw new UpdateError('invalid_package', 'Update archive has invalid package metadata.')
  }
  const parsed = z
    .object({ version: z.string(), main: z.literal('main.js'), type: z.literal('module') })
    .safeParse(metadata)
  if (!parsed.success || parsed.data.version !== options.version) {
    throw new UpdateError('invalid_package', 'Update archive version does not match the release.')
  }
  if (platform === 'darwin') {
    const executable = join(appPath, 'Contents', 'MacOS', 'AgentShell')
    requireFile(executable)
    try {
      if ((statSync(executable).mode & 0o111) === 0) throw new Error('not executable')
      if ((statSync(join(resources, 'runtime', 'bun')).mode & 0o111) === 0) throw new Error('not executable')
    } catch {
      throw new UpdateError('invalid_package', 'Update archive application is not executable.')
    }
    try {
      const plist = readFileSync(join(appPath, 'Contents', 'Info.plist'), 'utf8')
      if (
        plistString(plist, 'CFBundleShortVersionString') !== options.version ||
        plistString(plist, 'CFBundleVersion') !== options.version
      ) {
        throw new UpdateError('invalid_package', 'Update archive bundle version does not match the release.')
      }
    } catch (error) {
      if (error instanceof UpdateError) throw error
      throw new UpdateError('invalid_package', 'Update archive has no valid Info.plist.')
    }
  } else {
    requireFile(join(appPath, 'AgentShell.exe'))
  }
}

export interface PrepareUpdateOptions {
  archive: VerifiedUpdate
  platform: string
  targetParent: string
  list?: (zipPath: string, platform: SupportedPlatform) => string[]
  extract?: (zipPath: string, destination: string, platform: SupportedPlatform) => void
  verify?: (appPath: string, options: VerifyAppOptions) => void
}

export interface PreparedUpdate {
  staged: string
  stagingRoot: string
}

function cleanupDirectory(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  } catch {
    // Temporary leftovers never block keeping the current version.
  }
}

export async function prepareUpdate(options: PrepareUpdateOptions): Promise<PreparedUpdate> {
  const platform = supportedPlatform(options.platform)
  if (!isWritableDirectory(options.targetParent)) {
    throw new UpdateError('not_writable', 'The installation location is not writable.')
  }
  const list = options.list ?? listArchiveEntries
  const extract = options.extract ?? extractArchive
  const verify = options.verify ?? verifyExtractedApp
  let stagingRoot: string
  try {
    stagingRoot = mkdtempSync(join(options.targetParent, '.agentshell-update-'))
  } catch {
    throw new UpdateError('not_writable', 'Could not create the update staging directory.')
  }
  try {
    const entries = list(options.archive.zipPath, platform)
    validateArchiveListing(entries, platform)
    extract(options.archive.zipPath, stagingRoot, platform)
    const appPath = join(stagingRoot, APP_ROOT_NAME[platform])
    verify(appPath, { platform, version: options.archive.version })
    return { staged: appPath, stagingRoot }
  } catch (error) {
    cleanupDirectory(stagingRoot)
    throw error
  }
}

export interface InstallerArgsInput {
  oldPid: number
  target: string
  staged: string
  stagingRoot: string
  executable: string
  backup: string
  userData: string
}

export function installerArgs(args: InstallerArgsInput): string[] {
  return [
    '--old-pid',
    String(args.oldPid),
    '--target',
    args.target,
    '--staged',
    args.staged,
    '--staging-root',
    args.stagingRoot,
    '--executable',
    args.executable,
    '--backup',
    args.backup,
    '--user-data',
    args.userData,
  ]
}

export interface InstallFlowOptions {
  update: VerifiedUpdate
  platform: string
  exePath: string
  oldPid: number
  userData: string
  prompt: (update: VerifiedUpdate) => Promise<'later' | 'install'>
  confirmIdle: () => Promise<boolean>
  launchInstaller: (args: string[]) => Promise<void>
  prepare?: (options: PrepareUpdateOptions) => Promise<PreparedUpdate>
  writable?: (path: string) => boolean
  backupPath?: (target: string) => string
}

export type InstallFlowResult = 'later' | 'busy' | 'not_writable' | 'launched'

export async function confirmAndInstallUpdate(options: InstallFlowOptions): Promise<InstallFlowResult> {
  const decision = await options.prompt(options.update)
  if (decision !== 'install') return 'later'
  const target = resolveInstallTarget(options.platform, options.exePath)
  const writable = options.writable ?? isWritableDirectory
  if (!writable(target.parent)) return 'not_writable'
  const prepare = options.prepare ?? prepareUpdate
  let prepared: PreparedUpdate
  try {
    prepared = await prepare({
      archive: options.update,
      platform: options.platform,
      targetParent: target.parent,
    })
  } catch (error) {
    if (error instanceof UpdateError && error.code === 'not_writable') return 'not_writable'
    throw error
  }
  let idle = false
  try {
    idle = await options.confirmIdle()
  } catch {
    idle = false
  }
  if (!idle) {
    cleanupDirectory(prepared.stagingRoot)
    return 'busy'
  }
  if (!writable(target.parent)) {
    cleanupDirectory(prepared.stagingRoot)
    return 'not_writable'
  }
  const backup = options.backupPath
    ? options.backupPath(target.target)
    : join(target.parent, `.agentshell-backup-${randomUUID()}`)
  try {
    await options.launchInstaller(
      installerArgs({
        oldPid: options.oldPid,
        target: target.target,
        staged: prepared.staged,
        stagingRoot: prepared.stagingRoot,
        executable: target.executable,
        backup,
        userData: options.userData,
      }),
    )
  } catch (error) {
    cleanupDirectory(prepared.stagingRoot)
    throw error
  }
  return 'launched'
}
