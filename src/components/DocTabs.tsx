import { useEffect, useState } from 'react'
import { useSession, type Session } from '../session'
import { stem } from './Sidebar'
import { Tabs } from './Tabs'

/** For documents of the same name, the nearest folders that tell them apart. */
function hints(paths: string[]): Map<string, string> {
  const out = new Map<string, string>()
  const name = (p: string) => p.slice(p.lastIndexOf('/') + 1)
  for (const p of paths) {
    const same = paths.filter((q) => q !== p && name(q) === name(p))
    if (!same.length) continue
    const dirs = p.split('/').slice(0, -1)
    let n = 1
    const tail = (q: string) => q.split('/').slice(0, -1).slice(-n).join('/')
    while (n < dirs.length && same.some((q) => tail(q) === tail(p))) n++
    out.set(p, tail(p) || 'top')
  }
  return out
}

export function DocTabs({ session }: { session: Session }) {
  const docs = useSession(session, (s) => s.docs)
  const current = useSession(session, (s) => s.doc)
  const [, tick] = useState(0)
  // Each document says for itself when it has suggestions or something to save.
  useEffect(() => {
    const offs = docs.map((d) => d.subscribe(() => tick((n) => n + 1)))
    return () => offs.forEach((off) => off())
  }, [docs])
  const hint = hints(docs.map((d) => d.path))
  return (
    <Tabs
      label="Open documents"
      active={current?.path ?? null}
      onSelect={(p) => session.openDoc(p)}
      onClose={(keys) => session.closeDocs(keys)}
      onMove={(a, b) => session.moveDoc(a, b)}
      actions={(p) => [{ label: 'Copy path', run: () => void navigator.clipboard.writeText(p) }]}
      tabs={docs.map((d) => ({
        key: d.path,
        label: stem(d.path.slice(d.path.lastIndexOf('/') + 1)),
        hint: hint.get(d.path),
        tip: d.path,
        dot: d.snapshot.status === 'unsaved',
        badge: d.snapshot.pending > 0 && (
          <span className="tab-count" title={`${d.snapshot.pending} to review`}>
            {d.snapshot.pending}
          </span>
        ),
      }))}
    />
  )
}
