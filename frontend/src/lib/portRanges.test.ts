import { describe, expect, it } from 'vitest'
import { countPorts, parsePortRanges } from './portRanges'

describe('parsePortRanges', () => {
  it('reads single ports and ranges separated by commas or spaces', () => {
    expect(parsePortRanges('7101, 7103 7110 - 7112')).toEqual([{ start: 7101, end: 7101 }, { start: 7103, end: 7103 }, { start: 7110, end: 7112 }])
  })
  it('merges overlapping and adjacent ports', () => {
    expect(parsePortRanges('7110-7115 7101 7102 7112')).toEqual([{ start: 7101, end: 7102 }, { start: 7110, end: 7115 }])
  })
  it('splits long ranges into requests of at most 1000 ports', () => {
    const ranges = parsePortRanges('20000-22499')!
    expect(ranges.map((r) => r.end - r.start + 1)).toEqual([1000, 1000, 500])
    expect(countPorts(ranges)).toBe(2500)
  })
  it('refuses invalid, out of range and oversized input', () => {
    for (const text of ['', 'abc', '80', '70000', '7110-7101', '7101-', '10000-20000']) expect(parsePortRanges(text)).toBeNull()
  })
})
