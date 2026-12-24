import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Folder, GripVertical, Keyboard, Minus, Moon, Plus, RotateCcw, Sun, Trash2, Type, X, Zap } from 'lucide-react'
import type { QuickAsk } from '../../shared/types'
import { confirm } from './Confirm'
import { Picker } from './Picker'
import { api } from './Sidebar'
import { FONTS, SIZES, fitSize, fontOf } from '../fonts'
import { keys } from '../keys'
import { prompts, saveSettings, useSettings, type PromptList } from '../settings'
import { assign, isChanged, keysOf, pressed, promptAction, record, refusal, shortcuts, type Action } from '../shortcuts'

/** What to show first: the shortcuts, or the prompts with the cursor in one of them (by id) or in a new one. */
export type SettingsAt = 'shortcuts' | 'prompts' | 'docPrompts' | { prompt: string | 'new' }

/** How the app and the documents in it are shown. */
interface Look {
  theme: 'light' | 'dark'
  setTheme: (theme: 'light' | 'dark') => void
  font: string
  setFont: (id: string) => void
  size: number
  setSize: (size: number) => void
}

export function SettingsWindow({ at, onClose, onFolders, look }: { look: Look; at: SettingsAt; onClose: () => void; /** Other folders are to be shown. */ onFolders: () => void }) {
  const [tab, setTab] = useState<'prompts' | 'shortcuts' | 'appearance' | 'folders'>(at === 'shortcuts' ? 'shortcuts' : 'prompts')
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !e.isComposing && onClose()
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="settings" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} ref={(el) => void (el && !el.contains(document.activeElement) && el.focus())}>
        <nav className="settings-nav" role="tablist" aria-label="Settings" aria-orientation="vertical">
          <h1>Settings</h1>
          <button role="tab" aria-selected={tab === 'prompts'} onClick={() => setTab('prompts')}>
            <Zap size={15} /> Quick prompts
          </button>
          <button role="tab" aria-selected={tab === 'shortcuts'} onClick={() => setTab('shortcuts')}>
            <Keyboard size={15} /> Shortcuts
          </button>
          <button role="tab" aria-selected={tab === 'appearance'} onClick={() => setTab('appearance')}>
            <Type size={15} /> Appearance
          </button>
          <button role="tab" aria-selected={tab === 'folders'} onClick={() => setTab('folders')}>
            <Folder size={15} /> Hidden folders
          </button>
        </nav>
        {tab === 'prompts' ? <Prompts at={at} /> : tab === 'shortcuts' ? <Shortcuts /> : tab === 'appearance' ? <Appearance {...look} /> : <Folders onChange={onFolders} />}
        <button className="icon-btn settings-close" title="Close (Esc)" aria-label="Close settings" onClick={onClose}>
          <X size={16} />
        </button>
      </div>
    </div>
  )
}

// ---------- appearance ----------

function Appearance({ theme, setTheme, font, setFont, size, setSize }: Look) {
  const sizes = SIZES.includes(size) ? SIZES : [...SIZES, size].sort((a, b) => a - b)
  return (
    <div className="settings-page" role="tabpanel" aria-label="Appearance">
      <h2 className="settings-title">Appearance</h2>
      <div className="settings-note">
        <p>How things look here. Your files stay the same.</p>
      </div>
      <div className="look">
        <span>Theme</span>
        <span className="look-theme" role="group" aria-label="Theme">
          <button aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>
            <Sun size={13} /> Light
          </button>
          <button aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>
            <Moon size={13} /> Dark
          </button>
        </span>
        <span>Font</span>
        <Picker className="look-font" label="Font" value={fontOf(font).id} choices={FONTS.map((f) => ({ id: f.id, name: f.name, font: f.family }))} onPick={setFont}>
          <span className="pill-value">{fontOf(font).name}</span>
        </Picker>
        <span>Text size</span>
        <span className="look-size">
          <button className="icon-btn" aria-label="Smaller text" disabled={fitSize(size - 1) === size} onClick={() => setSize(fitSize(size - 1))}>
            <Minus size={14} />
          </button>
          <Picker className="size-select" label="Text size" value={String(size)} choices={sizes.map((n) => ({ id: String(n), name: String(n) }))} onPick={(v) => setSize(Number(v))}>
            {size}
          </Picker>
          <button className="icon-btn" aria-label="Larger text" disabled={fitSize(size + 1) === size} onClick={() => setSize(fitSize(size + 1))}>
            <Plus size={14} />
          </button>
        </span>
      </div>
    </div>
  )
}

// ---------- shortcuts ----------

/** An action's keys: click, then press others. */
function Keys({ action: a, onNote }: { action: Action; onNote: (note: string | null) => void }) {
  const [changing, setChanging] = useState(false)
  const note = useRef(onNote)
  note.current = onNote
  const give = (combo: string) => {
    setChanging(false)
    assign(a, combo).then(
      (lost) => note.current(lost.length ? `${lost.map((l) => `“${l.name}”`).join(' and ')} no longer ${lost.length > 1 ? 'have' : 'has'} a shortcut.` : null),
      (e) => note.current(e.message),
    )
  }
  useEffect(() => {
    if (!changing) return
    note.current('Press the new keys. Esc cancels, Backspace removes the shortcut.')
    record((e) => {
      if (e.key === 'Escape') {
        setChanging(false)
        return note.current(null)
      }
      const combo = pressed(e)
      if (!combo) return
      if (combo === '⌫') return give('')
      const no = refusal(combo)
      if (no) note.current(no)
      else give(combo)
    })
    return () => record(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changing])
  if (a.fixed) return <kbd>{keys(a.keys)}</kbd>
  return (
    <>
      {a.keys && isChanged(a) && !changing && (
        <button className="key-reset" title={`Back to ${keys(a.keys)}`} aria-label={`Reset ${a.name}`} onClick={() => give(a.keys)}>
          <RotateCcw size={12} />
        </button>
      )}
      <button className={`key ${changing ? 'on' : ''}`} aria-label={`${a.name}: ${keys(keysOf(a)) || 'no shortcut'}. Change`} onClick={() => setChanging(true)} onBlur={() => setChanging(false)}>
        <kbd>{changing ? 'Press keys…' : keys(keysOf(a)) || 'None'}</kbd>
      </button>
    </>
  )
}

function Shortcuts() {
  useSettings()
  const [note, setNote] = useState<string | null>(null)
  const groups = shortcuts()
  return (
    <div className="settings-page shortcuts" role="tabpanel" aria-label="Shortcuts">
      <h2 className="settings-title">Shortcuts</h2>
      <div className="settings-note">
        <p role="status">{note ?? 'Click a shortcut to change it.'}</p>
        {groups.some((g) => g.rows.some(isChanged)) && (
          <button className="btn small" onClick={() => saveSettings({ keys: {} }).then(() => setNote(null), (e) => setNote(e.message))}>
            Reset all
          </button>
        )}
      </div>
      <div className="shortcuts-list">
        {groups.map((g) => (
          <section key={g.name}>
            <h3>{g.name}</h3>
            <dl>
              {g.rows.map((a) => (
                <div key={a.id}>
                  <dt>{a.name}</dt>
                  <dd>
                    <Keys action={a} onNote={setNote} />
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

// ---------- hidden folders ----------

function Switch({ name, on, onChange }: { name: string; on: boolean | 'mixed'; onChange: (on: boolean) => void }) {
  return (
    <button className="switch-row" role="switch" aria-checked={on === true} onClick={() => onChange(on !== true)}>
      <span>{name}</span>
      <span className={`switch ${on === true ? 'on' : on ? 'some' : ''}`} />
    </button>
  )
}

function Folders({ onChange }: { onChange: () => void }) {
  const on = useSettings().folders ?? []
  const [found, setFound] = useState<string[] | null>(null)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    let gone = false
    api<{ folders: string[] }>('/api/hidden').then((r) => !gone && setFound(r.folders), (e) => !gone && setNote(e.message))
    return () => void (gone = true)
    // One that is shown can have others in it.
  }, [on.join('/')])
  // What was chosen in another workspace stays as it is.
  const show = (names: string[], yes: boolean) => saveSettings({ folders: [...on.filter((f) => !names.includes(f)), ...(yes ? names : [])] }).then(onChange, (e) => setNote(e.message))
  const many = found?.filter((f) => on.includes(f)).length ?? 0
  return (
    <div className="settings-page" role="tabpanel" aria-label="Hidden folders">
      <h2 className="settings-title">Hidden folders</h2>
      <div className="settings-note">
        <p role="status">{note ?? (found?.length === 0 ? 'No hidden folder here has documents in it.' : 'Choose which to show in the left panel.')}</p>
      </div>
      {!!found?.length && (
        <div className="switches">
          {found.length > 1 && <Switch name="All" on={many === found.length || (many > 0 && 'mixed')} onChange={(yes) => show(found, yes)} />}
          {found.map((f) => (
            <Switch key={f} name={f} on={on.includes(f)} onChange={(yes) => show([f], yes)} />
          ))}
        </div>
      )}
    </div>
  )
}

// ---------- quick prompts ----------

const blank = (): QuickAsk => ({ id: crypto.randomUUID(), name: '' })
/** As they are kept: without one that was added and left empty, and none without a name. */
const kept = (asks: QuickAsk[]) => asks.filter((a) => a.name.trim() || a.more?.trim()).map((a) => ({ ...a, name: a.name.trim() || 'Untitled', more: a.more?.trim() || undefined }))

function Prompts({ at }: { at: SettingsAt }) {
  const first = typeof at === 'object' ? at.prompt : null
  const whole = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (at === 'docPrompts') whole.current?.scrollIntoView({ block: 'start' })
  }, [at])
  return (
    <div className="settings-page prompts" role="tabpanel" aria-label="Quick prompts">
      <h2 className="settings-title">Quick prompts</h2>
      <Rows list="asks" title="Selected text" where="Select text, then click Ask." first={first} />
      <div ref={whole}>
        <Rows list="docAsks" title="Chat" where={<>Click <Zap size={12} aria-label="the lightning bolt" /> or type / in the chat.</>} first={first === 'new' ? null : first} />
      </div>
    </div>
  )
}

/** One row each, in the order they are shown in. */
function Rows({ list, title, where, first }: { list: PromptList; title: string; where: ReactNode; first: string | 'new' | null }) {
  useSettings()
  const [asks, setAsks] = useState(() => (first === 'new' ? [...prompts(list), blank()] : prompts(list)))
  /** The one to put the cursor in when it appears. */
  const [fresh, setFresh] = useState(() => (first === 'new' ? asks.at(-1)!.id : first))
  const [note, setNote] = useState<string | null>(null)
  /** The row whose handle is held, which makes it one that can be dragged; the text boxes stay selectable. */
  const [held, setHeld] = useState<string | null>(null)

  // Saved as it is typed, like the documents.
  const unsaved = useRef<QuickAsk[] | null>(null)
  const timer = useRef(0)
  const save = () => {
    clearTimeout(timer.current)
    const next = unsaved.current
    unsaved.current = null
    if (next) return saveSettings({ [list]: kept(next) }).catch((e) => setNote(e.message))
  }
  const change = (next: QuickAsk[]) => {
    setAsks(next)
    unsaved.current = next
    clearTimeout(timer.current)
    timer.current = window.setTimeout(save, 300)
  }
  useEffect(() => () => void save(), [])

  const edit = (id: string, patch: Partial<QuickAsk>) => change(asks.map((a) => (a.id === id ? { ...a, ...patch } : a)))
  const add = () => {
    const a = blank()
    setAsks([...asks.filter((x) => x.name || x.more), a])
    setFresh(a.id)
  }
  const move = (id: string, to: number) => {
    const from = asks.findIndex((a) => a.id === id)
    if (from < 0 || from === to || to < 0 || to >= asks.length) return
    const next = asks.filter((a) => a.id !== id)
    next.splice(to, 0, asks[from])
    change(next)
  }
  const remove = async (a: QuickAsk) => {
    const empty = !a.name.trim() && !a.more?.trim()
    if (empty || (await confirm(`Delete “${a.name.trim() || 'Untitled'}”?`, 'Delete'))) change(asks.filter((x) => x !== a))
  }

  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      <p role="status">{note ?? where}</p>
      {asks.length > 0 && (
        <div className="prompt-row prompt-head" aria-hidden>
          <span />
          <span>Name</span>
          <span>Instructions</span>
          <span>Shortcut</span>
        </div>
      )}
      <ul>
        {asks.map((a, i) => (
          <li
            key={a.id}
            className={`prompt-row ${held === a.id ? 'held' : ''}`}
            aria-label={a.name || 'New prompt'}
            draggable={held === a.id}
            onDragStart={(e) => {
              e.dataTransfer.effectAllowed = 'move'
              e.dataTransfer.setData('text/plain', a.name)
            }}
            onDragOver={(e) => {
              if (!held) return
              e.preventDefault()
              // Only past the middle of a taller row, or the two would keep changing places.
              const r = e.currentTarget.getBoundingClientRect()
              const from = asks.findIndex((x) => x.id === held)
              if (from < i ? e.clientY > r.top + r.height / 2 : e.clientY < r.top + r.height / 2) move(held, i)
            }}
            onDrop={(e) => e.preventDefault()}
            onDragEnd={() => setHeld(null)}
          >
            <button
              className="prompt-grip"
              title="Drag to reorder"
              aria-label={`Move ${a.name || 'New prompt'}: up and down arrows`}
              onPointerDown={() => setHeld(a.id)}
              onPointerUp={() => setHeld(null)}
              onKeyDown={(e) => {
                const step = { ArrowUp: -1, ArrowDown: 1 }[e.key]
                if (!step) return
                e.preventDefault()
                move(a.id, i + step)
              }}
            >
              <GripVertical size={14} />
            </button>
            <input autoFocus={fresh === a.id} value={a.name} maxLength={40} placeholder="Name" aria-label="Name" onChange={(e) => edit(a.id, { name: e.target.value })} />
            <textarea value={a.more ?? ''} rows={1} maxLength={20000} placeholder="Optional" aria-label="Instructions" onChange={(e) => edit(a.id, { more: e.target.value })} />
            <span className="prompt-keys">
              <Keys action={promptAction(list, a)} onNote={setNote} />
            </span>
            <button className="icon-btn" title="Delete" aria-label={`Delete ${a.name || 'New prompt'}`} onClick={() => remove(a)}>
              <Trash2 size={14} />
            </button>
          </li>
        ))}
      </ul>
      <div className="prompt-add">
        <button className="btn small" onClick={add}>
          <Plus size={13} /> Add prompt
        </button>
      </div>
    </section>
  )
}
