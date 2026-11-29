import { describe, it, expect } from 'vitest'
import { searchTerm, matchJobs, SEARCH_MAX_CHARS } from '@/lib/search'

describe('searchTerm — what the palette sends to the API', () => {
  it('happy path: a typed word is sent as it is', () => {
    expect(searchTerm('Marcus')).toBe('Marcus')
  })

  it('positive variants: spaces around the term are dropped, spaces inside are kept', () => {
    expect(searchTerm('  priya raman ')).toBe('priya raman')
  })

  it('boundaries: a term is cut to the length the API accepts, and no shorter', () => {
    expect(searchTerm('x'.repeat(SEARCH_MAX_CHARS))).toHaveLength(SEARCH_MAX_CHARS)
    // One more character and the API would answer 422 — the palette would show an error for a long paste.
    expect(searchTerm('x'.repeat(SEARCH_MAX_CHARS + 1))).toHaveLength(SEARCH_MAX_CHARS)
  })

  it('empty / invalid: nothing, only spaces, null and undefined are no search', () => {
    for (const v of ['', '   ', null, undefined]) expect(searchTerm(v as string), JSON.stringify(v)).toBe('')
  })
})

describe('matchJobs — jobs whose title, department or location contains the term', () => {
  const jobs = [
    { id: 'a', title: 'Senior Data Engineer', department: 'Data Platform', location: 'Remote' },
    { id: 'b', title: 'Backend Engineer', department: null, location: 'Pune' },
    { id: 'c', title: 'Designer' },
  ]
  const ids = (term: string) => matchJobs(jobs, term).map((j) => j.id)

  it('happy path: matches part of a title, whatever the case', () => {
    expect(ids('data eng')).toEqual(['a'])
  })

  it('positive variants: matches the department and the location; keeps the list order', () => {
    expect(ids('platform')).toEqual(['a'])
    expect(ids('PUNE')).toEqual(['b'])
    expect(ids('engineer')).toEqual(['a', 'b'])
  })

  it('invalid input: a job without department or location does not throw, and % or _ are plain text', () => {
    expect(ids('design')).toEqual(['c'])
    expect(ids('B_ckend')).toEqual([])
    expect(ids('%')).toEqual([])
  })

  it('empty: no term matches nothing — the palette lists jobs only for a search', () => {
    expect(ids('')).toEqual([])
    expect(matchJobs([], 'x')).toEqual([])
    expect(matchJobs(undefined, 'x')).toEqual([])
  })
})
