import crypto from 'node:crypto'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Readable } from 'node:stream'
import { start, stop } from '../platform'

export const uid = () => crypto.randomUUID()

export function clip(s: string, n: number) {
  s = s.replace(/\s+/g, ' ').trim()
  return s.length > n ? s.slice(0, n - 1) + '…' : s
}

/** The document tools, and the names some had before, which are still in earlier sessions. */
const DOC_TOOL = /(?:^|__|[./:]|\bdoc_)(read_document|edit_document|edit_table|comment|resolve_suggestions|doodle_guide|recent_changes|add_comment|reply_to_comment|list_review_items)$/

/** Whether a tool name, in any harness's spelling, is one of the document tools. */
export const isDocTool = (name: string) => DOC_TOOL.test(name)

const base = (p: unknown) => String(p || 'a file').split(/[\\/]/).pop()!

/** A tool call in words a writer would use. Harnesses name the same tools differently; this reads them all. */
export function toolLabel(name: string, input: any): { label: string; detail?: string } {
  input = input && typeof input === 'object' ? input : {}
  const doc = DOC_TOOL.exec(name)?.[1]
  if (doc) {
    switch (doc) {
      case 'doodle_guide':
        return { label: 'Read how 2ndraft works' }
      case 'recent_changes':
        return { label: 'Checked what changed' }
      case 'read_document':
        return { label: input.path ? `Read ${base(input.path)}` : 'Read the document' }
      case 'edit_document': {
        const n = Array.isArray(input.edits) ? input.edits.length : 0
        const what = input.path ? base(input.path) : 'the document'
        return { label: n > 1 ? `Edited ${what} · ${n} changes` : `Edited ${what}` }
      }
      case 'edit_table':
        return { label: input.path ? `Edited a table in ${base(input.path)}` : 'Edited a table' }
      case 'comment':
        if (input.reply_to) return { label: input.text ? 'Replied to a comment' : 'Resolved a comment' }
      // falls through
      case 'add_comment':
        return { label: 'Added a comment', detail: input.quote ? `on “${clip(String(input.quote), 60)}”` : undefined }
      case 'reply_to_comment':
        return { label: 'Replied to a comment' }
      case 'list_review_items':
        return { label: 'Checked suggestions and comments' }
      default:
        return { label: input.action === 'reject' ? 'Rejected suggestions' : 'Accepted suggestions' }
    }
  }
  const file = input.file_path ?? input.path ?? input.filePath ?? input.file
  const command = Array.isArray(input.command) ? input.command.join(' ') : (input.command ?? input.cmd)
  switch (name.toLowerCase().replace(/[^a-z]/g, '')) {
    case 'read':
    case 'readfile':
    case 'view':
      return { label: `Read ${base(file)}` }
    case 'write':
    case 'edit':
    case 'multiedit':
    case 'writefile':
    case 'editfile':
    case 'applypatch':
    case 'strreplace':
      return { label: file ? `Edited ${base(file)}` : 'Edited files' }
    case 'glob':
    case 'find':
    case 'ls':
    case 'list':
      return { label: 'Looked for files', detail: input.pattern ?? input.path }
    case 'grep':
    case 'search':
      return { label: 'Searched files', detail: input.pattern ?? input.query }
    case 'websearch':
      return { label: 'Searched the web', detail: input.query }
    case 'webfetch':
    case 'fetch': {
      let host = String(input.url || '')
      try {
        host = new URL(host).host
      } catch {}
      return { label: `Read ${host || 'a web page'}` }
    }
    case 'bash':
    case 'shell':
    case 'exec':
    case 'execcommand':
    case 'runcommand':
    case 'terminal':
      return { label: 'Ran a command', detail: command ? clip(String(command), 120) : undefined }
    case 'skill':
      return { label: `Used the ${input.skill || input.name || ''} skill`.replace('  ', ' ') }
    case 'agent':
    case 'task':
      return { label: 'Delegated to a helper', detail: input.description }
    case 'todowrite':
    case 'updateplan':
      return { label: 'Updated its plan' }
    case 'toolsearch':
      return { label: 'Looked up a tool' }
    default:
      if (name.startsWith('mcp__')) {
        const [, server, ...rest] = name.split('__')
        return { label: `${rest.join(' ').replace(/_/g, ' ')} (${server})` }
      }
      return { label: name.replace(/_/g, ' ') }
  }
}

/** A session title fit to show: without the blocks the app puts in front of messages. */
export function cleanTitle(raw: string): string {
  return clip(userText(raw || '')?.text ?? '', 80)
}

/** What the user typed, out of a stored user message. Null for messages that are not theirs to read. */
export function userText(raw: string): { text: string; selection?: string; doc?: string } | null {
  let s = raw
  let selection: string | undefined
  let doc: string | undefined
  s = s.replace(/<doodle_instructions>[\s\S]*?<\/doodle_instructions>/g, '')
  // The app's note on a message, under its current name and its earlier one.
  const ctx = /<(second_draft|doodle|editor_context)>[\s\S]*?<\/\1>/.exec(s)
  if (ctx) {
    const sel = /<(selected_text|selection)>\n?([\s\S]*?)\n?<\/\1>/.exec(ctx[0])
    if (sel) selection = clip(sel[2], 280)
    const open = /^(?:In view|Open document): (.+?) · your edits/m.exec(ctx[0])
    if (open && !open[1].startsWith('/')) doc = open[1]
    s = s.replace(ctx[0], '')
    // To the last closing tag, so that one in the user's own words stays.
    s = s.replace(/<(user_message|comment)(?: id="[^"]*")?>\n?([\s\S]*)\n?<\/\1>/, (_, _tag, said) => said)
  }
  // How Codex and Pi write down an image that came with the message.
  const bare = s.replace(/<image name=[^>]*>\s*(<\/image>)?|<file name="[^"]*\.(png|jpg|gif|webp)">[^<]*<\/file>/g, '')
  if (bare !== s) s = bare.trim() || 'Image'
  s = s.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
  const cmd = /<command-name>([\s\S]*?)<\/command-name>/.exec(s)
  if (cmd) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(s)
    s = `${cmd[1].trim()} ${args ? args[1].trim() : ''}`
  }
  // Text a harness wrote into the user's turn on its own.
  if (/^\s*<(local-command-|task-notification|bash-|user-prompt-submit-hook|environment_context|user_instructions|turn_aborted|skills_instructions)/.test(s)) return null
  if (/^\s*(Caveat: |# AGENTS\.md instructions)/.test(s)) return null
  // The app's own hidden direction on a margin comment, as it was sent before it went into the note.
  s = s.replace(/\n\n\((This is a comment the user left in the margin|Left as a comment on the selected text\.)[\s\S]*\)\s*$/, '')
  s = s.trim()
  return s ? { text: s, selection, doc } : null
}

/**
 * Reads what an agent prints, a line at a time. What waits for one line is done before the next is read: lines that
 * arrive together would otherwise overtake it, such as an answer to a message overtaking the message.
 */
export async function eachLine(from: Readable, onLine: (line: string) => void) {
  from.setEncoding('utf8')
  let rest = ''
  try {
    for await (const chunk of from) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()!
      for (const line of lines) {
        onLine(line)
        await new Promise((r) => setImmediate(r))
      }
    }
  } catch {
    // It was cut off, which its end tells about.
  }
  if (rest) onLine(rest)
}

/** Start a harness and read its output line by line, each line a JSON value. */
export function spawnJsonLines(
  bin: string,
  args: string[],
  opts: { cwd: string; signal?: AbortSignal; stdin?: string | null },
  onLine: (value: any) => void,
): { child: ChildProcessWithoutNullStreams; done: Promise<{ code: number | null; stderr: string }> } {
  const child = start(bin, args, opts.cwd)
  let stderr = ''
  child.stderr.on('data', (d) => (stderr = (stderr + d).slice(-4000)))
  const read = eachLine(child.stdout, (line) => {
    line = line.trim()
    if (!line.startsWith('{')) return
    try {
      onLine(JSON.parse(line))
    } catch {}
  })
  if (opts.stdin !== null) {
    child.stdin.on('error', () => {})
    if (opts.stdin !== undefined) child.stdin.end(opts.stdin)
  }
  const kill = () => stop(child, 2500)
  if (opts.signal?.aborted) kill()
  opts.signal?.addEventListener('abort', kill, { once: true })
  const done = new Promise<{ code: number | null; stderr: string }>((resolve) => {
    child.on('error', (e) => resolve({ code: -1, stderr: String(e.message) }))
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', kill)
      void read.then(() => resolve({ code, stderr }))
    })
  })
  return { child, done }
}

/** The last meaningful line of what a command wrote to stderr. */
export function lastLine(stderr: string): string {
  const lines = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !/^\d{4}-\d\d-\d\dT.*\b(WARN|INFO|DEBUG)\b/.test(l))
  return clip(lines[lines.length - 1] || '', 300)
}
