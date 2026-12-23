import { useEffect, useRef, useState } from 'react'
import { FileText, Search } from 'lucide-react'
import type { TreeNode } from '../../shared/types'
import type { Session } from '../session'
import { api } from '../api'
import { stem } from './Sidebar'

/** Documents of the folder that match, the open ones when nothing is typed. */
export function useDocSearch(session: Session, q: string | null): string[] {
  const [found, setFound] = useState<string[]>([])
  useEffect(() => {
    if (q === null) return setFound([])
    const open = [...(session.doc ? [session.doc.path] : []), ...session.docs.map((d) => d.path).filter((p) => p !== session.doc?.path)]
    if (!q.trim()) return setFound(open)
    let stale = false
    const timer = setTimeout(() => {
      api<{ results: TreeNode[] }>(`/api/find?q=${encodeURIComponent(q.trim())}`)
        .then((r) => !stale && setFound(r.results.map((n) => n.path)))
        .catch(() => !stale && setFound([]))
    }, 70)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [q, session])
  return found
}

export function DocList({ paths, at, onPick, onHover }: { paths: string[]; at: number; onPick: (p: string) => void; onHover: (i: number) => void }) {
  const list = useRef<HTMLDivElement>(null)
  // In braces: newer browsers return a promise from scrollIntoView, which an effect must not.
  useEffect(() => {
    list.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' })
  }, [at])
  return (
    <div className="qo-list" ref={list} role="listbox">
      {paths.map((p, i) => (
        <button key={p} role="option" aria-selected={i === at} className={`qo-row ${i === at ? 'on' : ''}`} title={p} onMouseMove={() => onHover(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => onPick(p)}>
          <FileText size={14} />
          <span className="qo-name">{stem(p.slice(p.lastIndexOf('/') + 1))}</span>
          <span className="tree-where">{p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : ''}</span>
        </button>
      ))}
    </div>
  )
}

/** ⌘O: any document of the folder by a few letters of its name. */
export function QuickOpen({ session, onOpen, onClose }: { session: Session; onOpen: (path: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const found = useDocSearch(session, q)
  useEffect(() => setAt(0), [found])
  const pick = (p: string | undefined) => {
    if (!p) return
    onClose()
    onOpen(p)
  }
  return (
    <div className="modal-back qo-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qo" role="dialog" aria-label="Find a document">
        <label className="qo-field">
          <Search size={16} />
          <input
            autoFocus
            value={q}
            placeholder="Find document"
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              const move = { ArrowDown: 1, ArrowUp: -1 }[e.key]
              if (move && found.length) setAt((at + move + found.length) % found.length)
              else if (e.key === 'Enter') pick(found[at])
              else if (e.key === 'Escape') onClose()
              else return
              e.preventDefault()
            }}
          />
        </label>
        {found.length > 0 ? <DocList paths={found} at={at} onPick={pick} onHover={setAt} /> : <div className="qo-none">{q.trim() ? 'No document matches.' : 'Type a name.'}</div>}
      </div>
    </div>
  )
}
