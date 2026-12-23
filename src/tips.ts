/**
 * What a button is for, at once. The browser shows a `title` too, but only after about a second, and that wait is
 * not ours to change: so while the pointer is on something its `title` is taken away and shown here instead.
 */
const WAIT = 80

export function quickTips() {
  const tip = document.createElement('div')
  tip.className = 'tip'
  tip.setAttribute('aria-hidden', 'true')
  document.body.append(tip)
  let on: HTMLElement | null = null
  let text = ''
  let timer = 0

  const hide = () => {
    clearTimeout(timer)
    tip.classList.remove('on')
    // Unless the app has given it another meanwhile.
    if (on && !on.hasAttribute('title')) on.setAttribute('title', text)
    on = null
  }
  const show = () => {
    if (!on?.isConnected) return hide()
    tip.textContent = text
    const b = on.getBoundingClientRect()
    const w = tip.offsetWidth
    const h = tip.offsetHeight
    const below = b.bottom + 6 + h <= innerHeight - 4
    tip.style.left = `${Math.round(Math.max(6, Math.min(b.left + b.width / 2 - w / 2, innerWidth - w - 6)))}px`
    tip.style.top = `${Math.round(below ? b.bottom + 6 : b.top - 6 - h)}px`
    tip.classList.add('on')
  }

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType === 'touch') return
    const el = (e.target as Element).closest?.<HTMLElement>('[title]')
    if (on && on.contains(e.target as Node) && (!el || el === on || !on.contains(el))) return
    hide()
    if (!el?.title) return
    on = el
    text = el.title
    el.removeAttribute('title')
    timer = window.setTimeout(show, WAIT)
  })
  document.documentElement.addEventListener('pointerleave', hide)
  for (const type of ['pointerdown', 'keydown', 'scroll', 'wheel']) window.addEventListener(type, hide, { capture: true, passive: true })
  window.addEventListener('blur', hide)
}
