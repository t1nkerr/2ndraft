// The agent harnesses 2ndraft can talk to. Each is a command-line agent that is
// already installed and signed in on this computer; 2ndraft starts none of its own.

export const AGENTS = [
  { id: 'claude', name: 'Claude', product: 'Claude Code' },
  { id: 'codex', name: 'Codex', product: 'Codex' },
  { id: 'pi', name: 'Pi', product: 'Pi' },
  { id: 'kimi', name: 'Kimi', product: 'Kimi Code' },
  { id: 'agy', name: 'Antigravity', product: 'Antigravity' },
] as const

export type AgentId = (typeof AGENTS)[number]['id']

export const isAgent = (s: unknown): s is AgentId => AGENTS.some((a) => a.id === s)
export const agentName = (id: string | null | undefined) => AGENTS.find((a) => a.id === id)?.name ?? 'the agent'
export const agentProduct = (id: string | null | undefined) => AGENTS.find((a) => a.id === id)?.product ?? 'agent'
