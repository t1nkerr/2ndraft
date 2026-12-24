import { keysFor } from '../shortcuts'
import type { AgentId } from '../../shared/agents'
import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, ChevronsUpDown, FilePlus, FileText, Folder, FolderOpen, FolderPlus, Plus, Search, Trash2, Pencil, X, Settings } from 'lucide-react'
import type { TreeNode } from '../../shared/types'
import { api } from '../api'
import { confirm } from './Confirm'

export { api }

export interface WorkspaceState {
  /** No folder has been opened yet. */
  first: boolean
  workspace: string
  workspaceName: string
  /** The path with the home folder written as ~. */
  workspaceDisplay: string
  /** The top level of the folder. Deeper folders are listed as they are opened. */
  tree: TreeNode[]
  /** How many documents the folder holds, counted up to a limit: `more` means there are more than this. */
  docs: number | null
  more: boolean
  /** The document to show when the folder opens. */
  start: string | null
  /** What an agent picks up from this folder. */
  setup: { instructions: string | null; skills: string[] }
  recents: { path: string; name: string; display: string }[]
  /** The agents 2ndraft can talk to, and whether each is installed here. */
  agents: { id: AgentId; name: string; product: string; available: boolean; edits: 'tools' | 'files'; /** Whether it takes messages while it works. */ steers: boolean }[]
}

export const stem = (name: string) => name.replace(/\.(md|markdown|mdx)$/i, '')

function NameInput({ initial, placeholder = 'Untitled', onDone }: { initial: string; placeholder?: string; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(initial)
  const ref = useRef<HTMLInputElement>(null)
  /** Set once the name is settled, so losing focus as the field goes away does not settle it twice. */
  const done = useRef(false)
  useEffect(() => ref.current?.select(), [])
  return (
    <input
      ref={ref}
      className="name-input"
      value={value}
      placeholder={placeholder}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => !done.current && onDone(value.trim() && value.trim() !== initial ? value.trim() : null)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
        // The key ends here: the field is about to go away, and the rest of the keystroke must not land in the document that opens next.
        e.preventDefault()
        done.current = true
        onDone(e.key === 'Enter' ? value.trim() || null : null)
      }}
    />
  )
}

/** How many suggestions wait in a document, or in all the documents of a closed folder. */
function Waiting({ n }: { n: number }) {
  if (!n) return null
  const say = `${n} tracked ${n === 1 ? 'change' : 'changes'} to review`
  return (
    <span className="tab-count tree-count" title={say} aria-label={say}>
      {n}
    </span>
  )
}

/** A document's row. */
function DocRow({ n, depth, tree }: { n: TreeNode; depth: number; tree: TreeProps }) {
  const [renaming, setRenaming] = useState(false)
  const row = useRef<HTMLDivElement>(null)
  const current = tree.current === n.path
  useEffect(() => {
    if (current) row.current?.scrollIntoView({ block: 'nearest' })
  }, [current])
  if (renaming)
    return (
      <div className="tree-row" style={{ paddingLeft: 10 + depth * 14 }}>
        <FileText size={14} />
        <NameInput
          initial={stem(n.name)}
          onDone={(v) => {
            setRenaming(false)
            if (v) tree.onRename(n.path, (n.path.includes('/') ? n.path.slice(0, n.path.lastIndexOf('/') + 1) : '') + v)
          }}
        />
      </div>
    )
  return (
    <div ref={row} className={`tree-row file ${current ? 'current' : ''}`} style={{ paddingLeft: 10 + depth * 14 }}>
      <button className="tree-open" onClick={() => tree.onOpen(n.path)} onDoubleClick={() => setRenaming(true)}>
        <FileText size={14} />
        <span className="tree-name">{stem(n.name)}</span>
        <Waiting n={tree.review[n.path] ?? 0} />
      </button>
      <button className="icon-btn tiny row-action" title="Rename" aria-label={`Rename ${n.name}`} onClick={() => setRenaming(true)}>
        <Pencil size={12} />
      </button>
      <button className="icon-btn tiny row-action" title="Move to Trash" aria-label={`Move ${n.name} to Trash`} onClick={() => tree.onDelete(n.path)}>
        <Trash2 size={12} />
      </button>
    </div>
  )
}

/** A folder's row. What is inside is fetched when it is first opened, and again whenever the folder is refreshed. */
function DirRow({ n, depth, tree }: { n: TreeNode; depth: number; tree: TreeProps }) {
  const holdsCurrent = !!tree.current?.startsWith(n.path + '/')
  const [toggled, setToggled] = useState<boolean | null>(null)
  const open = toggled ?? (tree.openAll || holdsCurrent)
  const [kids, setKids] = useState<TreeNode[] | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!open) return
    let stale = false
    api<{ entries: TreeNode[] }>(`/api/ls?dir=${encodeURIComponent(n.path)}`)
      .then((r) => !stale && (setKids(r.entries), setFailed(false)))
      .catch(() => !stale && setFailed(true))
    return () => {
      stale = true
    }
  }, [open, n.path, tree.rev])

  const [adding, setAdding] = useState<'doc' | 'folder' | null>(null)
  const add = (what: 'doc' | 'folder') => {
    setToggled(true)
    setAdding(what)
  }
  const pad = 25 + depth * 14
  // Open, the documents inside say it for themselves.
  const inside = open ? 0 : Object.entries(tree.review).reduce((sum, [p, c]) => (p.startsWith(n.path + '/') ? sum + c : sum), 0)

  return (
    <div>
      <div className={`tree-row dir ${holdsCurrent && !open ? 'holds-current' : ''}`} style={{ paddingLeft: 6 + depth * 14 }}>
        <button className="tree-open" aria-expanded={open} onClick={() => setToggled(!open)}>
          <ChevronRight size={13} className={`chev ${open ? 'open' : ''}`} />
          <span className="tree-name">{n.name}</span>
          <Waiting n={inside} />
        </button>
        <button className="icon-btn tiny row-action" title={`New document in ${n.name}`} aria-label={`New document in ${n.name}`} onClick={() => add('doc')}>
          <FilePlus size={13} />
        </button>
        <button className="icon-btn tiny row-action" title={`New folder in ${n.name}`} aria-label={`New folder in ${n.name}`} onClick={() => add('folder')}>
          <FolderPlus size={13} />
        </button>
      </div>
      {adding && (
        <div className="tree-row" style={{ paddingLeft: adding === 'doc' ? 10 + (depth + 1) * 14 : pad }}>
          {adding === 'doc' ? <FileText size={14} /> : <Folder size={14} />}
          <NameInput
            initial=""
            placeholder={adding === 'doc' ? 'Name the document' : 'Name the folder'}
            onDone={(v) => {
              const what = adding
              setAdding(null)
              if (v) tree.onCreate(what, n.path, v)
            }}
          />
        </div>
      )}
      {open &&
        (kids ? (
          kids.length ? (
            <Rows nodes={kids} depth={depth + 1} tree={tree} />
          ) : (
            !adding && (
              <div className="tree-note" style={{ paddingLeft: pad }}>
                No documents
              </div>
            )
          )
        ) : (
          <div className="tree-note" style={{ paddingLeft: pad }}>
            {failed ? 'Could not open this folder' : 'Loading…'}
          </div>
        ))}
    </div>
  )
}

interface TreeProps {
  current: string | null
  /** Suggestions waiting, by document. */
  review: Record<string, number>
  /** A small folder is shown fully opened. */
  openAll: boolean
  /** Changes whenever the folder's contents may have changed. */
  rev: unknown
  onOpen: (p: string) => void
  onRename: (from: string, to: string) => void
  onDelete: (p: string) => void
  /** Make a document or a folder inside the folder at `dir` ('' for the top). */
  onCreate: (what: 'doc' | 'folder', dir: string, name: string) => void
}

function Rows({ nodes, depth, tree }: { nodes: TreeNode[]; depth: number; tree: TreeProps }) {
  return <>{nodes.map((n) => (n.dir ? <DirRow key={n.path} n={n} depth={depth} tree={tree} /> : <DocRow key={n.path} n={n} depth={depth} tree={tree} />))}</>
}

interface Props {
  ws: WorkspaceState | null
  current: string | null
  review: Record<string, number>
  onOpen: (path: string, isNew?: boolean) => void
  /** The tabs follow what is done to the files here. */
  onRename: (from: string, to: string) => Promise<void>
  onDelete: (path: string) => Promise<void>
  refresh: () => Promise<void>
  onError: (message: string) => void
  /** Show the folder chooser. */
  onChooseFolder: () => void
  onSettings: () => void
  /** Open a folder the user has opened before. */
  onSwitch: (path: string) => void
  /** A row above it all, level with the tabs. */
  top: ReactNode
}

export const Sidebar = memo(function Sidebar({ ws, current, review, onOpen, onRename, onDelete, refresh, onError, onChooseFolder, onSettings, onSwitch, top }: Props) {
  const [creating, setCreating] = useState<'doc' | 'folder' | null>(null)
  const [menu, setMenu] = useState(false)
  const [find, setFind] = useState('')
  const menuRef = useRef<HTMLDivElement>(null)

  const guard = (p: Promise<unknown>) => p.catch((e) => onError(e.message))
  const create = (what: 'doc' | 'folder', dir: string, name: string) => {
    if (/[/\\:]/.test(name) || name.startsWith('.')) return onError('A name cannot start with a dot or contain / \\ :')
    const rel = dir ? `${dir}/${name}` : name
    if (what === 'folder') return guard(api('/api/mkdir', { parent: dir ? `${ws!.workspace}/${dir}` : ws!.workspace, name }).then(refresh))
    return guard(
      api<{ path: string }>('/api/file', { path: rel, content: `# ${stem(name)}\n\n` }).then(async (r) => {
        await refresh()
        onOpen(r.path, true)
      }),
    )
  }

  useEffect(() => {
    if (!menu) return
    const onDown = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenu(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(false)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu])
  useEffect(() => setFind(''), [ws?.workspace])

  const q = find.trim().toLowerCase()
  const [found, setFound] = useState<{ q: string; results: TreeNode[]; more: boolean } | null>(null)
  // The whole folder is searched on the server, however deep the document is.
  useEffect(() => {
    if (!q) return setFound(null)
    let stale = false
    const timer = setTimeout(() => {
      api<{ results: TreeNode[]; more: boolean }>(`/api/find?q=${encodeURIComponent(q)}`)
        .then((r) => !stale && setFound({ q, ...r }))
        .catch(() => !stale && setFound({ q, results: [], more: false }))
    }, 120)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [q, ws])
  const docs = ws?.docs ?? null
  const empty = !!ws && !ws.tree.length

  return (
    <nav className="sidebar" aria-label="Workspace">
      {top && <div className="side-top">{top}</div>}
      <div className="ws-wrap" ref={menuRef}>
        <button className="ws-button" onClick={() => setMenu(!menu)} title="Switch folder" aria-haspopup="menu" aria-expanded={menu}>
          <span className="ws-icon">
            <FolderOpen size={16} />
          </span>
          <span className="ws-text">
            <span className="ws-name">{ws?.workspaceName ?? '…'}</span>
            <span className="ws-path">{ws?.workspaceDisplay ?? ''}</span>
          </span>
          <ChevronsUpDown size={14} className="ws-chev" />
        </button>
        {menu && ws && (
          <div className="menu ws-menu" role="menu">
            <div className="menu-label">Open folder</div>
            <div className="ws-item current">
              <FolderOpen size={15} />
              <span className="ws-item-text">
                <b>{ws.workspaceName}</b>
                <small>{ws.workspaceDisplay}</small>
              </span>
              <Check size={14} className="ws-check" />
            </div>
            {ws.recents.length > 0 && (
              <>
                <hr />
                <div className="menu-label">Recent</div>
                {ws.recents.map((r) => (
                  <button
                    key={r.path}
                    className="ws-item"
                    role="menuitem"
                    onClick={() => {
                      setMenu(false)
                      onSwitch(r.path)
                    }}
                  >
                    <Folder size={15} />
                    <span className="ws-item-text">
                      <b>{r.name}</b>
                      <small>{r.display}</small>
                    </span>
                  </button>
                ))}
              </>
            )}
            <hr />
            <button
              role="menuitem"
              onClick={() => {
                setMenu(false)
                onChooseFolder()
              }}
            >
              <FolderOpen size={15} /> Open another folder…<kbd>{keysFor('folder')}</kbd>
            </button>
          </div>
        )}
      </div>

      <div className="side-head">
        {ws && (ws.more || docs === null || docs > 8) && (
          <label className="side-find">
            <Search size={13} />
            <input value={find} placeholder="Find" aria-label="Find a document" spellCheck={false} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setFind('')} />
            {find && (
              <button className="icon-btn tiny" aria-label="Clear" onClick={() => setFind('')}>
                <X size={12} />
              </button>
            )}
          </label>
        )}
        <span className="side-actions">
          <button className="icon-btn" title="New document" aria-label="New document" onClick={() => setCreating('doc')}>
            <FilePlus size={15} />
          </button>
          <button className="icon-btn" title="New folder" aria-label="New folder" onClick={() => setCreating('folder')}>
            <FolderPlus size={15} />
          </button>
        </span>
      </div>
      <div className="tree">
        {creating && (
          <div className="tree-row" style={{ paddingLeft: 10 }}>
            {creating === 'doc' ? <FileText size={14} /> : <Folder size={14} />}
            <NameInput
              initial=""
              placeholder={creating === 'doc' ? 'Name the document' : 'Name the folder'}
              onDone={(v) => {
                const what = creating
                setCreating(null)
                if (v) create(what, '', v)
              }}
            />
          </div>
        )}
        {q ? (
          <>
            {(found?.results ?? []).map((f) => (
              <div key={f.path} className={`tree-row file found ${current === f.path ? 'current' : ''}`} style={{ paddingLeft: 10 }}>
                <button className="tree-open" title={f.path} onClick={() => onOpen(f.path)}>
                  <FileText size={14} />
                  <span className="found-text">
                    <span className="tree-name">{stem(f.name)}</span>
                    <span className="tree-where">{f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : 'Top of the folder'}</span>
                  </span>
                  <Waiting n={review[f.path] ?? 0} />
                </button>
              </div>
            ))}
            {found && !found.results.length && <div className="tree-empty">No document matches “{find.trim()}”.</div>}
            {found?.more && <div className="tree-note" style={{ paddingLeft: 10 }}>Showing the first 100. Type more to narrow it down.</div>}
          </>
        ) : (
          ws && (
            <Rows
              key={ws.workspace}
              nodes={ws.tree}
              depth={0}
              tree={{
                current,
                review,
                openAll: !ws.more && docs !== null && docs <= 40,
                rev: ws,
                onOpen,
                onCreate: create,
                onRename: (from, to) => guard(onRename(from, to)),
                onDelete: async (p) => {
                  if (await confirm(`Move “${p}” to the Trash?`, 'Move to Trash')) guard(onDelete(p))
                },
              }}
            />
          )
        )}
        {empty && !creating && !q && (
          <div className="tree-empty">
            No Markdown documents in this folder yet.
            <button className="link-btn" onClick={() => setCreating('doc')}>
              <Plus size={14} /> New document
            </button>
          </div>
        )}
      </div>
      <div className="side-foot">
        <button title={keysFor('settings')} onClick={onSettings}>
          <Settings size={15} /> Settings
        </button>
      </div>
    </nav>
  )
})
