import { Component, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { followStrip } from './strip'
import { quickTips } from './tips'
import './styles.css'

quickTips()
followStrip()

/** If the interface breaks, say so and offer the way back, rather than leave an empty window. */
class Crash extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null }
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="crash" role="alert">
        <h2>Something went wrong in 2ndraft</h2>
        <p>Your documents are on disk and your tabs are remembered. Reloading brings them back.</p>
        <pre>{this.state.error.message}</pre>
        <button className="btn primary" onClick={() => location.reload()}>
          Reload
        </button>
      </div>
    )
  }
}

createRoot(document.getElementById('root')!).render(
  <Crash>
    <App />
  </Crash>,
)
