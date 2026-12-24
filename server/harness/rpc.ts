import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import readline from 'node:readline'
import { start, stop } from '../platform'
import { lastLine } from './util'

/** A program that is talked to in JSON-RPC, a message a line, over its stdin and stdout. */
export class Connection {
  private child: ChildProcessWithoutNullStreams
  private nextId = 1
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()
  private stderr = ''
  private closed = false
  onNote: (method: string, params: any) => void = () => {}
  onClose: (why: string) => void = () => {}
  onRequest: (method: string, params: any) => Promise<any> = async () => {
    throw new Error('Not supported')
  }

  constructor(bin: string, args: string[], cwd: string) {
    this.child = start(bin, args, cwd)
    this.child.stdin.on('error', () => {})
    this.child.stderr.on('data', (d) => (this.stderr = (this.stderr + d).slice(-4000)))
    const fail = (why: string) => {
      this.closed = true
      for (const w of this.waiting.values()) w.reject(new Error(why))
      this.waiting.clear()
      this.onClose(why)
    }
    this.child.on('error', (e) => fail(e.message))
    this.child.on('close', () => fail(lastLine(this.stderr) || 'The agent exited.'))
    readline.createInterface({ input: this.child.stdout }).on('line', (line) => {
      let msg: any
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.method && msg.id !== undefined) {
        // The agent is asking us something.
        this.onRequest(msg.method, msg.params).then(
          (result) => this.write({ jsonrpc: '2.0', id: msg.id, result }),
          (e) => this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: String(e?.message || e) } }),
        )
      } else if (msg.method) {
        this.onNote(msg.method, msg.params ?? {})
      } else if (msg.id !== undefined) {
        const w = this.waiting.get(msg.id)
        if (!w) return
        this.waiting.delete(msg.id)
        if (msg.error) w.reject(Object.assign(new Error(msg.error.message || 'The agent reported an error.'), { code: msg.error.code, data: msg.error.data }))
        else w.resolve(msg.result)
      }
    })
  }

  private write(msg: unknown) {
    if (!this.closed) this.child.stdin.write(JSON.stringify(msg) + '\n')
  }

  request<T = any>(method: string, params: unknown): Promise<T> {
    if (this.closed) return Promise.reject(new Error(lastLine(this.stderr) || 'The agent exited.'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      this.write({ jsonrpc: '2.0', id, method, params })
    })
  }

  notify(method: string, params: unknown) {
    this.write({ jsonrpc: '2.0', method, params })
  }

  close() {
    if (this.closed) return
    this.child.stdin.end()
    stop(this.child, 2000, false)
  }
}
