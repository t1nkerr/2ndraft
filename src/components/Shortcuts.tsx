import { useEffect } from 'react'
import { SHORTCUTS } from '../shortcuts'

/** Every keyboard shortcut, on ⌘/ as in Google Docs. */
export function Shortcuts({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="shortcuts" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" tabIndex={-1} ref={(el) => el?.focus()}>
        {SHORTCUTS.map((g) => (
          <section key={g.name}>
            <h2>{g.name}</h2>
            <dl>
              {g.rows.map(([what, how]) => (
                <div key={what}>
                  <dt>{what}</dt>
                  <dd>
                    <kbd>{how}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  )
}
