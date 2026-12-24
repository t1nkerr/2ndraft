import type { AgentId } from '../../shared/types'
import type { Harness } from './types'
import { claude } from './claude'
import { codex } from './codex'
import { pi } from './pi'
import { acpHarness } from './acp'

export const harnesses: Record<AgentId, Harness> = {
  claude,
  codex,
  pi,
  kimi: acpHarness('kimi', 'kimi', ['acp'], process.env.SECOND_DRAFT_KIMI_PATH, 'between steps'),
  agy: acpHarness('agy', 'agy', ['acp'], process.env.SECOND_DRAFT_AGY_PATH, 'takes over'),
}

export type { Harness, HarnessSession, Out, Steer, Turn } from './types'
