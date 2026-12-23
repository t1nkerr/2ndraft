import { agentName, type AgentId } from '../../shared/agents'
import agy from '../assets/agents/agy.png?inline'
import claude from '../assets/agents/claude.png?inline'
import codex from '../assets/agents/codex.png?inline'
import kimi from '../assets/agents/kimi.png?inline'
import pi from '../assets/agents/pi.svg?inline'

const ICONS: Record<AgentId, string> = { claude, codex, pi, kimi, agy }

/** An agent, by the shape of its own app's icon, in black or white. Silent where its name stands beside it. */
export const AgentIcon = ({ agent, size = 16, named = false }: { agent: AgentId; size?: number; named?: boolean }) => (
  <span
    className="agent-icon"
    style={{ width: size, height: size, maskImage: `url("${ICONS[agent]}")` }}
    {...(named ? { 'aria-hidden': true } : { role: 'img', 'aria-label': agentName(agent), title: agentName(agent) })}
  />
)
