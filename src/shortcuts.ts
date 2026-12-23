import { isMac, keys } from './keys'

/** Written for a Mac; `other` where Google Docs has different keys elsewhere. */
export const sc = (mac: string, other?: string) => (isMac || !other ? keys(mac) : other)

/** Mostly the keys Google Docs uses. Its list: support.google.com/docs/answer/179738 */
export const SHORTCUTS: { name: string; rows: [string, string][] }[] = [
  {
    name: 'Text',
    rows: [
      ['Bold', sc('⌘B')],
      ['Italic', sc('⌘I')],
      ['Underline', sc('⌘U')],
      ['Strikethrough', sc('⇧⌘S')],
      ['Inline code', sc('⌘E')],
      ['Clear formatting', sc('⌘\\')],
      ['Link', sc('⌘K')],
      ['Open link', sc('⌥↩')],
    ],
  },
  {
    name: 'Paragraphs',
    rows: [
      ['Body text', sc('⌥⌘0')],
      ['Heading 1 to 6', sc('⌥⌘1–6')],
      ['Numbered list', sc('⇧⌘7')],
      ['Bulleted list', sc('⇧⌘8')],
      ['Checklist', sc('⇧⌘9')],
      ['Tick a checkbox', sc('⌥⌘↩')],
      ['Indent, outdent', `${sc('⇥', 'Tab')}  ${sc('⇧⇥', 'Shift+Tab')}`],
      ['Quote', sc('⇧⌘B')],
      ['Footnote', sc('⌥⌘F')],
    ],
  },
  {
    name: 'Review',
    rows: [
      ['Suggesting on, off', sc('⇧⌘E')],
      ['Comment', sc('⌥⌘M')],
      ['Next suggestion', sc('⌃⌘N U', 'Ctrl+Alt+N U')],
      ['Previous suggestion', sc('⌃⌘P U', 'Ctrl+Alt+P U')],
      ['Next comment', sc('⌃⌘N C', 'Ctrl+Alt+N C')],
      ['Previous comment', sc('⌃⌘P C', 'Ctrl+Alt+P C')],
    ],
  },
  {
    name: 'Agents',
    rows: [
      ['Ask here', sc('⇧⌘K')],
      ['Go to chat', sc('⌘J')],
    ],
  },
  {
    name: 'Documents',
    rows: [
      ['Open document', sc('⌘O')],
      ['Open folder', sc('⇧⌘O')],
      ['Find', sc('⌘F')],
      ['Next, previous match', `${sc('⌘G')}  ${sc('⇧⌘G')}`],
      ['Go to tab 1 to 9', sc('⌃1–9', 'Alt+1–9')],
      ['Previous, next tab', `${sc('⌃[', 'Alt+[')}  ${sc('⌃]', 'Alt+]')}`],
      ['Close tab', sc('⌃W', 'Alt+W')],
      ['Undo, redo', `${sc('⌘Z')}  ${sc('⇧⌘Z')}`],
      ['This list', sc('⌘/')],
    ],
  },
]
