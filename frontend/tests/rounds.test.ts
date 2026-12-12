import { describe, it, expect } from 'vitest'
import { moveRound, roundPickerState } from '@/lib/rounds'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT } from './source-files'

/**
 * SYN-028 — with no interview rounds set up, step 1 of the schedule form
 * ("Which round?") was an empty space: no rounds, no word about why, no way to
 * add one. The form now says which of four things is true.
 */
const round = { id: 'r1' }

describe('roundPickerState — happy path', () => {
  it('rounds to pick from', () => {
    expect(roundPickerState({ isPending: false, isError: false, rounds: [round, { id: 'r2' }] })).toBe('ready')
  })
})

describe('roundPickerState — empty', () => {
  it('a company with no rounds is told so — it is not a blank step', () => {
    expect(roundPickerState({ isPending: false, isError: false, rounds: [] })).toBe('empty')
  })
})

describe('roundPickerState — positive variants and boundaries', () => {
  it('one round is enough to pick from', () => {
    expect(roundPickerState({ isPending: false, isError: false, rounds: [round] })).toBe('ready')
  })

  it('rounds already on hand stay on screen when fetching them again fails', () => {
    expect(roundPickerState({ isPending: false, isError: true, rounds: [round] })).toBe('ready')
  })

  it('rounds on hand win over every flag', () => {
    expect(roundPickerState({ isPending: true, isError: true, rounds: [round] })).toBe('ready')
  })
})

describe('roundPickerState — error contract', () => {
  // A failed load must never read as "no rounds": the recruiter would be sent
  // to Settings to create rounds that already exist.
  it('a failed load is an error, not "no rounds"', () => {
    expect(roundPickerState({ isPending: false, isError: true, rounds: [] })).toBe('error')
    expect(roundPickerState({ isPending: false, isError: true, rounds: undefined })).toBe('error')
  })

  it('a failure wins over "still loading": it is what the recruiter can act on', () => {
    expect(roundPickerState({ isPending: true, isError: true, rounds: undefined })).toBe('error')
  })

  it('nothing is claimed while the first load is still running', () => {
    expect(roundPickerState({ isPending: true, isError: false, rounds: undefined })).toBe('loading')
    expect(roundPickerState({ isPending: true, isError: false, rounds: [] })).toBe('loading')
  })
})

describe('roundPickerState — invalid input', () => {
  it('rounds that are not a list count as none on hand', () => {
    expect(roundPickerState({ isPending: false, isError: false, rounds: null })).toBe('empty')
    expect(roundPickerState({ isPending: false, isError: false, rounds: 'r1' as unknown as [] })).toBe('empty')
  })
})

/**
 * SYN-074 — "Move up" and "Move down" in Settings → Interview rounds called a
 * function with an empty body. `moveRound()` gives the position writes that put
 * the list in its new order: every round whose stored position is not its new
 * index gets that index, so positions that tie (two rounds created at once) are
 * put straight too.
 */
describe('moveRound', () => {
  const r = (id: string, position: number) => ({ id, position })
  it('happy path: moving a round down swaps it with the next one', () => {
    expect(moveRound([r('a', 0), r('b', 1), r('c', 2)], 'a', 1)).toEqual([{ id: 'b', position: 0 }, { id: 'a', position: 1 }])
  })
  it('positive variant: moving a round up swaps it with the one before', () => {
    expect(moveRound([r('a', 0), r('b', 1), r('c', 2)], 'c', -1)).toEqual([{ id: 'c', position: 1 }, { id: 'b', position: 2 }])
  })
  it('positive variant: tied or gapped positions are numbered from the order on screen', () => {
    // On screen: a, b, c. After the move: a, c, b — a keeps 0, c gets 1, b gets 2.
    expect(moveRound([r('a', 0), r('b', 0), r('c', 5)], 'c', -1)).toEqual([{ id: 'c', position: 1 }, { id: 'b', position: 2 }])
  })
  it('boundaries: the first round cannot go up, the last cannot go down', () => {
    expect(moveRound([r('a', 0), r('b', 1)], 'a', -1)).toEqual([])
    expect(moveRound([r('a', 0), r('b', 1)], 'b', 1)).toEqual([])
  })
  it('empty and invalid: no rounds, or an id not in the list, changes nothing', () => {
    expect(moveRound([], 'a', 1)).toEqual([])
    expect(moveRound([r('a', 0), r('b', 1)], 'zz', 1)).toEqual([])
  })
})

/**
 * SYN-084 — the round dialog had an "Interviewer role" dropdown that was never
 * sent to the API (it has no such field), and said "Required rounds can't be
 * skipped for any candidate", which nothing enforces. SYN-081 — a failed load
 * of the rounds read as "no rounds".
 */
describe('Settings → Interview rounds says only what is true', () => {
  const source = () => readFileSync(join(ROOT, 'components/(recruiter)/Settings.tsx'), 'utf8')
  it('has no interviewer role and no claim that a required round cannot be skipped', () => {
    expect(source()).not.toMatch(/Interviewer role|can[’']t be skipped/)
  })
  it('shows a failed load as an error with a retry, through roundPickerState()', () => {
    expect(source()).toContain('roundPickerState(')
    expect(source()).toContain('<ListLoadError')
  })
})
