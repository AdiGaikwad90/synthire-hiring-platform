import type { PaginatedData } from './api'

/**
 * Loads a whole list from a paged endpoint: page 1, then the next page for as
 * long as the API says there is more. The result has the first page's shape,
 * with every row in it and a pagination block that says "one complete page".
 *
 * A row that moves between pages while the list loads is kept once. One failed
 * page fails the whole load — a screen must never show part of a list as all
 * of it (SYN-070).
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

  // An empty page ends the walk whatever has_more says: rows can be removed
  // while it runs, and a loop must not depend on the server's arithmetic.
  for (let page = 2; last.pagination.has_more && last.items.length > 0; page++) {
    last = await fetchPage(page)
    for (const row of last.items) if (!byId.has(row.id)) byId.set(row.id, row)
  }

  return {
    ...first,
    items: [...byId.values()],
    pagination: { ...last.pagination, page: 1, pages: 1, has_more: false },
  }
}
