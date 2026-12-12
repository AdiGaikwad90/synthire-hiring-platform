/**
 * What step 1 of the schedule form ("Which round?") has to show. With no
 * rounds set up the step was an empty space (SYN-028); and a failed load must
 * not read as "no rounds" — that would send a recruiter to Settings to create
 * rounds that already exist.
 */
export type RoundPickerState = 'ready' | 'loading' | 'error' | 'empty'

export function roundPickerState(query: { isPending: boolean; isError: boolean; rounds: readonly unknown[] | null | undefined }): RoundPickerState {
  if (Array.isArray(query.rounds) && query.rounds.length > 0) return 'ready'
  if (query.isError) return 'error'
  if (query.isPending) return 'loading'
  return 'empty'
}

/**
 * The position writes that move one round up (-1) or down (1) in the list as
 * shown (SYN-074): every round whose stored position is not its index in the
 * new order gets that index, so tied or gapped positions are put straight too.
 * Nothing to write at either end.
 */
export function moveRound(rounds: readonly { id: string; position: number }[], id: string, dir: -1 | 1): { id: string; position: number }[] {
  const i = rounds.findIndex(r => r.id === id)
  const j = i + dir
  if (i < 0 || j < 0 || j >= rounds.length) return []
  const order = [...rounds]
  ;[order[i], order[j]] = [order[j], order[i]]
  return order.flatMap((r, k) => (r.position === k ? [] : [{ id: r.id, position: k }]))
}
