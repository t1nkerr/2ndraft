import { useSyncExternalStore } from 'react'
import type { QuickAsk, Settings } from '../shared/types'
import { api } from './api'

/** Which prompts: for selected text, shown in the ask box, or for the whole document, shown in the chat. */
export type PromptList = 'asks' | 'docAsks'

/** The quick prompts, until the user changes them. */
export const USUAL: Record<PromptList, QuickAsk[]> = {
  asks: [
    { id: 'unslop', name: 'Unslop', more: 'Unslop this.' },
    { id: 'shorten', name: 'Shorten', more: 'Make this tighter without losing the point.' },
    { id: 'grammar', name: 'Fix grammar', more: 'Fix grammar, spelling and punctuation only. Change nothing else.' },
    { id: 'critique', name: 'Critique', more: 'What is weak about this passage? Tell me in the chat, do not edit.' },
  ],
  docAsks: [
    { id: 'feedback', name: 'Give feedback', more: 'Give me honest feedback on this draft.' },
    { id: 'tighten', name: 'Tighten', more: 'Tighten this up without changing my voice.' },
    { id: 'opening', name: 'Stronger opening', more: 'Suggest a stronger opening.' },
  ],
}

/** What the user has set. Kept by the server, so it is the same in every browser. */
let settings: Settings = {}
let rev = 0
const listeners = new Set<() => void>()

const set = (next: Settings) => {
  settings = next
  rev++
  for (const l of listeners) l()
}

export const getSettings = () => settings
export const prompts = (list: PromptList) => settings[list] ?? USUAL[list]
/** What a prompt sends: its instructions. The name is only what it is called. */
export const promptText = (q: QuickAsk) => q.more ?? q.name
export const quickAsks = () => prompts('asks')

/** Draws the component again when a setting changes. */
export const useSettings = () =>
  useSyncExternalStore((l) => {
    listeners.add(l)
    return () => listeners.delete(l)
  }, getSettings)

export async function loadSettings() {
  const at = rev
  const next = await api<Settings>('/api/settings')
  // Something was changed here meanwhile: that is newer.
  if (at === rev && JSON.stringify(next) !== JSON.stringify(settings)) set(next)
}

export async function saveSettings(patch: Settings) {
  const before = settings
  set({ ...settings, ...patch })
  const mine = rev
  try {
    await api('/api/settings', patch)
  } catch (e) {
    if (rev === mine) set(before)
    throw e
  }
}
