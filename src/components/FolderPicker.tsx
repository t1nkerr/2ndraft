import { isMac, keys, mod } from '../keys'
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, ChevronRight, Clock, Download, FileText, Folder, FolderOpen, FolderPlus, HardDrive, House, Monitor, Search, X } from 'lucide-react'
import { api } from '../api'

interface Facts {
  path: string
  name: string
  /** The path with the home folder written as ~. */
  display: string
  instructions: string | null
  skills: number
  sessions: number
}

interface Listing extends Facts {
  parent: string | null
  crumbs: { name: string; path: string }[]
  /** The folder 2ndraft has open now. */
  current: string
  dirs: Facts[]
  places: { name: string; path: string }[]
  recents: { name: string; path: string; parent: string; display: string }[]
}

/** Text that is a path rather than a search, on any system. */
const PATH_RE = /^("?[a-z]:|[~/\\])/i


/** What an agent would find in a folder: "AGENTS.md · 2 skills · 5 sessions". */
function agentFacts(f: Facts): string[] {
  return f.instructions ? [f.instructions] : []
}

function placeIcon(name: string) {
  if (name === 'Home') return <House size={15} />
  if (name === 'Desktop') return <Monitor size={15} />
  if (name === 'Documents') return <FileText size={15} />
  if (name === 'Downloads') return <Download size={15} />
  return <Folder size={15} />
}

/** The folder a search is most likely after, so that Return opens it. */
const best = (dirs: Facts[], q: string) => dirs.find((d) => d.name.toLowerCase().startsWith(q)) ?? dirs.find((d) => d.name.toLowerCase().includes(q))

interface Props {
  /** Opens the folder. Rejects with a message when it cannot. */
  onPick: (path: string) => Promise<void>
  onClose: () => void
}

export function FolderPicker({ onPick, onClose }: Props) {
  const [list, setList] = useState<Listing | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [naming, setNaming] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [docs, setDocs] = useState<Record<string, { docs: number | null; more: boolean }>>({})
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const request = useRef(0)

  const go = useCallback((path?: string, select?: string | null) => {
    const id = ++request.current
    const before = inputRef.current?.value ?? ''
    return api<Listing>(`/api/dirs${path ? `?path=${encodeURIComponent(path)}` : ''}`)
      .then((r) => {
        if (id !== request.current) return
        setList(r)
        setError('')
        setNaming(null)
        inputRef.current?.focus()
        // What was typed while this was on its way stays.
        const typed = inputRef.current?.value ?? ''
        const q = typed.trim().toLowerCase()
        if (typed !== before && q) return setSelected((!PATH_RE.test(q) && best(r.dirs, q)?.path) || null)
        // Arriving from the folder that is open: show where it is.
        setSelected(select !== undefined ? select : r.dirs.some((d) => d.path === r.current) ? r.current : null)
        setQuery('')
      })
      .catch((e) => id === request.current && setError(e.message))
  }, [])

  useEffect(() => void go(), [go])

  const typedPath = PATH_RE.test(query.trim())
  const shown = useMemo(() => {
    if (!list) return []
    const q = query.trim().toLowerCase()
    return q && !typedPath ? list.dirs.filter((d) => d.name.toLowerCase().includes(q)) : list.dirs
  }, [list, query, typedPath])

  const target: Facts | null = (typedPath ? null : shown.find((d) => d.path === selected)) ?? list
  const inside = target && list && target.path !== list.path

  // Whether the folder the button would open has any documents.
  const targetPath = target?.path
  useEffect(() => {
    if (!targetPath || docs[targetPath]) return
    const timer = window.setTimeout(() => {
      api<{ docs: number | null; more: boolean }>(`/api/folder?path=${encodeURIComponent(targetPath)}`)
        .then((r) => setDocs((d) => ({ ...d, [targetPath]: r })))
        .catch(() => {})
    }, 120)
    return () => window.clearTimeout(timer)
  }, [targetPath, docs])

  useEffect(() => {
    listRef.current?.querySelector('.fp-row.selected')?.scrollIntoView({ block: 'nearest' })
  }, [selected, list])

  const open = async () => {
    if (!target || opening) return
    setOpening(true)
    try {
      await onPick(target.path)
    } catch (e: any) {
      setError(e.message)
      setOpening(false)
    }
  }

  const up = () => list?.parent && go(list.parent, list.path)

  const move = (by: number) => {
    if (!shown.length) return
    const at = shown.findIndex((d) => d.path === selected)
    const next = at < 0 ? (by > 0 ? 0 : shown.length - 1) : Math.min(shown.length - 1, Math.max(0, at + by))
    setSelected(shown[next].path)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    const el = e.target as HTMLElement
    if (el.classList.contains('fp-name-input')) return
    const input = el === inputRef.current ? inputRef.current : null
    if (e.key === 'Escape') {
      e.stopPropagation()
      if (query) setQuery('')
      else onClose()
    } else if (e.key === 'ArrowDown' && mod(e)) {
      e.preventDefault()
      if (inside) void go(target!.path)
    } else if (e.key === 'ArrowUp' && mod(e)) {
      e.preventDefault()
      void up()
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      move(e.key === 'ArrowDown' ? 1 : -1)
    } else if (e.key === 'ArrowRight' && inside && (!input || input.selectionStart === input.value.length)) {
      e.preventDefault()
      void go(target!.path)
    } else if (e.key === 'ArrowLeft' && (!input || !input.value)) {
      e.preventDefault()
      void up()
    } else if (e.key === 'Enter' && el.tagName !== 'BUTTON') {
      e.preventDefault()
      if (typedPath) void go(query.trim(), null)
      else void open()
    }
  }

  const onQuery = (value: string) => {
    setQuery(value)
    const q = value.trim().toLowerCase()
    if (!list || PATH_RE.test(q)) return
    setSelected((q && best(list.dirs, q)?.path) || null)
  }

  const createFolder = async (name: string) => {
    setNaming(null)
    if (!name.trim() || !list) return
    try {
      const made = await api<{ path: string }>('/api/mkdir', { parent: list.path, name })
      await go(list.path, made.path)
    } catch (e: any) {
      setError(e.message)
    }
  }

  // Long paths keep both ends: Home › … › parent › here.
  const crumbs = list?.crumbs ?? []
  const trail = crumbs.length > 4 ? [crumbs[0], null, ...crumbs.slice(-2)] : crumbs
  const hidden = crumbs.length > 4 ? crumbs[crumbs.length - 3] : null

  const count = target ? docs[target.path] : undefined
  const facts = target
    ? [
        count?.docs === 0 ? 'No documents yet' : '',
        ...agentFacts(target),
      ].filter(Boolean)
    : []

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="fp" role="dialog" aria-modal="true" aria-labelledby="fp-title" onKeyDown={onKeyDown}>
        <header className="fp-head">
          <div>
            <h2 id="fp-title">Open a folder</h2>
          </div>
          <button className="icon-btn" aria-label="Close" title="Close" onClick={onClose}>
            <X size={16} />
          </button>
        </header>

        <div className="fp-body">
          <nav className="fp-rail" aria-label="Shortcuts">
            {list && list.recents.length > 0 && (
              <>
                <div className="fp-label">Recent</div>
                {list.recents.map((r) => (
                  <button
                    key={r.path}
                    className={`fp-place ${target?.path === r.path ? 'on' : ''}`}
                    title={r.display}
                    onClick={() => go(r.parent, r.path)}
                    onDoubleClick={() => onPick(r.path).catch((e) => setError(e.message))}
                  >
                    <Clock size={15} />
                    <span>{r.name}</span>
                  </button>
                ))}
              </>
            )}
            <div className="fp-label">Places</div>
            {list?.places.map((p) => (
              <button key={p.path} className={`fp-place ${list.path === p.path ? 'on' : ''}`} onClick={() => go(p.path, null)}>
                {placeIcon(p.name)}
                <span>{p.name}</span>
              </button>
            ))}
          </nav>

          <section className="fp-main">
            <div className="fp-bar">
              <button className="icon-btn" title={`Enclosing folder (${keys('⌘↑')})`} aria-label="Enclosing folder" disabled={!list?.parent} onClick={up}>
                <ArrowUp size={16} />
              </button>
              <div className="fp-crumbs" aria-label="Location">
                {trail.map((c, i) => (
                  <Fragment key={c ? c.path : 'more'}>
                    {i > 0 && <ChevronRight size={13} className="fp-sep" />}
                    {c ? (
                      <button className={i === trail.length - 1 ? 'here' : ''} title={c.path} onClick={() => go(c.path, i === trail.length - 1 ? null : trail[i + 1]?.path ?? hidden?.path)}>
                        {i === 0 && (c.name === 'Home' ? <House size={14} /> : <HardDrive size={14} />)}
                        <span>{c.name}</span>
                      </button>
                    ) : (
                      <button title={hidden!.path} onClick={() => go(hidden!.path)}>
                        …
                      </button>
                    )}
                  </Fragment>
                ))}
              </div>
              <label className="fp-search">
                <Search size={14} />
                <input
                  ref={inputRef}
                  value={query}
                  autoFocus
                  spellCheck={false}
                  placeholder="Search, or paste a path"
                  aria-label="Search this folder, or paste a path"
                  onChange={(e) => onQuery(e.target.value)}
                />
                {query && (
                  <button className="icon-btn tiny" aria-label="Clear" onClick={() => onQuery('')}>
                    <X size={12} />
                  </button>
                )}
              </label>
              <button className="icon-btn" title="New folder" aria-label="New folder" disabled={!list} onClick={() => setNaming('')}>
                <FolderPlus size={16} />
              </button>
            </div>

            {error && (
              <div className="fp-error" role="alert">
                <span>{error}</span>
                <button className="icon-btn tiny" aria-label="Dismiss" onClick={() => setError('')}>
                  <X size={12} />
                </button>
              </div>
            )}

            <div className="fp-list" ref={listRef} role="listbox" aria-label="Folders" tabIndex={-1} onMouseDown={(e) => e.target === e.currentTarget && setSelected(null)}>
              {typedPath && (
                <button className="fp-goto" onClick={() => go(query.trim(), null)}>
                  <Folder size={16} />
                  <span>
                    Go to <b>{query.trim()}</b>
                  </span>
                  <kbd>{isMac ? 'Return' : 'Enter'}</kbd>
                </button>
              )}
              {naming !== null && (
                <div className="fp-row naming">
                  <Folder size={16} className="fp-icon" />
                  <input
                    className="name-input fp-name-input"
                    autoFocus
                    value={naming}
                    placeholder="Folder name"
                    onChange={(e) => setNaming(e.target.value)}
                    onBlur={() => createFolder(naming)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void createFolder(naming)
                      if (e.key === 'Escape') {
                        e.stopPropagation()
                        setNaming(null)
                      }
                    }}
                  />
                </div>
              )}
              {!typedPath &&
                shown.map((d) => {
                  const meta = agentFacts(d)
                  return (
                    <div
                      key={d.path}
                      role="option"
                      aria-selected={d.path === selected}
                      className={`fp-row ${d.path === selected ? 'selected' : ''}`}
                      onClick={() => setSelected(d.path)}
                      onDoubleClick={() => go(d.path, null)}
                    >
                      {d.path === selected ? <FolderOpen size={16} className="fp-icon" /> : <Folder size={16} className="fp-icon" />}
                      <span className="fp-name">{d.name}</span>
                      {d.path === list?.current && <span className="fp-tag">Open now</span>}
                      {meta.length > 0 && <span className="fp-meta">{meta.join(' · ')}</span>}
                      <button
                        className="icon-btn tiny fp-into"
                        title="Look inside"
                        aria-label={`Look inside ${d.name}`}
                        onClick={(e) => {
                          e.stopPropagation()
                          void go(d.path, null)
                        }}
                      >
                        <ChevronRight size={14} />
                      </button>
                    </div>
                  )
                })}
              {list && !typedPath && !shown.length && naming === null && (
                <div className="fp-empty">
                  {query.trim() ? (
                    <>No folder here matches “{query.trim()}”.</>
                  ) : (
                    <>
                      No folders inside <b>{list.name}</b>.
                    </>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>

        <footer className="fp-foot">
          {target && (
            <div className="fp-target">
              <span className="fp-target-icon">
                <FolderOpen size={17} />
              </span>
              <div className="fp-target-text">
                <div className="fp-target-name">
                  <b>{target.name}</b>
                  <span title={target.path}>{target.display}</span>
                </div>
                <div className="fp-target-facts">{facts.length ? facts.join(' · ') : ' '}</div>
              </div>
            </div>
          )}
          <span className="spacer" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary fp-open" disabled={!target || opening} onClick={open}>
            <span>Open “{target?.name ?? '…'}”</span>
          </button>
        </footer>
      </div>
    </div>
  )
}
