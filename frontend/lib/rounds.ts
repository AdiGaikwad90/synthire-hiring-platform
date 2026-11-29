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
