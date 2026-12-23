/** The icon, as in the browser tab (index.html has the same drawing). */
export const Logo = () => (
  <svg className="logo" viewBox="0 0 32 32" aria-hidden>
    <linearGradient id="logo-tile" x2="0" y2="1"><stop stopColor="#2e2e2e" /><stop offset="1" stopColor="#1c1c1c" /></linearGradient>
    <linearGradient id="logo-pen" x2="0" y2="1"><stop stopColor="#fff" /><stop offset="1" stopColor="#e6e6e6" /></linearGradient>
    <linearGradient id="logo-edge" x2="0" y2="1"><stop stopColor="#fff" stopOpacity=".26" /><stop offset="1" stopColor="#fff" stopOpacity=".1" /></linearGradient>
    <clipPath id="logo-in"><path d="M7.4 0H24.6C29.6 0 32 2.4 32 7.4V24.6C32 29.6 29.6 32 24.6 32H7.4C2.4 32 0 29.6 0 24.6V7.4C0 2.4 2.4 0 7.4 0Z" /></clipPath>
    <path d="M7.4 0H24.6C29.6 0 32 2.4 32 7.4V24.6C32 29.6 29.6 32 24.6 32H7.4C2.4 32 0 29.6 0 24.6V7.4C0 2.4 2.4 0 7.4 0Z" fill="url(#logo-tile)" />
    <path d="M7.4 0H24.6C29.6 0 32 2.4 32 7.4V24.6C32 29.6 29.6 32 24.6 32H7.4C2.4 32 0 29.6 0 24.6V7.4C0 2.4 2.4 0 7.4 0Z" fill="none" stroke="url(#logo-edge)" strokeWidth=".7" clipPath="url(#logo-in)" />
    <path transform="translate(16 16) scale(1.15) translate(-16.4 -15.25)" d="M9 22.5l1.2-4.6L19.6 8.5a1.8 1.8 0 012.6 0l1.3 1.3a1.8 1.8 0 010 2.6L14.1 21.8 9 22.5z" fill="url(#logo-pen)" />
  </svg>
)

/** The pen on its own, where the icon would be too small. */
export const Pen = () => (
  <svg className="app-pen" viewBox="8.2 6.9 16.4 16.4" aria-hidden>
    <path d="M9 22.5l1.2-4.6L19.6 8.5a1.8 1.8 0 012.6 0l1.3 1.3a1.8 1.8 0 010 2.6L14.1 21.8 9 22.5z" fill="currentColor" />
  </svg>
)
