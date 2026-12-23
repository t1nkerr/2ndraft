import path from 'node:path'
import fs from 'node:fs'
import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'

/** What differs between the systems 2ndraft runs on. */

export const WIN = process.platform === 'win32'
export const MAC = process.platform === 'darwin'

/** A path within the folder as the app writes it everywhere: with forward slashes. */
export const slashed = (p: string) => (WIN ? p.replaceAll('\\', '/') : p)

/** The path of something from a folder it is in, or null when it is not in there. */
export function within(root: string, abs: string): string | null {
  const rel = path.relative(root, abs)
  return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel) ? slashed(rel) : null
}

/** Whether two programs mean the same folder. Windows ignores case, and some programs put \\?\ in front. */
export function sameFolder(a: string, b: string): boolean {
  if (!WIN) return a === b
  const plain = (p: string) => path.resolve(p.replace(/^\\\\\?\\/, '')).toLowerCase()
  return plain(a) === plain(b)
}

/** Refuses names Windows cannot keep. A colon there would even write the text into a hidden part of another file. */
export function checkName(rel: string) {
  if (!WIN) return
  for (const name of rel.split(/[\\/]/)) {
    if (/[<>:"|?*\x00-\x1f]/.test(name)) throw new Error('Windows does not allow < > : " | ? * in names.')
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name) || /[ .]$/.test(name.replace(/^\.\.?$/, ''))) throw new Error(`Windows does not allow the name “${name}”.`)
  }
}

/**
 * The user's own PATH. Starting 2ndraft through npm puts every `node_modules/.bin` between here and the
 * root of the disk in front of it, and a stale copy of an agent's CLI in one of those would be found
 * before the one the user runs in a terminal.
 */
export const userPath = (): string =>
  String(process.env.PATH || '')
    .split(path.delimiter)
    .filter((dir) => dir && !/[\\/]node_modules[\\/]\.bin[\\/]?$/.test(dir))
    .join(path.delimiter)

/** The program or script a .cmd file made by npm or pnpm starts. */
function behindShim(file: string): string | null {
  const text = fs.readFileSync(file, 'utf8')
  for (const m of text.matchAll(/"%(?:~dp0|dp0%)\\?([^"%]+\.(?:exe|[cm]?js))"/gi)) {
    const target = path.resolve(path.dirname(file), m[1])
    // The first thing such a file looks for is a node.exe of its own.
    if (path.basename(target).toLowerCase() !== 'node.exe' && fs.existsSync(target)) return target
  }
  return null
}

/**
 * Where an agent's CLI is: the one a terminal would run. On Windows most are .cmd files, which only run
 * through a shell that would read the user's text as commands, so what they start is used instead.
 */
export function findBin(name: string, override?: string): string | null {
  const isFile = (p: string) => {
    try {
      if (!fs.statSync(p).isFile()) return false
      if (!WIN) fs.accessSync(p, fs.constants.X_OK)
      return true
    } catch {
      return false
    }
  }
  const open = (p: string) => (/\.(cmd|bat)$/i.test(p) ? behindShim(p) : p)
  if (override) return WIN && isFile(override) ? open(override) : override
  for (const dir of userPath().split(path.delimiter))
    for (const ext of WIN ? ['.exe', '.cmd', '.bat'] : ['']) {
      const file = path.join(dir.replace(/^"|"$/g, ''), name + ext)
      if (!isFile(file)) continue
      const bin = open(file)
      if (bin) return bin
      console.warn(`2ndraft cannot start ${file}. Set SECOND_DRAFT_${name.toUpperCase()}_PATH to the program itself.`)
    }
  return null
}

/** The environment for a harness started from here: the user's, minus the marks of being inside another agent or inside npm. */
export function cleanEnv(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env }
  // Windows calls it Path, and a second spelling would be a second variable.
  for (const k of Object.keys(env)) if (/^npm_|^INIT_CWD$|^NODE$/.test(k) || (WIN && /^path$/i.test(k))) delete env[k]
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT']) delete env[k]
  env.PATH = userPath()
  return env
}

/** A CLI that is a script is run with the Node that 2ndraft runs on. */
export const commandFor = (bin: string, args: string[]): [string, string[]] => (/\.[cm]?js$/i.test(bin) ? [process.execPath, [bin, ...args]] : [bin, args])

export function start(bin: string, args: string[], cwd: string): ChildProcessWithoutNullStreams {
  const [cmd, all] = commandFor(bin, args)
  return spawn(cmd, all, { cwd, env: cleanEnv() as NodeJS.ProcessEnv, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
}

/** Ask a program to stop, and make it if it has not by then. */
export function stop(child: ChildProcess, patience: number, ask = true) {
  const running = () => child.exitCode === null && child.signalCode === null
  if (WIN) {
    // Windows has no asking, and stopping a program there leaves the ones it started running.
    const end = () => running() && child.pid && spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill())
    if (ask) end()
    else setTimeout(end, patience).unref()
    return
  }
  if (ask) child.kill('SIGINT')
  setTimeout(() => running() && child.kill('SIGKILL'), patience).unref()
}
