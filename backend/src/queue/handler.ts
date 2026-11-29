import type { Env } from '../types/bindings'
import { parseQueueMessage } from './messages'
import { classifyFailure, RETRY_BACKOFF_SECONDS, QUEUE_MAX_RETRIES } from './failures'
import { processResume } from './process-resume'
import { purgeCandidateArtifacts } from '../services/candidates/purge'
import { failCandidateIfActive, setProcessingStatus, updateCandidateError } from '../db/queries/candidates'
import { reportError } from '../services/observability/report'

type Waiter = Pick<ExecutionContext, 'waitUntil'> | null

export const DEAD_LETTER_MESSAGE = 'Processing failed after several attempts — please upload the resume again'

/** Work queue: one message per batch (max_batch_size = 1), acked or retried explicitly. */
export async function handleResumeQueue(batch: MessageBatch<unknown>, env: Env, ctx: Waiter = null): Promise<void> {
  for (const message of batch.messages) {
    const msg = parseQueueMessage(message.body)
    if (!msg) {
      // Nothing writes such a message on purpose: someone must look.
      reportError(env, ctx, new Error('Queue message is malformed and was dropped'), { where: 'queue', extra: { messageId: message.id, queue: batch.queue } })
      message.ack()
      continue
    }
    try {
      if (msg.type === 'process-resume') await processResume(env, msg)
      else await purgeCandidateArtifacts(env, msg)
      message.ack()
    } catch (err) {
      const action = classifyFailure(err, message.attempts)
      if (action.kind === 'fail') {
        try {
          if (msg.type === 'process-resume') await updateCandidateError(env.DB, msg.candidateId, action.reason)
          console.warn('[queue] permanent failure', { type: msg.type, candidateId: msg.candidateId, reason: action.reason })
          message.ack()
        } catch (writeErr) {
          // Couldn't record the failure — retry rather than silently dropping
          // the message; the next attempt re-classifies and tries again, and
          // exhausted retries land it on the DLQ.
          reportError(env, ctx, writeErr, { where: 'queue', extra: { doing: 'recording a permanent failure', candidateId: msg.candidateId } })
          message.retry({ delaySeconds: RETRY_BACKOFF_SECONDS[0] })
        }
      } else {
        // Back to 'queued' while waiting: honest, and the stale sweep gives
        // queued rows 25 h instead of 10 min.
        if (msg.type === 'process-resume') {
          await setProcessingStatus(env.DB, msg.candidateId, 'queued').catch((writeErr) => {
            console.error('[queue] could not reset status to queued', {
              candidateId: msg.candidateId,
              error: writeErr instanceof Error ? writeErr.message : String(writeErr),
            })
          })
        }
        console.warn('[queue] retrying', { type: msg.type, candidateId: msg.candidateId, attempt: message.attempts, delaySeconds: action.delaySeconds, reason: action.reason })
        // The last delivery: after this the message is a dead letter, and that
        // report can only say it died. Say why, with the error itself.
        if (!action.waitingForBudget && message.attempts > QUEUE_MAX_RETRIES) {
          reportError(env, ctx, err, { where: 'queue', extra: { doing: 'last attempt before the dead-letter queue', type: msg.type, candidateId: msg.candidateId, attempts: message.attempts } })
        }

        // Budget waits can outlive the 24h free-plan message retention and
        // burn a retry attempt for nothing. Requeue as a fresh message (fresh
        // retention clock, no retry consumed) and ack this one instead.
        if (action.waitingForBudget) {
          try {
            await env.RESUME_QUEUE.send(msg, { delaySeconds: action.delaySeconds })
            message.ack()
            continue
          } catch (sendErr) {
            console.error('[queue] could not requeue budget wait — falling back to retry', {
              candidateId: msg.candidateId,
              error: sendErr instanceof Error ? sendErr.message : String(sendErr),
            })
          }
        }
        message.retry({ delaySeconds: action.delaySeconds })
      }
    }
  }
}

/** Dead-letter queue: retries are exhausted; record an honest terminal state. */
export async function handleDeadLetters(batch: MessageBatch<unknown>, env: Env, ctx: Waiter = null): Promise<void> {
  for (const message of batch.messages) {
    const msg = parseQueueMessage(message.body)
    try {
      if (msg?.type === 'process-resume') {
        await failCandidateIfActive(env.DB, msg.candidateId, DEAD_LETTER_MESSAGE)
      }
      // Every dead letter is work that failed for good after all its retries.
      reportError(env, ctx, new Error('A queue message used up its retries'), {
        where: 'queue',
        extra: { messageId: message.id, queue: batch.queue, type: msg?.type ?? 'unknown', candidateId: msg?.candidateId ?? null },
      })
      message.ack()
    } catch (err) {
      // One bad message must never stop the rest of the DLQ batch — retry
      // this one instead of acking it away unrecorded.
      reportError(env, ctx, err, { where: 'queue', extra: { doing: 'marking a dead-lettered candidate failed', candidateId: msg?.candidateId ?? null } })
      message.retry()
    }
  }
}
