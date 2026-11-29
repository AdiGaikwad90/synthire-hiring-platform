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

describe('fetchAllPages — the list changes while it loads', () => {
  it('returns a row once when it moved onto the next page between two requests', async () => {
    // A new upload pushed c199 from page 1 to page 2 after page 1 was read.
    const before = endpoint(rows(250))
    const after = endpoint([{ id: 'new' }, ...rows(250)])
    const all = await fetchAllPages((page) => (page === 1 ? before(page) : after(page)))
    const ids = all.items.map((r) => r.id)
    expect(ids.filter((id) => id === 'c199')).toHaveLength(1)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('follows the list when it grew past the page count the first page reported', async () => {
    const before = endpoint(rows(250))   // 2 pages
    const after = endpoint(rows(450))    // 3 pages by the time page 2 is read
    const all = await fetchAllPages((page) => (page === 1 ? before(page) : after(page)))
    expect(all.items).toHaveLength(450)
    expect(all.pagination.total).toBe(450)
  })

  it('stops when rows were removed and the next page is empty', async () => {
    const before = endpoint(rows(250))
    const after = endpoint(rows(150))
    const fetchPage = vi.fn((page: number) => (page === 1 ? before(page) : after(page)))
    const all = await fetchAllPages(fetchPage)
    expect(all.items).toHaveLength(200)
    expect(fetchPage).toHaveBeenCalledTimes(2)
  })
})

describe('fetchAllPages — invalid input and error contract', () => {
  it('stops on an empty page even if the server keeps saying there is more', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: page === 1 ? rows(SIZE) : [],
      pagination: { total: 9999, page, limit: SIZE, pages: 50, has_more: true },
    }))
    expect((await fetchAllPages(fetchPage)).items).toHaveLength(SIZE)
    expect(fetchPage).toHaveBeenCalledTimes(2)
  })

  it('stops when the server ignores the page number and keeps sending the same rows', async () => {
    const fetchPage = vi.fn(async (page: number) => ({
      items: rows(SIZE),
      pagination: { total: 9999, page, limit: SIZE, pages: 50, has_more: true },
    }))
    expect((await fetchAllPages(fetchPage)).items).toHaveLength(SIZE)
    expect(fetchPage).toHaveBeenCalledTimes(2)
  })

  it('fails as a whole when one page fails — never a partial list that looks complete', async () => {
    const ok = endpoint(rows(450))
    const fetchPage = (page: number) => (page === 2 ? Promise.reject(new Error('HTTP 429')) : ok(page))
    await expect(fetchAllPages(fetchPage)).rejects.toThrow('HTTP 429')
  })
})
