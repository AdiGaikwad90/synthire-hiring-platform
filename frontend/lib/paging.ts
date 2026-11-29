import type { PaginatedData } from './api'

/**
 * Loads a whole list from a paged endpoint: page 1, then the next page for as
 * long as the API says there is more. The result has the first page's shape,
 * with every row in it and a pagination block that says "one complete page".
 *
 * A row that moves between pages while the list loads is kept once. One failed
 * page fails the whole load — a screen must never show part of a list as all
 * of it (SYN-070). A row removed elsewhere in the middle of a load can push
 * one later row past the walk; the next refresh brings it back.
 *
 * ponytail: loads everything, one page after another. Fine into the low
 * thousands of rows; past that the list needs server-side search, sort and
 * paging in the screen itself.
 */
export async function fetchAllPages<T extends { id: string }, P extends PaginatedData<T>>(
  fetchPage: (page: number) => Promise<P>,
): Promise<P> {
  const first = await fetchPage(1)
  const byId = new Map(first.items.map((row) => [row.id, row]))
  let last = first

  // A page that brings nothing new ends the walk whatever has_more says: rows
  // can be removed while it runs, a server can ignore `page`, and a loop must
  // not depend on the server's arithmetic.
  for (let page = 2, grew = true; last.pagination.has_more && grew; page++) {
    const before = byId.size
    last = await fetchPage(page)
    for (const row of last.items) if (!byId.has(row.id)) byId.set(row.id, row)
    grew = byId.size > before
  }

  return {
    ...first,
    items: [...byId.values()],
    pagination: { ...last.pagination, page: 1, pages: 1, has_more: false },
  }
}
