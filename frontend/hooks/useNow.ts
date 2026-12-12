'use client'
import * as React from 'react'

/**
 * The browser's clock, for text that depends on the time of day (a date, a
 * greeting, "today"). It is null on the server and on the first render: a date
 * rendered on the server is the server's (UTC) day, and near midnight the
 * browser's differed — React error #418 (SYN-062). It moves on each minute, so
 * a page left open past midnight shows the new day.
 */
export function useNow(): Date | null {
  const [now, setNow] = React.useState<Date | null>(null)
  React.useEffect(() => {
    setNow(new Date())
    const id = setInterval(() => setNow(new Date()), 60_000)
    return () => clearInterval(id)
  }, [])
  return now
}
