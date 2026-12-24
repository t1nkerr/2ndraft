import { FolderOpen } from 'lucide-react'
import { keysFor } from '../shortcuts'
import { Logo } from './Logo'

/** The whole window, until a folder has been opened. */
export const Start = ({ onOpen }: { onOpen: () => void }) => (
  <main className="start">
    <Logo />
    <h1>Open a folder to start</h1>
    <button className="btn primary" title={keysFor('folder')} onClick={onOpen}>
      <FolderOpen size={16} /> Open folder
    </button>
    <ol aria-label="How it works">
      <li>Open your writing</li>
      <li>Ask your agent</li>
      <li>Accept or reject its changes</li>
    </ol>
  </main>
)
