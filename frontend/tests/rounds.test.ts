import { describe, it, expect } from 'vitest'
import { roundPickerState } from '@/lib/rounds'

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
