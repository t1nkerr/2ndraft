import '@fontsource/carlito/400.css'
import '@fontsource/carlito/400-italic.css'
import '@fontsource/carlito/700.css'
import '@fontsource/carlito/700-italic.css'
import { isMac } from './keys'

const SANS = "'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif"
const SERIF = "'Songti SC', SimSun, 'Noto Serif CJK SC', serif"

/** What documents can be shown in. It is only a way of looking at them: Markdown has no fonts. Sizes make them look about equally large. */
export const FONTS = [
  // Carlito comes with 2ndraft, for computers without Calibri: its letters are just as wide.
  { id: 'calibri', name: 'Calibri', family: `Calibri, Carlito, ${SANS}`, size: 18 },
  { id: 'arial', name: 'Arial', family: `Arial, 'Liberation Sans', ${SANS}`, size: 16 },
  { id: 'verdana', name: 'Verdana', family: `Verdana, 'DejaVu Sans', ${SANS}`, size: 15 },
  { id: 'georgia', name: 'Georgia', family: `Georgia, Gelasio, ${SERIF}`, size: 17 },
  { id: 'times', name: 'Times New Roman', family: `'Times New Roman', 'Liberation Serif', ${SERIF}`, size: 18 },
  { id: 'courier', name: 'Courier New', family: `'Courier New', 'Liberation Mono', ${SANS.replace('sans-serif', 'monospace')}`, size: 16 },
  // Every Mac has it; other computers mostly do not.
  ...(isMac ? [{ id: 'charter', name: 'Charter', family: `Charter, ${SERIF}`, size: 17 }] : []),
  { id: 'system', name: 'System', family: 'var(--ui)', size: 16 },
]
/** Sizes to choose from, and how far − and + go. */
export const SIZES = [12, 14, 15, 16, 17, 18, 20, 22, 24, 28, 32]
export const fitSize = (n: number) => Math.max(10, Math.min(40, n))
export const fontOf = (id: string) => FONTS.find((f) => f.id === id) ?? FONTS[0]
