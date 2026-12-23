/**
 * Installed as an app, with its title bar hidden, 2ndraft has the whole window: its own bar stands
 * where the title was, beside the buttons that close the window. This says how much room those take.
 */
interface Overlay extends EventTarget {
  visible: boolean
  getTitlebarAreaRect(): DOMRect
}

export function followStrip() {
  const overlay = (navigator as { windowControlsOverlay?: Overlay }).windowControlsOverlay
  if (!overlay) return
  const root = document.documentElement
  const fit = () => {
    const free = overlay.getTitlebarAreaRect()
    const on = overlay.visible && free.width > 0
    root.classList.toggle('strip', on)
    if (!on) return
    root.style.setProperty('--strip-left', `${free.left}px`)
    root.style.setProperty('--strip-right', `${Math.max(0, window.innerWidth - free.right)}px`)
    root.style.setProperty('--strip-height', `${free.height}px`)
  }
  fit()
  overlay.addEventListener('geometrychange', fit)
  window.addEventListener('resize', fit)
}
