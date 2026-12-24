import { isMac, keys } from './keys'
import type { QuickAsk } from '../shared/types'
import { getSettings, prompts, saveSettings, type PromptList } from './settings'

/**
 * Every shortcut, and what the user made of it. Keys are written as on a Mac, with ⌘ for Ctrl elsewhere;
 * two in a row, like “⌃⌘N U”, are pressed one after the other with the first ones held down.
 */
export interface Action {
  id: string
  name: string
  /** The usual keys on this system. */
  keys: string
  /** Works on the text, so only while the cursor is in it. */
  inText?: boolean
  /** Several keys in one row, or a key with a meaning of its own: not to be changed. */
  fixed?: boolean
}

const other = (mac: string, elsewhere: string) => (isMac ? mac : elsewhere)
const text = (id: string, name: string, keys: string): Action => ({ id, name, keys, inText: true })
const app = (id: string, name: string, keys: string): Action => ({ id, name, keys })
const fixed = (name: string, keys: string): Action => ({ id: name, name, keys, fixed: true })

/** Mostly the keys Google Docs uses. Its list: support.google.com/docs/answer/179738 */
const SHORTCUTS: { name: string; rows: Action[] }[] = [
  {
    name: 'Text',
    rows: [
      text('bold', 'Bold', '⌘B'),
      text('italic', 'Italic', '⌘I'),
      text('underline', 'Underline', '⌘U'),
      text('strike', 'Strikethrough', '⇧⌘S'),
      text('code', 'Inline code', '⌘E'),
      app('larger', 'Larger text', '⇧⌘.'),
      app('smaller', 'Smaller text', '⇧⌘,'),
      text('clear', 'Clear formatting', '⌘\\'),
      text('link', 'Link', '⌘K'),
      text('open-link', 'Open link', '⌥↩'),
      text('undo', 'Undo', '⌘Z'),
      text('redo', 'Redo', '⇧⌘Z'),
    ],
  },
  {
    name: 'Paragraphs',
    rows: [
      text('body', 'Body text', '⌥⌘0'),
      text('h1', 'Heading 1', '⌥⌘1'),
      text('h2', 'Heading 2', '⌥⌘2'),
      text('h3', 'Heading 3', '⌥⌘3'),
      text('h4', 'Heading 4', '⌥⌘4'),
      fixed('Heading 5, 6', '⌥⌘5–6'),
      text('numbered', 'Numbered list', '⇧⌘7'),
      text('bulleted', 'Bulleted list', '⇧⌘8'),
      text('checklist', 'Checklist', '⇧⌘9'),
      text('tick', 'Tick a checkbox', '⌥⌘↩'),
      fixed('Indent, outdent', other('⇥  ⇧⇥', 'Tab  Shift+Tab')),
      text('quote', 'Quote', '⇧⌘B'),
      text('footnote', 'Footnote', '⌥⌘F'),
    ],
  },
  {
    name: 'Review',
    rows: [
      text('suggesting', 'Suggesting on, off', '⇧⌘E'),
      text('comment', 'Comment', '⌥⌘M'),
      app('next-suggestion', 'Next suggestion', other('⌃⌘N U', '⌥⌘N U')),
      app('prev-suggestion', 'Previous suggestion', other('⌃⌘P U', '⌥⌘P U')),
      app('next-comment', 'Next comment', other('⌃⌘N C', '⌥⌘N C')),
      app('prev-comment', 'Previous comment', other('⌃⌘P C', '⌥⌘P C')),
    ],
  },
  {
    name: 'Agents',
    rows: [text('ask', 'Ask here', '⇧⌘K'), app('chat', 'Go to chat', '⌘J'), fixed('Send without waiting', '⌘↩')],
  },
  {
    name: 'Documents',
    rows: [
      app('open', 'Open document', '⌘O'),
      app('folder', 'Open folder', '⇧⌘O'),
      app('find', 'Find', '⌘F'),
      app('next-match', 'Next match', '⌘G'),
      app('prev-match', 'Previous match', '⇧⌘G'),
      fixed('Go to tab 1 to 9', other('⌃1–9', '⌥1–9')),
      app('prev-tab', 'Previous tab', other('⌃[', '⌥[')),
      app('next-tab', 'Next tab', other('⌃]', '⌥]')),
      app('close-tab', 'Close tab', other('⌃W', '⌥W')),
      app('settings', 'Settings', '⌘,'),
      app('shortcuts', 'This list', '⌘/'),
    ],
  },
]

/** A quick prompt. It has no keys until the user gives it some. */
export const promptAction = (list: PromptList, q: QuickAsk): Action => ({ id: `${list}:${q.id}`, name: q.name || 'New prompt', keys: '', inText: list === 'asks' })
const LISTS: PromptList[] = ['asks', 'docAsks']
const promptActions = () => LISTS.flatMap((l) => prompts(l).map((q) => promptAction(l, q)))

const BUILT_IN = SHORTCUTS.flatMap((g) => g.rows).filter((a) => !a.fixed)
const actions = () => [...BUILT_IN, ...promptActions()]
const action = (id: string) => BUILT_IN.find((a) => a.id === id)!

/** The whole list, with the quick prompts. */
export const shortcuts = () => SHORTCUTS.flatMap((g) => (g.name === 'Agents' ? [g, { name: 'Quick prompts', rows: promptActions() }] : [g]))

/** The keys an action has now; none is ''. */
export const keysOf = (a: Action) => (a.fixed ? a.keys : (getSettings().keys?.[a.id] ?? a.keys))
export const isChanged = (a: Action) => keysOf(a) !== a.keys
/** Whether an action, by name, still has its usual keys. */
export const isUsual = (id: string) => !isChanged(action(id))

/** An action's keys as this computer writes them. */
export const keysFor = (id: string) => keys(keysOf(action(id)))
export const keysForPrompt = (list: PromptList, q: QuickAsk) => keys(keysOf(promptAction(list, q)))
/** What a button is for, with its keys if it has any. */
export const withKeys = (name: string, id: string) => (keysFor(id) ? `${name} (${keysFor(id)})` : name)

// ---------- changing them ----------

/** Every press a shortcut is made of: ⌃⌘N U is ⌃⌘N, then ⌃⌘U. */
const presses = (combo: string) => {
  const [first, second] = combo.split(' ')
  return second ? [first, /^[⌃⌥⇧⌘]*/.exec(first)![0] + second] : [first]
}
const clash = (a: string, b: string) => {
  if (!a || !b) return false
  const [x, y] = [presses(a), presses(b)]
  return x.length > 1 && y.length > 1 ? a === b : x.some((p) => y.includes(p))
}

/** Why a combination cannot be used, or null when it can. */
export function refusal(combo: string): string | null {
  if (!/^[⌃⌥⇧]*⌘|^[⇧]*[⌃⌥]|^⇧?F\d+$/.test(combo)) return `Hold ${isMac ? '⌘, ⌥ or ⌃' : 'Ctrl or Alt'} as well.`
  if (/^(⌘[CXVA]|⇧⌘V)$/.test(combo)) return `${keys(combo)} is for copy and paste.`
  if (/^⌥⌘[56]$/.test(combo)) return `${keys(combo)} makes a smaller heading.`
  if ((isMac ? /^⌃[1-9]$/ : /^⌥[1-9]$/).test(combo)) return `${keys(combo)} goes to a tab.`
  return null
}

/** Give an action other keys, '' for none. Whatever had them goes without, and is returned. */
export async function assign(a: Action, combo: string): Promise<Action[]> {
  const lost = actions().filter((b) => b.id !== a.id && clash(keysOf(b), combo))
  const next = { ...getSettings().keys }
  for (const b of lost) next[b.id] = ''
  if (combo === a.keys) delete next[a.id]
  else next[a.id] = combo
  await saveSettings({ keys: next })
  return lost
}

// ---------- pressing them ----------

const NAMED: Record<string, string> = { Enter: '↩', Tab: '⇥', Backspace: '⌫', Delete: '⌦', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', ' ': 'Space', Escape: 'Esc' }
const PLACES: Record<string, string> = { Slash: '/', Backslash: '\\', BracketLeft: '[', BracketRight: ']', Minus: '-', Equal: '=', Comma: ',', Period: '.', Semicolon: ';', Quote: "'", Backquote: '`' }
const CODES: Record<string, number> = { '↩': 13, '⇥': 9, '/': 191, '\\': 220, '[': 219, ']': 221 }

/** The key itself, whatever Shift, ⌥ or the keyboard's language make of it. */
function keyOf(e: KeyboardEvent): string | null {
  if (NAMED[e.key]) return NAMED[e.key]
  if (/^F\d+$/.test(e.key)) return e.key
  const digit = /^Digit(\d)$/.exec(e.code)
  if (digit) return digit[1]
  if (/^[a-z]$/i.test(e.key)) return e.key.toUpperCase()
  const letter = /^Key([A-Z])$/.exec(e.code)
  if (letter) return letter[1]
  if (e.key.length === 1 && !e.altKey && !e.shiftKey) return e.key
  return PLACES[e.code] ?? null
}

/** What was pressed, written as above. Null for a modifier on its own, and for what types a letter. */
export function pressed(e: KeyboardEvent): string | null {
  if (['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'CapsLock'].includes(e.key)) return null
  // AltGr reads as Ctrl+Alt on Windows; the Windows key is not ours.
  if (!isMac && (e.metaKey || e.getModifierState('AltGraph'))) return null
  const key = keyOf(e)
  return key && `${isMac && e.ctrlKey ? '⌃' : ''}${e.altKey ? '⌥' : ''}${e.shiftKey ? '⇧' : ''}${(isMac ? e.metaKey : e.ctrlKey) ? '⌘' : ''}${key}`
}

/** Press keys on the user's behalf. */
function press(target: EventTarget, combo: string) {
  for (const p of presses(combo)) {
    const [, mods, k] = /^([⌃⌥⇧⌘]*)(.+)$/.exec(p)!
    const shiftKey = mods.includes('⇧')
    const letter = /^[A-Z]$/.test(k)
    const code = letter ? `Key${k}` : /^\d$/.test(k) ? `Digit${k}` : (Object.keys(PLACES).find((c) => PLACES[c] === k) ?? '')
    const key = letter ? (shiftKey ? k : k.toLowerCase()) : (Object.keys(NAMED).find((n) => NAMED[n] === k) ?? k)
    const main = mods.includes('⌘')
    target.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code,
        keyCode: CODES[k] ?? k.charCodeAt(0),
        shiftKey,
        altKey: mods.includes('⌥'),
        metaKey: isMac && main,
        ctrlKey: isMac ? mods.includes('⌃') : main,
        bubbles: true,
        cancelable: true,
        composed: true,
      } as KeyboardEventInit),
    )
  }
}

const run: Record<PromptList, (q: QuickAsk) => void> = { asks: () => {}, docAsks: () => {} }
/** What a quick prompt does when its keys are pressed. */
export const onPromptKeys = (list: PromptList, fn: (q: QuickAsk) => void) => void (run[list] = fn)

let recorder: ((e: KeyboardEvent) => void) | null = null
/** Hand every key press to `fn` instead, until called with null. */
export const record = (fn: typeof recorder) => void (recorder = fn)

/**
 * The parts of the app, and the editor's own library, listen for the usual keys. So a changed shortcut presses
 * those for the user, and the usual keys, once something else has their place, do nothing.
 */
window.addEventListener(
  'keydown',
  (e) => {
    if (!e.isTrusted) return
    const take = () => {
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    if (recorder) {
      take()
      return recorder(e)
    }
    if (!Object.keys(getSettings().keys ?? {}).length) return
    const combo = pressed(e)
    if (!combo) return
    const here = (a: Action) => !a.inText || !!(e.target as Element | null)?.closest?.('.prose, .ask-pop')
    const all = actions()
    const meant = all.find((a) => keysOf(a) === combo && here(a))
    if (meant && !isChanged(meant)) return
    if (meant) {
      take()
      for (const l of LISTS) for (const q of prompts(l)) if (promptAction(l, q).id === meant.id) return run[l](q)
      press(e.target ?? document.body, meant.keys)
    } else if (all.some((a) => a.keys === combo && isChanged(a) && here(a))) take()
  },
  true,
)
