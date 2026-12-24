import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import type { ClientMsg, ServerMsg, Settings } from '../shared/types'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WIN = process.platform === 'win32'

/** Put a command on a PATH folder the way npm does: a script, and on Windows a .cmd file that starts it. */
export function install(bin: string, name: string, script: string) {
  const pkg = path.join(bin, 'node_modules', name)
  fs.mkdirSync(pkg, { recursive: true })
  fs.writeFileSync(path.join(pkg, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(pkg, 'cli.js'), '#!/usr/bin/env node\n' + fs.readFileSync(script, 'utf8'), { mode: 0o755 })
  if (WIN)
    fs.writeFileSync(
      path.join(bin, name + '.cmd'),
      `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n)\r\nendLocal & "%_prog%"  "%dp0%\\node_modules\\${name}\\cli.js" %*\r\n`,
    )
  else fs.symlinkSync(path.join(pkg, 'cli.js'), path.join(bin, name))
}

export interface App {
  url: string
  port: number
  folder: string
  data: string
  api: (path: string, body?: unknown, headers?: Record<string, string>) => Promise<{ status: number; json: any }>
  stop: () => Promise<void>
}

/** 2ndraft on a folder of its own (with a space in its name; not opened yet without `open`), with a stand-in for Codex as the only agent. */
export async function startApp(files: Record<string, string>, agent: boolean | 'agy' | 'kimi' | 'pi' = true, settings?: Settings, open = true): Promise<App> {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), '2ndraft-test-')))
  const folder = path.join(tmp, 'My notes')
  const data = path.join(tmp, 'data')
  const bin = path.join(tmp, 'bin dir')
  fs.mkdirSync(folder)
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true })
    fs.writeFileSync(path.join(folder, name), text)
  }
  if (settings) {
    fs.mkdirSync(data)
    fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify(settings))
  }
  fs.mkdirSync(bin)
  // Node on its own: the folder it is in may hold real agents too.
  if (!WIN) fs.symlinkSync(process.execPath, path.join(bin, 'node'))
  if (typeof agent === 'string') install(bin, agent, path.join(ROOT, 'test', agent === 'pi' ? 'fake-pi.js' : 'fake-acp.js'))
  else if (agent) install(bin, 'codex', path.join(ROOT, 'test', 'fake-agent.js'))
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo
      s.close(() => resolve(port))
    })
  })
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const k of Object.keys(env)) if (/^path$/i.test(k) || /^SECOND_DRAFT_/.test(k)) delete env[k]
  const system = WIN ? [path.join(process.env.SystemRoot!, 'System32')] : ['/usr/bin', '/bin']
  const child: ChildProcess = spawn(process.execPath, [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(ROOT, 'server', 'index.ts'), ...(open ? [folder] : [])], {
    env: { ...env, PATH: [bin, ...system].join(path.delimiter), PORT: String(port), SECOND_DRAFT_DATA: data },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let log = ''
  await new Promise<void>((resolve, reject) => {
    const on = (d: Buffer) => {
      log += d
      if (log.includes('running at')) resolve()
    }
    child.stdout!.on('data', on)
    child.stderr!.on('data', on)
    child.on('exit', (code) => reject(new Error(`2ndraft exited (${code}):\n${log}`)))
  })
  const url = `http://localhost:${port}`
  return {
    url,
    port,
    folder,
    data,
    async api(p, body, headers = {}) {
      const res = await fetch(`http://127.0.0.1:${port}${p}`, body === undefined ? { headers } : { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
      return { status: res.status, json: await res.json() }
    },
    async stop() {
      const gone = new Promise((r) => child.on('exit', r))
      if (WIN) spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'])
      else child.kill()
      await gone
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    },
  }
}

/** A window of the app, without the window. */
export async function connect(app: App) {
  const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`)
  const got: ServerMsg[] = []
  ws.on('message', (raw) => got.push(JSON.parse(String(raw))))
  await new Promise((resolve, reject) => ws.on('open', resolve).on('error', reject))
  return {
    send: (msg: ClientMsg) => ws.send(JSON.stringify(msg)),
    /** The first message of a kind from now on, or already here and not taken yet. */
    async next<T extends ServerMsg['t']>(t: T, ok: (m: Extract<ServerMsg, { t: T }>) => boolean = () => true): Promise<Extract<ServerMsg, { t: T }>> {
      for (let i = 0; i < 400; i++) {
        const at = got.findIndex((m) => m.t === t && ok(m as any))
        if (at >= 0) return got.splice(at, 1)[0] as any
        await new Promise((r) => setTimeout(r, 50))
      }
      throw new Error(`No “${t}” came. Got: ${JSON.stringify(got).slice(0, 1500)}`)
    },
    close: () => ws.close(),
  }
}
