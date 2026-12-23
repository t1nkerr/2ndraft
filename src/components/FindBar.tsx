import { keys } from '../keys'
import { useEffect, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { find, findNext, found } from '../editor/find'

/** Find in the document. `rev` changes when it is asked for again, to take the keyboard back. */
export function FindBar({ editor, rev, initial, onClose }: { editor: Editor; rev: number; initial: string; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null)
  const { hits, at } = found(editor)
  // Kept here: the editor's own copy reaches the page a frame late, too late for fast typing.
  const [query, setQuery] = useState(initial)
  const look = (text: string) => {
    setQuery(text)
    find(editor, text)
  }
  useEffect(() => {
    if (initial) look(initial)
    input.current?.focus()
    input.current?.select()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rev])
  return (
    <div className="find-bar" role="search">
      <Search size={14} />
      <input
        ref={input}
        value={query}
        placeholder="Find in document"
        aria-label="Find in document"
        onChange={(e) => look(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Enter') {
            e.preventDefault()
            findNext(editor, e.shiftKey ? -1 : 1)
          } else if (e.key === 'Escape') onClose()
        }}
      />
      <span className="find-count" role="status">
        {query && (hits.length ? `${at + 1} of ${hits.length}` : 'None')}
      </span>
      <button className="icon-btn" title={`Previous (${keys('⇧↩')})`} aria-label="Previous match" disabled={!hits.length} onClick={() => findNext(editor, -1)}>
        <ChevronUp size={15} />
      </button>
      <button className="icon-btn" title="Next (↩)" aria-label="Next match" disabled={!hits.length} onClick={() => findNext(editor, 1)}>
        <ChevronDown size={15} />
      </button>
      <button className="icon-btn" title="Close (Esc)" aria-label="Close find" onClick={onClose}>
        <X size={15} />
      </button>
    </div>
  )
}
