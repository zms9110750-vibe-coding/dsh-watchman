/**
 * Notice construction and delivery.
 *
 * Both entries deliver exactly what a subagent report does: one user-role
 * message with a plugin source, handed to `agent.followup`. The source kind is
 * ours, so the message enters the session without pretending a human wrote it.
 *
 * `followup` queues an ordinary follow-up TURN and wakes the driver (see
 * `Agent.followup`): a running agent finishes its current turn first, then the
 * notice arrives as its own turn. It does not splice into the current step;
 * `steer` would do that and is deliberately not used — the design wants the
 * reminder to land as a normal new turn.
 *
 * @module @local/dsh-watchman/shared/message
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { UserMessage } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    /** A watchman progress reminder. */
    watchman: { kind: 'watchman'; form: 'notice'; summary: string }
    /** A spin-block stopped-goal notice. */
    'spin-block': { kind: 'spin-block'; form: 'notice'; summary: string }
  }
}

/** Which entry produced a notice. */
export type NoticeKind = 'watchman' | 'spin-block'

/** One notice to deliver. */
export interface Notice {
  /** Producer identity recorded on the message source. */
  kind: NoticeKind
  /** One-line account shown without expanding the row. */
  summary: string
  /** Complete body injected as the model-facing text. */
  text: string
}

/** Logger sink used when delivery is impossible. */
export type Warn = (message: string) => void

/**
 * Build the immutable user message for one notice.
 * @param notice - producer, summary and body.
 * @returns a fresh user message carrying the entry's source kind.
 */
export function createNotice(notice: Notice): UserMessage {
  const source = notice.kind === 'watchman'
    ? { kind: 'watchman' as const, form: 'notice' as const, summary: notice.summary }
    : { kind: 'spin-block' as const, form: 'notice' as const, summary: notice.summary }
  return createUserMessage({
    content: [{ type: 'text', text: notice.text }],
    source,
  })
}

/**
 * Deliver one notice to an agent, containing every failure.
 * @param warn - logger sink; delivery never throws.
 * @param agent - target agent, or undefined when it is no longer live.
 * @param notice - notice to deliver.
 */
export function deliverNotice(warn: Warn, agent: Agent | undefined, notice: Notice): void {
  if (agent === undefined) {
    warn(`${notice.kind}: target agent is not live, notice dropped`)
    return
  }
  try {
    agent.followup(createNotice(notice))
  } catch (error) {
    warn(`${notice.kind}: followup failed: ${String(error)}`)
  }
}
