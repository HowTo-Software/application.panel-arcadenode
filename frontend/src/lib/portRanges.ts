export interface PortRange { start: number; end: number }

/** The API takes at most this many ports per request. */
export const maxPerRequest = 1000
const maxTotal = 5000

/**
 * Reads "25565, 7101 7110-7120" into ranges the API accepts: ports between 1024 and 65535, overlaps merged and long
 * ranges split. Returns null when anything is invalid or the list is empty or too large.
 */
export function parsePortRanges(text: string): PortRange[] | null {
  const parts = text.replace(/\s*-\s*/g, '-').split(/[\s,;]+/).filter(Boolean)
  const ranges: PortRange[] = []
  for (const part of parts) {
    const match = /^(\d{1,5})(?:-(\d{1,5}))?$/.exec(part)
    if (!match) return null
    const start = Number(match[1])
    const end = Number(match[2] ?? match[1])
    if (start < 1024 || end > 65535 || end < start) return null
    ranges.push({ start, end })
  }
  ranges.sort((a, b) => a.start - b.start)

  const merged: PortRange[] = []
  for (const range of ranges) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end + 1) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  if (merged.length === 0 || countPorts(merged) > maxTotal) return null

  return merged.flatMap(({ start, end }) => {
    const chunks: PortRange[] = []
    for (let from = start; from <= end; from += maxPerRequest) chunks.push({ start: from, end: Math.min(end, from + maxPerRequest - 1) })
    return chunks
  })
}

export function countPorts(ranges: PortRange[]) {
  return ranges.reduce((total, range) => total + range.end - range.start + 1, 0)
}
