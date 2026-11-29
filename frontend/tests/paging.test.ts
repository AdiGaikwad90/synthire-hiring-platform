import { describe, it, expect, vi } from 'vitest'
import { fetchAllPages } from '@/lib/paging'

/**
 * SYN-070 — every candidate screen showed the API's first page of 20 and never
 * asked for more. fetchAllPages() is what a "whole list" hook calls.
 */
type Row = { id: string }
const SIZE = 200

/** A list endpoint over `rows`, cut into pages of SIZE. `extra` rides on every page. */
function endpoint<E extends object>(rows: Row[], extra: E = {} as E) {
  return vi.fn(async (page: number) => ({
    ...extra,
    items: rows.slice((page - 1) * SIZE, page * SIZE),
    pagination: {
      total: rows.length, page, limit: SIZE,
      pages: Math.ceil(rows.length / SIZE), has_more: page * SIZE < rows.length,
    },
  }))
}
const rows = (n: number, from = 0): Row[] => Array.from({ length: n }, (_, i) => ({ id: `c${from + i}` }))

describe('fetchAllPages — happy path', () => {
  it('loads every page and returns the rows in the order the API gave them', async () => {
    const fetchPage = endpoint(rows(450))
    const all = await fetchAllPages(fetchPage)
    expect(all.items.map((r) => r.id)).toEqual(rows(450).map((r) => r.id))
    expect(fetchPage.mock.calls.map(([page]) => page)).toEqual([1, 2, 3])
  })

  it('describes the result as one complete page', async () => {
    const all = await fetchAllPages(endpoint(rows(450)))
    expect(all.pagination).toMatchObject({ total: 450, page: 1, pages: 1, has_more: false })
  })
})

describe('fetchAllPages — positive variants', () => {
  it('keeps what else the first page carries, such as failed uploads', async () => {
    const failed_uploads = { items: [{ id: 'f1' }], total: 1 }
    const all = await fetchAllPages(endpoint(rows(201), { failed_uploads }))
    expect(all.failed_uploads).toEqual(failed_uploads)
    expect(all.items).toHaveLength(201)
  })
})

describe('fetchAllPages — boundaries', () => {
  it('asks once when the list is exactly one page', async () => {
    const fetchPage = endpoint(rows(SIZE))
    expect((await fetchAllPages(fetchPage)).items).toHaveLength(SIZE)
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })

  it('asks twice when the list is one row longer than a page', async () => {
    const fetchPage = endpoint(rows(SIZE + 1))
    expect((await fetchAllPages(fetchPage)).items).toHaveLength(SIZE + 1)
    expect(fetchPage).toHaveBeenCalledTimes(2)
  })
})

describe('fetchAllPages — empty', () => {
  it('returns an empty list after one request', async () => {
    const fetchPage = endpoint([])
    const all = await fetchAllPages(fetchPage)
    expect(all.items).toEqual([])
    expect(all.pagination.total).toBe(0)
    expect(fetchPage).toHaveBeenCalledTimes(1)
  })
})

/** The list is `before` for the first request only, and `after` from then on. */
function changesAfterFirstRequest(before: Row[], after: Row[]) {
  const a = endpoint(before)
  const b = endpoint(after)
  let calls = 0
  return vi.fn((page: number) => (calls++ === 0 ? a(page) : b(page)))
}

describe('fetchAllPages — the list changes while it loads', () => {
  it('loads again when a row was removed mid-load, and returns the complete new list', async () => {
    // Removing c0 pulls c200 back onto page 1, which was already read: one walk
    // would return c0 (gone) and miss c200.
    const after = rows(250).slice(1)
    const fetchPage = changesAfterFirstRequest(rows(250), after)
    const all = await fetchAllPages(fetchPage)
    expect(all.items.map((r) => r.id)).toEqual(after.map((r) => r.id))
    expect(all.pagination.total).toBe(249)
    expect(fetchPage).toHaveBeenCalledTimes(4) // two walks of two pages
  })

  it('loads again when a row moved onto a page already read, as when a resume finishes scoring', async () => {
    // c249 had no score (last); scored, it jumps to the top. One walk would miss it.
    const after = [{ id: 'c249' }, ...rows(249)]
    const all = await fetchAllPages(changesAfterFirstRequest(rows(250), after))
    expect(all.items.map((r) => r.id)).toEqual(after.map((r) => r.id))
  })

  it('loads again when the list grew, and returns each row once', async () => {
    const after = [{ id: 'new' }, ...rows(250)]
    const all = await fetchAllPages(changesAfterFirstRequest(rows(250), after))
    const ids = all.items.map((r) => r.id)
    expect(ids).toEqual(after.map((r) => r.id))
    expect(new Set(ids).size).toBe(251)
  })

  it('fails when the list changes on every attempt — after three walks, not forever', async () => {
    const a = endpoint(rows(250))
    const b = endpoint(rows(249, 1))
    const fetchPage = vi.fn((page: number) => (page === 1 ? a(page) : b(page)))
    await expect(fetchAllPages(fetchPage)).rejects.toThrow(/kept changing/)
    expect(fetchPage).toHaveBeenCalledTimes(6)
  })

  // A LIMITATION, pinned on purpose — documented, not endorsed. One row removed
  // AND one added during the same walk leave the total and the row count as
  // they were, so the walk cannot tell: it returns the removed row and misses
  // one. The next refresh corrects it. Closing this needs the API to page by
  // "after this row" instead of by page number.
  it('limitation: a removal and an addition in the same walk can hide one row', async () => {
    const after = [...rows(250).slice(1), { id: 'new' }]
    const all = await fetchAllPages(changesAfterFirstRequest(rows(250), after))
    const ids = all.items.map((r) => r.id)
    expect(ids).toHaveLength(250)
    expect(ids).toContain('c0')       // removed, still listed
    expect(ids).not.toContain('c200') // pulled onto page 1 after it was read
  })
})

describe('fetchAllPages — invalid input and error contract', () => {
  it('fails, and does not loop, when the server says there is more but sends an empty page', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? rows(SIZE) : [],
      pagination: { total: 9999, page, limit: SIZE, pages: 50, has_more: true },
    }))
    await expect(fetchAllPages(fetchPage)).rejects.toThrow(/kept changing/)
    expect(fetchPage).toHaveBeenCalledTimes(6)
  })

  it('fails, and does not loop, when the server ignores the page number and keeps sending the same rows', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: rows(SIZE),
      pagination: { total: 9999, page, limit: SIZE, pages: 50, has_more: true },
    }))
    await expect(fetchAllPages(fetchPage)).rejects.toThrow(/kept changing/)
    expect(fetchPage).toHaveBeenCalledTimes(6)
  })

  it('fails as a whole when one page fails — never a partial list that looks complete', async () => {
    const ok = endpoint(rows(450))
    const fetchPage = (page: number) => (page === 2 ? Promise.reject(new Error('HTTP 429')) : ok(page))
    await expect(fetchAllPages(fetchPage)).rejects.toThrow('HTTP 429')
  })
})
