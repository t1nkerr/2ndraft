import { isMac, mod } from './keys'
import { isUsual, keysFor, onPromptKeys, withKeys } from './shortcuts'
import { loadSettings, useSettings } from './settings'
import type { AgentId } from '../shared/agents'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { getHTMLFromFragment } from '@tiptap/core'
import { PanelLeft, PanelRight, Ellipsis, Copy, FileDown, Moon, Sun, CloudOff, Keyboard, Settings as SettingsIcon } from 'lucide-react'
import type { EditMode } from '../shared/types'
import { Session, useSession, untouched } from './session'
import * as docApi from './editor/doc'
import { EditorPane } from './components/EditorPane'
import { Pen } from './components/Logo'
import { ChatPanel, closeChats } from './components/Chat'
import { Confirm } from './components/Confirm'
import { DocTabs } from './components/DocTabs'
import { Menu } from './components/Menu'
import { QuickOpen } from './components/QuickOpen'
import { SettingsWindow, type SettingsAt } from './components/Settings'
import { Sidebar, type WorkspaceState } from './components/Sidebar'
import { FolderPicker } from './components/FolderPicker'
import { api } from './api'
import { Start } from './components/Start'
import { FONTS, fitSize, fontOf } from './fonts'

const session = new Session()
;(window as any).__2ndraft = { session, doc: docApi }

function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem('2ndraft.' + key)
      return raw === null ? initial : (JSON.parse(raw) as T)
    } catch {
      return initial
    }
  })
  const set = useCallback(
    (v: T) => {
      setValue(v)
      try {
        localStorage.setItem('2ndraft.' + key, JSON.stringify(v))
      } catch {}
    },
    [key],
  )
  return [value, set]
}

/** The edge between two columns: drag to resize, double-click for the usual width. */
function Edge({ side, width, usual, min, max, onWidth }: { side: 'left' | 'right'; width: number; usual: number; min: number; max: () => number; onWidth: (w: number) => void }) {
  const [dragging, setDragging] = useState(false)
  const from = useRef({ x: 0, w: 0 })
  const fit = (w: number) => Math.round(Math.max(min, Math.min(max(), w)))
  return (
    <div
      className={`edge edge-${side} ${dragging ? 'on' : ''}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={side === 'left' ? 'Resize the document list' : 'Resize the chat'}
      onDoubleClick={() => onWidth(usual)}
      onPointerDown={(e) => {
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        from.current = { x: e.clientX, w: width }
        setDragging(true)
      }}
      onPointerMove={(e) => {
        if (dragging) onWidth(fit(from.current.w + (e.clientX - from.current.x) * (side === 'left' ? 1 : -1)))
      }}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
    />
  )
}

/** How long a panel takes to slide. The same as --slide in the styles. */
const SLIDE = 220

/** Whether something that was just switched is still sliding to its place. */
function useMoving(on: boolean): boolean {
  const [was, setWas] = useState(on)
  useEffect(() => {
    if (was === on) return
    const t = setTimeout(() => setWas(on), SLIDE)
    return () => clearTimeout(t)
  }, [was, on])
  return was !== on
}

export default function App() {
  const settings = useSettings()
  const docs = useSession(session, (s) => s.docs)
  const awake = useSession(session, (s) => s.awake)
  const doc = useSession(session, (s) => s.doc)
  const online = useSession(session, (s) => s.online)
  const review = useSession(session, (s) => s.review)
  const [ws, setWs] = useState<WorkspaceState | null>(null)
  const wsRef = useRef<WorkspaceState | null>(null)
  wsRef.current = ws
  const [picking, setPicking] = useState(false)
  const [finding, setFinding] = useState(false)
  const [setting, setSetting] = useState<SettingsAt | null>(null)
  const closeSettings = useCallback(() => {
    setSetting(null)
    // Back to the ask box, when that is where it was opened from.
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.editor-pane:not(.behind) .ask-row input')?.focus())
  }, [])
  const [sidebarOpen, setSidebarOpen] = useStored('sidebar', true)
  const [chatOpen, setChatOpen] = useStored('chat', true)
  const [sideWidth, setSideWidth] = useStored('sideWidth', 236)
  const [chatWidth, setChatWidth] = useStored('chatWidth', 420)
  const [theme, setTheme] = useStored<'light' | 'dark'>('theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
  const [font, setFont] = useStored('typeface', FONTS[0].id)
  /** The user's own text size; until there is one, each font has its usual. */
  const [ownSize, setSize] = useStored<number | null>('textSize', null)
  const size = ownSize ?? fontOf(font).size
  const [userMode, setUserMode] = useStored<EditMode>('userMode', 'direct')
  const [models, setModels] = useStored<Partial<Record<AgentId, string>>>('models', {})
  const [efforts, setEfforts] = useStored<Partial<Record<AgentId, string>>>('efforts', {})
  const [agent, setAgent] = useStored<AgentId>('agent', 'claude')
  const [toast, setToast] = useState<string | null>(null)
  const [chatFocusRev, setChatFocusRev] = useState(0)
  const [windowWidth, setWindowWidth] = useState(window.innerWidth)
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  session.models = models
  session.efforts = efforts
  session.agent = agent

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    document.documentElement.style.setProperty('--doc-font', fontOf(font).family)
    document.documentElement.style.setProperty('--doc-size', `${size}px`)
  }, [theme, font, size])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const step = { Period: 1, Comma: -1 }[e.code]
      if (!step || !mod(e) || !e.shiftKey || e.altKey) return
      e.preventDefault()
      setSize(fitSize(size + step))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [size, setSize])

  const notify = useCallback((message: string) => {
    setToast(message)
    window.setTimeout(() => setToast((t) => (t === message ? null : t)), 3500)
  }, [])
  const useChat = useCallback(() => setChatOpen(true), [setChatOpen])
  const focusChat = useCallback(() => {
    setChatOpen(true)
    setChatFocusRev((n) => n + 1)
  }, [setChatOpen])

  const enter = useCallback((state: WorkspaceState) => {
    const began = wsRef.current?.first
    setWs(state)
    if (state.first) return
    // Before there were tabs, only the last document of each folder was remembered.
    let last: string | null = null
    try {
      last = JSON.parse(localStorage.getItem('2ndraft.lastDocs') || '{}')[state.workspace] ?? null
    } catch {}
    session.restore(state.workspace, last ?? (began || state.docs === 1 ? state.start : null))
  }, [])
  const refresh = useCallback(async () => {
    const state = await api<WorkspaceState>('/api/state')
    // The first folder may have been opened in another window.
    if (wsRef.current?.first) enter(state)
    else setWs(state)
  }, [enter])

  /** Open another folder, with the documents and chats that were open in it. */
  const switchFolder = useCallback(
    async (path: string) => {
      if (path !== wsRef.current?.workspace) {
        await session.leave()
        try {
          await api('/api/workspace', { path })
        } finally {
          enter(await api<WorkspaceState>('/api/state'))
        }
      }
      setPicking(false)
    },
    [enter],
  )

  useEffect(() => {
    session.onError = notify
    session.onFolderChange = () => void refresh().catch(() => {})
    api<WorkspaceState>('/api/state')
      .then(enter)
      .catch((e) => notify(e.message))
    loadSettings().catch((e) => notify(e.message))
    const onFocus = () => {
      void refresh().catch(() => {})
      void loadSettings().catch(() => {})
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [enter, notify, refresh])

  // Two keys in a row with the others held down, as in Google Docs: N or P, then U for a suggestion or C for a comment.
  // Taken before the editor sees them: on Windows it has Ctrl+Alt+C for a code block.
  useEffect(() => {
    let way: 1 | -1 | 0 = 0
    const onKey = (e: KeyboardEvent) => {
      if (['Control', 'Meta', 'Alt'].includes(e.key)) return
      const first = way
      way = 0
      // AltGr, which types letters on many keyboards, reads as Ctrl+Alt on Windows.
      if (e.shiftKey || !e.ctrlKey || !(isMac ? e.metaKey : e.altKey) || e.getModifierState('AltGraph') || !session.doc) return
      // Pressed by the user, only while these are still the keys for it.
      const on = (id: string) => !e.isTrusted || isUsual(id)
      if (e.code === 'KeyN') way = 1
      else if (e.code === 'KeyP') way = -1
      else if (first && e.code === 'KeyU' && on(first > 0 ? 'next-suggestion' : 'prev-suggestion')) session.doc.review(first > 0 ? 'next' : 'prev')
      else if (first && e.code === 'KeyC' && on(first > 0 ? 'next-comment' : 'prev-comment')) session.doc.onComment(first)
      else return
      e.preventDefault()
      e.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])

  // Which side was last clicked or typed in.
  const inChat = useRef(false)
  useEffect(() => {
    const note = (e: Event) => {
      const el = e.target instanceof Element ? e.target : null
      if (el?.closest('.chat')) inChat.current = true
      else if (el?.closest('.main, .topbar, .sidebar')) inChat.current = false
    }
    window.addEventListener('pointerdown', note, true)
    window.addEventListener('focusin', note, true)
    return () => {
      window.removeEventListener('pointerdown', note, true)
      window.removeEventListener('focusin', note, true)
    }
  }, [])

  /** Close the chat or the document, whichever is in use. When nothing is left the window stays: closing it would quit the app. */
  const closeTab = useCallback(() => {
    const { doc, chat, chats } = session
    if (doc && !(inChat.current && document.querySelector('.chat'))) session.closeDocs([doc.path])
    else if (chat && !(chats.length === 1 && untouched(chat))) {
      void closeChats(session, [chat.key]).then(focusChat)
    }
  }, [focusChat])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Find looks in the document, not in the page around it. Asked for again from the find bar, the browser's own opens.
      if (mod(e) && !e.altKey && session.doc) {
        const again = !!(e.target as Element | null)?.closest?.('.find-bar')
        const step = e.key.toLowerCase() === 'g' ? (e.shiftKey ? -1 : 1) : undefined
        if (step || (e.key === 'f' && !again)) {
          e.preventDefault()
          return session.doc.onFind(step)
        }
      }
      if (mod(e) && !e.altKey && e.shiftKey && e.key.toLowerCase() === 'o') {
        e.preventDefault()
        return setPicking(true)
      }
      if (wsRef.current?.first) return
      if (e.shiftKey || (isMac && e.altKey)) return
      let done = true
      if (mod(e) && !e.altKey) {
        if (e.key === 'l' || e.key === 'j') focusChat()
        else if (e.key === 'o') setFinding(true)
        else if (e.key === '/') setSetting((on) => (on ? null : 'shortcuts'))
        else if (e.key === ',') setSetting((on) => (on ? null : 'prompts'))
        else if (e.key === 'w') closeTab()
        else if (e.key === 's') notify('Every change is saved as you type.')
        else done = false
      } else if (isMac ? e.ctrlKey : e.altKey && !e.ctrlKey && !e.metaKey) {
        // The browser keeps ⌘W and ⌘1–9 (Ctrl on Windows) for its own tabs; with ⌃ (there Alt) they are ours.
        // Only in a window of its own, as an app, does 2ndraft get ⌘W.
        const at = session.doc ? session.docs.indexOf(session.doc) : -1
        const n = session.docs.length
        const go = (i: number) => session.docs[i] && session.openDoc(session.docs[i].path)
        if (/^[1-9]$/.test(e.key)) go(Number(e.key) - 1)
        else if (e.key === '[' && n) go((at - 1 + n) % n)
        else if (e.key === ']' && n) go((at + 1) % n)
        else if (e.key === 'w') closeTab()
        else done = false
      } else done = false
      if (done) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [closeTab, focusChat, notify])

  useEffect(() => {
    onPromptKeys('docAsks', (q) => {
      if (!session.doc) return notify('Open a document first.')
      session.askWhole(q)
      useChat()
    })
    return () => onPromptKeys('docAsks', () => {})
  }, [notify, useChat])

  // A file dropped where nothing takes it must not replace the page.
  useEffect(() => {
    const hold = (e: DragEvent) => {
      if (e.defaultPrevented || !e.dataTransfer?.types.includes('Files')) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'none'
    }
    window.addEventListener('dragover', hold)
    window.addEventListener('drop', hold)
    return () => {
      window.removeEventListener('dragover', hold)
      window.removeEventListener('drop', hold)
    }
  }, [])

  const openDoc = useCallback((path: string, isNew = false) => void session.openDoc(path, { focus: isNew }), [])
  const renameDoc = useCallback(
    async (from: string, to: string) => {
      await session.docs.find((d) => d.path === from)?.flush()
      const r = await api<{ path: string }>('/api/rename', { from, to })
      session.renamedDoc(from, r.path)
      await refresh()
    },
    [refresh],
  )
  const deleteDoc = useCallback(
    async (path: string) => {
      await session.docs.find((d) => d.path === path)?.flush()
      await api('/api/delete', { path })
      session.closeDocs([path], false)
      await refresh()
    },
    [refresh],
  )
  const openSettings = useCallback(() => setSetting('prompts'), [])
  const chooseFolder = useCallback(() => setPicking(true), [])
  const onSwitch = useCallback((path: string) => void switchFolder(path).catch((e) => notify(e.message)), [switchFolder, notify])

  const docMenu = useMemo(() => {
    const copyRich = async () => {
      const editor = session.doc?.editor
      if (!editor) return
      const html = getHTMLFromFragment(docApi.proposed(editor.state).doc.content, editor.schema)
      const md = docApi.getMarkdown(editor, '')
      await navigator.clipboard.write([
        new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([md], { type: 'text/plain' }) }),
      ])
      notify('Copied as rich text. Paste into Google Docs, email or anywhere else.')
    }
    const copyMarkdown = async () => {
      const editor = session.doc?.editor
      if (!editor) return
      await navigator.clipboard.writeText(docApi.getMarkdown(editor, ''))
      notify('Copied as Markdown.')
    }
    const word = async () => {
      const d = session.doc
      if (!d) return
      await d.flush()
      location.href = `/api/export?path=${encodeURIComponent(d.path)}`
    }
    return (
      <Menu
        button={() => (
          <button className="icon-btn" title="More" aria-label="More">
            <Ellipsis size={18} />
          </button>
        )}
      >
        {(close) => {
          const run = (fn: () => Promise<void>) => () => {
            close()
            fn().catch((e) => notify(e.message))
          }
          return (
            <>
              <button onClick={run(copyRich)}>
                <Copy size={14} /> Copy as rich text
              </button>
              <button onClick={run(copyMarkdown)}>
                <Copy size={14} /> Copy as Markdown
              </button>
              <button onClick={run(word)}>
                <FileDown size={14} /> Download as Word
              </button>
              <hr />
              <button
                onClick={() => {
                  close()
                  setSetting('prompts')
                }}
              >
                <SettingsIcon size={14} /> Settings <kbd>{keysFor('settings')}</kbd>
              </button>
              <button
                onClick={() => {
                  close()
                  setSetting('shortcuts')
                }}
              >
                <Keyboard size={14} /> Keyboard shortcuts <kbd>{keysFor('shortcuts')}</kbd>
              </button>
              <button onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
                {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />} {theme === 'dark' ? 'Light appearance' : 'Dark appearance'}
              </button>
            </>
          )
        }}
      </Menu>
    )
  }, [theme, notify, setTheme, settings])

  // Folded, the workspace shows over the page while the pointer is on its button or on it.
  const [peeking, setPeeking] = useState(false)
  const peekTimer = useRef(0)
  const folding = useMoving(sidebarOpen)
  const leaving = useMoving(peeking)
  // Kept open from there, it stays where it is and the page makes room.
  const [kept, setKept] = useState(false)
  const peekBox = useRef<HTMLDivElement>(null)
  const peek = (on: boolean) => {
    clearTimeout(peekTimer.current)
    peekTimer.current = window.setTimeout(() => {
      // Not while something is being named in it.
      if (!on && peekBox.current?.contains(document.activeElement) && document.activeElement instanceof HTMLInputElement) return
      setPeeking(on)
    }, on ? 100 : 200)
  }
  const sidebar = (top: ReactNode) => (
    <Sidebar ws={ws} review={review} current={doc?.path ?? null} onOpen={openDoc} onRename={renameDoc} onDelete={deleteDoc} refresh={refresh} onError={notify} onChooseFolder={chooseFolder} onSettings={openSettings} onSwitch={onSwitch} top={top} />
  )
  const sideToggle = (
    <>
      <Pen />
      <button
        className="icon-btn"
        aria-label="Toggle workspace"
        aria-pressed={sidebarOpen}
        onPointerEnter={(e) => !sidebarOpen && e.pointerType === 'mouse' && peek(true)}
        onPointerLeave={() => !sidebarOpen && peek(false)}
        onClick={() => {
          clearTimeout(peekTimer.current)
          setKept(peeking)
          setPeeking(false)
          setSidebarOpen(!sidebarOpen)
        }}
      >
        <PanelLeft size={17} />
      </button>
    </>
  )
  const chatToggle = (
    <button className="icon-btn" title={withKeys('Chat', 'chat')} aria-label="Toggle chat" aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)}>
      <PanelRight size={17} />
    </button>
  )
  // With no document open the chat has the window to itself.
  const alone = !docs.length
  const showChat = chatOpen || alone
  // What the browser draws around the window's buttons is as the bar beside them.
  useEffect(() => {
    const color = getComputedStyle(document.documentElement).getPropertyValue(showChat && !alone ? '--panel' : '--bg').trim()
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', color)
  }, [theme, showChat, alone])
  // When the window is small the chat gives way first: the document keeps a readable width.
  const room = Math.max(300, windowWidth - (sidebarOpen ? sideWidth : 0) - 600)
  const shownChat = Math.min(chatWidth, room)
  const columns = [`${sidebarOpen ? sideWidth : 0}px`, !alone && 'minmax(0, 1fr)', showChat && (alone ? 'minmax(0, 1fr)' : `${shownChat}px`)].filter(Boolean).join(' ')

  if (ws?.first)
    return (
      <>
        <Start onOpen={() => setPicking(true)} />
        {picking && <FolderPicker onClose={() => setPicking(false)} onPick={switchFolder} />}
      </>
    )
  return (
    <div className={`app ${alone ? 'alone' : ''} ${folding ? 'folding' : ''}`} style={{ gridTemplateColumns: columns } as CSSProperties}>
      {/* One bar over the workspace and the document. */}
      {!alone && (
        <header className="topbar">
          {sideToggle}
          <DocTabs session={session} />
          {!chatOpen && chatToggle}
        </header>
      )}
      {(sidebarOpen || folding || peeking || leaving) && (
        <div
          ref={peekBox}
          className={`col side ${sidebarOpen || (folding && !peeking) ? (folding && kept && sidebarOpen ? 'kept' : '') : `peek ${peeking ? '' : 'out'}`}`}
          style={{ '--side': `${sideWidth}px` } as CSSProperties}
          onPointerEnter={() => !sidebarOpen && !folding && peek(true)}
          onPointerLeave={() => !sidebarOpen && peek(false)}
        >
          {sidebar(alone && (sidebarOpen || folding) ? sidebarOpen ? sideToggle : <span /> : null)}
          {sidebarOpen && <Edge side="left" width={sideWidth} usual={236} min={180} max={() => 420} onWidth={setSideWidth} />}
        </div>
      )}

      {!alone && (
        <main className="main">
          <div className="panes">
            {/* In the order they were first shown, not that of the tabs: moving an editor in the page loses its scroll position. */}
            {[...awake].map((d) => (
              <EditorPane key={d.path} session={session} doc={d} active={d === doc} userMode={userMode} setUserMode={setUserMode} onSettings={setSetting} onUseChat={useChat} onError={notify} menu={docMenu} />
            ))}
          </div>
        </main>
      )}

      {showChat && (
        <div className="col chat-col">
          <ChatPanel
            session={session}
            ws={ws}
            alone={alone}
            lead={alone && !sidebarOpen ? sideToggle : null}
            onError={notify}
            onFind={() => setFinding(true)}
            onSettings={setSetting}
            tail={
              alone ? (
                <button className="icon-btn" title={theme === 'dark' ? 'Light appearance' : 'Dark appearance'} aria-label="Switch appearance" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
                  {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
                </button>
              ) : (
                chatToggle
              )
            }
            models={models}
            setModels={setModels}
            efforts={efforts}
            setEfforts={setEfforts}
            setAgent={setAgent}
            focusRev={chatFocusRev}
          />
          {!alone && <Edge side="right" width={shownChat} usual={420} min={300} max={() => room} onWidth={setChatWidth} />}
        </div>
      )}

      {setting && <SettingsWindow at={setting} onClose={closeSettings} onFolders={refresh} look={{ theme, setTheme, font, setFont, size, setSize }} />}
      {finding && <QuickOpen session={session} onClose={() => setFinding(false)} onOpen={openDoc} />}
      {picking && <FolderPicker onClose={() => setPicking(false)} onPick={switchFolder} />}
      <Confirm />
      {!online && ws && (
        <div className="offline" role="status">
          <CloudOff size={14} /> 2ndraft’s server is not running. What you type is kept here and saved when it is back.
        </div>
      )}
      {toast && (
        <div className="toast" role="status">
          {toast}
        </div>
      )}
    </div>
  )
}
