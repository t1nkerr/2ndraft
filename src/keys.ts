export const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

/** Whether the key that goes with letters for shortcuts is down: ⌘ on a Mac, Ctrl elsewhere. */
export const mod = (e: { metaKey: boolean; ctrlKey: boolean }) => (isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)

/** A shortcut as this computer writes it: ⇧⌘Z on a Mac, Ctrl+Shift+Z elsewhere. */
export function keys(mac: string): string {
  if (isMac) return mac
  const [, mods, key] = /^([⌃⌥⇧⌘]*)-?(.*)$/.exec(mac)!
  const names = [['⌘', 'Ctrl'], ['⌃', 'Ctrl'], ['⌥', 'Alt'], ['⇧', 'Shift']]
  return [...names.filter(([s]) => mods.includes(s)).map(([, n]) => n), key === '↩' ? 'Enter' : key].join('+')
}
