import type { PaginatedData } from './api'

/** How many times a list that changes while it loads is read again before the load fails. */
const MAX_WALKS = 3

/**
 * Loads a whole list from a paged endpoint: page 1, then the next page for as
 * long as the API says there is more. The result has the first page's shape,
 * with every row in it and a pagination block that says "one complete page".
 *
 * The result is the complete list or an error — a screen must never show part
 * of a list as all of it (SYN-070):
 * - one failed page fails the whole load;
 * - a walk counts only if the list stood still: the total never moved and
 *   every row is in hand. A row removed, added or re-ranked between two page
 *   requests shifts the pages, so the walk is done again, at most MAX_WALKS
 *   times.
 *
 * Known gap, pinned by a test: equal numbers of rows leaving and entering the
 * list during the same walk (removed or added, or no longer or newly matching
 * a filter) cancel out and are not noticed until the next refresh.
 *
 * ponytail: loads everything, one page after another. Fine into the low
 * thousands of rows; past that the list needs server-side search, sort and
 * paging in the screen itself (and paging by "after this row" closes the gap).
 */
export async function fetchAllPages<T extends { id: string }, P extends PaginatedData<T>>(
  fetchPage: (page: number) => Promise<P>,
): Promise<P> {
  for (let walk = 1; walk <= MAX_WALKS; walk++) {
    const first = await fetchPage(1)
    const byId = new Map(first.items.map((row) => [row.id, row]))
    let last = first

    // A page that brings nothing new ends the walk whatever has_more says: a
    // loop must not depend on the server's arithmetic.
    for (let page = 2, grew = true; last.pagination.has_more && grew; page++) {
      const before = byId.size
      last = await fetchPage(page)
      for (const row of last.items) if (!byId.has(row.id)) byId.set(row.id, row)
      grew = byId.size > before
    }

    const { total } = last.pagination
    if (total === first.pagination.total && byId.size === total) {
      return {
        ...first,
        items: [...byId.values()],
        pagination: { ...last.pagination, page: 1, pages: 1, has_more: false },
      }
    }
  }
  throw new Error('The list kept changing while it loaded. Try again.')
}
