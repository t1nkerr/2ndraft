import crypto from 'node:crypto'
import type express from 'express'
import { z } from 'zod'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { AgentId, CommentThread, EditMode, ReviewEvent, SuggestionInfo } from '../shared/types'

/**
 * The tools an agent uses to work on the folder's documents: read it, change it as
 * tracked or direct edits, comment, and review suggestions. They are the same
 * for every harness. Claude gets them in-process; the others reach them as an
 * MCP server over HTTP on this machine.
 */

type ToolResult = { content: { type: 'text'; text: string }[]; isError: boolean }

export interface DocTool {
  name: string
  description: string
  shape: z.ZodRawShape
  handler: (args: any) => Promise<ToolResult>
}

export interface DocHandle {
  name: string
  /** It did not exist until this call. */
  created: boolean
  /** Ask the editor showing the document to do something. */
  rpc<T = any>(method: string, params?: any): Promise<T>
  /** The text the agent last saw, kept in step so later turns can be sent as diffs. */
  getView(): string | null
  setView(markdown: string): void
  /** The agent changed it, in this many places. */
  edited(changes: number): void
}

export interface DocContext {
  /** Who the edits and comments are signed as. */
  agent: AgentId
  /** A document of the folder, by its path; without one, the document in view when the message was sent. */
  doc(path?: string, create?: boolean): Promise<DocHandle>
  /** What the user did with the agent's suggestions in a document since it was last told, handed over once. */
  takeEvents(doc: string): ReviewEvent[]
}

const PATH = z.string().optional().describe('A Markdown document, relative to the folder. Left out: the one in view.')

const EDIT = z.object({
  old_string: z.string().describe('Exact text to replace. Empty means: append to the end.'),
  new_string: z.string().describe('Replacement text. Empty deletes old_string.'),
  replace_all: z.boolean().optional(),
})

const REF = z.union([z.string(), z.number()])
const TABLE_EDIT = z.object({
  action: z.enum(['set_cell', 'add_row', 'delete_row', 'move_row', 'add_column', 'delete_column', 'move_column', 'align_column']),
  row: REF.optional(),
  column: REF.optional(),
  after: REF.optional(),
  text: z.string().optional(),
  cells: z.union([z.array(z.coerce.string()), z.record(z.string(), z.coerce.string())]).optional(),
  align: z.enum(['left', 'center', 'right']).optional(),
})
const TABLE_HELP = `Edits:
- { action: "set_cell", row, column, text }
- { action: "add_row", cells, after? }   { action: "delete_row", row }   { action: "move_row", row, after }
- { action: "add_column", text: heading, cells?, after?, align? }   { action: "delete_column", column }   { action: "move_column", column, after }
- { action: "align_column", column, align: "left" | "center" | "right" }
A row is named by the text of its first cell, a column by its heading; or either by its number before this call, from 1. Row 0 is the header. after: the row or column it goes behind, 0 for first; left out when adding: last. cells: an array in order, or an object like { "Owner": "Anna" }. Cells are inline Markdown.`

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

const text = (t: string, isError = false): ToolResult => ({ content: [{ type: 'text', text: t }], isError })

/** What stands beside the text: suggestions nobody has settled, open comments, and what the user did with the agent's last ones. */
function beside(state: { suggestions: SuggestionInfo[]; comments: CommentThread[] }, events: ReviewEvent[]): string {
  const cut = (s: string) => (s.length > 200 ? s.slice(0, 199) + '…' : s)
  const change = (e: { deleted: string; inserted: string }) => (e.deleted && e.inserted ? `“${cut(e.deleted)}” → “${cut(e.inserted)}”` : e.inserted ? `add “${cut(e.inserted)}”` : `delete “${cut(e.deleted)}”`)
  const out: string[] = []
  if (state.comments.length)
    out.push('Open comments:', ...state.comments.map((c) => [`- [${c.id}] on “${cut(c.quote)}”`, ...[c, ...c.replies].map((m) => `    ${m.author}: ${m.text}`)].join('\n')))
  if (state.suggestions.length) out.push('Suggestions waiting for the user (the text above has them applied):', ...state.suggestions.map((s) => `- [${s.id}] by ${s.author}: ${s.kind === 'move' || s.kind === 'format' ? `${s.kind} “${cut(s.inserted)}”` : change(s)}`))
  if (events.length) out.push('What the user did with your earlier suggestions:', ...events.slice(-40).map((e) => `- ${e.action}: ${change(e)}`))
  return out.join('\n')
}

export function docTools(ctx: DocContext): DocTool[] {
  const guard = (fn: (args: any) => Promise<ToolResult>) => async (args: any) => {
    try {
      return await fn(args)
    } catch (e: any) {
      return text(String(e?.message || e), true)
    }
  }

  return [
    {
      name: 'read_document',
      description: 'Read a document: its Markdown as it is in the editor now, then its open comments and pending suggestions, if any.',
      shape: { path: PATH },
      handler: guard(async (args) => {
        const doc = await ctx.doc(args.path)
        const { markdown } = await doc.rpc<{ markdown: string }>('getMarkdown')
        doc.setView(markdown)
        const notes = beside(await doc.rpc('reviewState'), ctx.takeEvents(doc.name))
        const res = text(markdown || '(The document is empty.)')
        if (notes) res.content.push({ type: 'text', text: notes })
        return res
      }),
    },
    {
      name: 'edit_document',
      description:
        'Change a document by exact string replacement on its Markdown. Each old_string must match the current text and appear once. Change only the words that change, not the passage around them. For the rows, columns and cells of a table that is there, use edit_table. An empty old_string adds new_string at the end; with a new path, that creates the document.',
      shape: {
        path: PATH,
        // Checked in the handler, not here, so that a wrongly shaped call gets an answer that says what the right shape is.
        edits: z.any().optional().describe('Array of {old_string, new_string, replace_all?} objects.'),
        old_string: z.string().optional().describe('Shorthand for a single edit, with new_string.'),
        new_string: z.string().optional(),
        mode: z.enum(['suggest', 'direct']).optional().describe('suggest: a tracked change the user accepts or rejects. direct: applied at once. Your call, from what the user asked for. Default: suggest.'),
      },
      handler: guard(async (args) => {
        // Models sometimes send the array as a JSON string, or a single edit without the array.
        const given = typeof args.edits === 'string' ? safeJson(args.edits) : (args.edits ?? (typeof args.old_string === 'string' ? [{ old_string: args.old_string, new_string: args.new_string ?? '' }] : null))
        const parsed = z.array(EDIT).min(1).safeParse(given)
        if (!parsed.success)
          return text('Nothing was changed: the arguments were not understood. Call it as edit_document({ edits: [{ old_string: "exact text now in the document", new_string: "replacement" }] }).', true)
        const doc = await ctx.doc(args.path, parsed.data[0].old_string === '')
        const { markdown: before } = await doc.rpc<{ markdown: string }>('getMarkdown')
        let next = before
        let view = doc.getView()
        for (const [i, e] of parsed.data.entries()) {
          if (e.old_string === '') {
            const join = (s: string) => (s.trim() ? s.replace(/\s*$/, '') + '\n\n' + e.new_string : e.new_string)
            next = join(next)
            if (view !== null) view = join(view)
            continue
          }
          const count = next.split(e.old_string).length - 1
          if (count === 0) return text(`Nothing was changed. Edit ${i + 1}: old_string is not in the document. Read it again and use the exact text.`, true)
          if (count > 1 && !e.replace_all) return text(`Nothing was changed. Edit ${i + 1}: old_string appears ${count} times. Include more of the text around it, or set replace_all.`, true)
          next = next.split(e.old_string).join(e.new_string)
          if (view !== null && view.includes(e.old_string)) view = view.split(e.old_string).join(e.new_string)
        }
        if (next === before) return text('The edits leave the document unchanged.', true)
        // A document written from nothing has nothing to compare a suggestion with.
        const mode: EditMode = doc.created ? 'direct' : args.mode === 'direct' ? 'direct' : 'suggest'
        const res = await doc.rpc<{ markdown: string; changes: number }>('applyMarkdown', { markdown: next, author: ctx.agent, mode })
        doc.setView(view ?? res.markdown)
        if (!res.changes) return text('The edits leave the document unchanged.', true)
        doc.edited(res.changes)
        return text(doc.created ? `Created ${doc.name}. It is open for the user.` : mode === 'suggest' ? 'Done, as suggestions for the user to accept or reject.' : 'Done, applied directly.')
      }),
    },
    {
      name: 'edit_table',
      description: `Change a table in a document: its cells, rows, columns and alignment. Only what changes is marked for the user, so use this and not edit_document for a table that is there. Put all the changes to one table in one call.\n${TABLE_HELP}`,
      shape: {
        path: PATH,
        table: z.coerce.number().int().optional().describe('Which table, counted from 1. Needed only when there are several.'),
        edits: z.any().describe('Array of edits, done in order.'),
        mode: z.enum(['suggest', 'direct']).optional().describe('As for edit_document. Default: suggest.'),
      },
      handler: guard(async (args) => {
        const given = typeof args.edits === 'string' ? safeJson(args.edits) : args.edits
        const parsed = z.array(TABLE_EDIT).min(1).safeParse(given && !Array.isArray(given) ? [given] : given)
        if (!parsed.success) {
          const { path, message } = parsed.error.issues[0]
          return text(`Nothing was changed: the edits were not understood (${path.join('.') || 'edits'}: ${message}).\n${TABLE_HELP}`, true)
        }
        const doc = await ctx.doc(args.path)
        const mode: EditMode = args.mode === 'direct' ? 'direct' : 'suggest'
        const res = await doc.rpc<{ markdown: string; changes: number; before: string; after: string }>('editTable', { table: args.table, edits: parsed.data, author: ctx.agent, mode })
        if (!res.changes) return text('The edits leave the table unchanged.', true)
        const view = doc.getView()
        doc.setView(view === null ? res.markdown : view.split(res.before).join(res.after))
        doc.edited(res.changes)
        return text(`${mode === 'suggest' ? 'Done, as suggestions for the user to accept or reject.' : 'Done, applied directly.'} The table now reads:\n\n${res.after}`)
      }),
    },
    {
      name: 'comment',
      description: 'Comment in the margin: on a passage (quote), or as a reply in a thread (reply_to). resolve closes that thread.',
      shape: {
        path: PATH,
        text: z.string().optional(),
        quote: z.string().optional().describe('A short exact excerpt of the text the comment is about, from one paragraph.'),
        reply_to: z.string().optional().describe('The id of a comment, from read_document.'),
        resolve: z.boolean().optional(),
      },
      handler: guard(async (args) => {
        const doc = await ctx.doc(args.path)
        if (args.reply_to) {
          await doc.rpc('replyComment', { id: args.reply_to, text: args.text ?? '', author: ctx.agent, resolve: !!args.resolve })
          return text(args.resolve ? 'Resolved.' : 'Replied.')
        }
        if (!args.text?.trim() || !args.quote?.trim()) return text('Give text, and either quote or reply_to.', true)
        const res = await doc.rpc<{ id: string }>('addComment', { quote: args.quote, text: args.text, author: ctx.agent })
        return text(`Added, id ${res.id}.`)
      }),
    },
    {
      name: 'resolve_suggestions',
      description: 'Accept or reject pending suggestions, when the user asks for it.',
      shape: {
        path: PATH,
        action: z.enum(['accept', 'reject']),
        ids: z.array(z.string()).optional().describe('Suggestion ids from read_document. Left out: all of them.'),
      },
      handler: guard(async (args) => {
        const doc = await ctx.doc(args.path)
        const res = await doc.rpc<{ count: number; markdown: string }>('resolveSuggestions', { action: args.action, ids: args.ids })
        doc.setView(res.markdown)
        return text(`${args.action === 'accept' ? 'Accepted' : 'Rejected'} ${res.count}.`)
      }),
    },
  ]
}

/**
 * Serves the document tools over MCP. Each running turn gets its own address,
 * which stops working when the turn ends.
 */
export class DocToolServer {
  private turns = new Map<string, DocTool[]>()

  constructor(private port: number) {}

  /** Make a turn's tools reachable. Returns their address and a way to take it down. */
  offer(tools: DocTool[]): { url: string; close: () => void } {
    const token = crypto.randomBytes(18).toString('base64url')
    this.turns.set(token, tools)
    return { url: `http://127.0.0.1:${this.port}/mcp/${token}`, close: () => this.turns.delete(token) }
  }

  mount(app: express.Express) {
    app.all('/mcp/:token', async (req, res) => {
      const tools = this.turns.get(String(req.params.token))
      if (!tools) return void res.status(404).json({ jsonrpc: '2.0', error: { code: -32001, message: 'This turn has ended.' }, id: null })
      if (req.method !== 'POST') return void res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null })
      const server = new McpServer({ name: 'doc', version: '1.0.0' })
      for (const t of tools) server.registerTool(t.name, { description: t.description, inputSchema: t.shape }, t.handler as any)
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => {
        void transport.close()
        void server.close()
      })
      try {
        await server.connect(transport)
        await transport.handleRequest(req, res, req.body)
      } catch (e: any) {
        if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: String(e?.message || e) }, id: null })
      }
    })
  }
}
