import { describe, expect, it } from 'vitest'
import { fromCron, toCron, toggleWeekday } from './scheduleDraft'

describe('schedule frequency conversion', () => {
  it('writes and reads intervals, including the five-minute default', () => {
    expect(toCron({ type: 'interval', minutes: 5 })).toBe('*/5 * * * *')
    expect(toCron({ type: 'interval', minutes: 0 })).toBeNull()
    expect(fromCron('*/5 * * * *')).toEqual({ type: 'interval', minutes: 5 })
  })

  it('maps hourly timing at minute zero', () => {
    expect(toCron({ type: 'hourly', minute: 0 })).toBe('0 * * * *')
  })

  it('maps daily and selected weekdays with Sunday as zero', () => {
    expect(toCron({ type: 'days', weekdays: 'all', hour: 8, minute: 0 })).toBe('0 8 * * *')
    expect(toCron({ type: 'days', weekdays: [5, 1, 3], hour: 18, minute: 30 })).toBe('30 18 * * 1,3,5')
    expect(toCron({ type: 'days', weekdays: [0], hour: 4, minute: 15 })).toBe('15 4 * * 0')
  })

  it('never leaves the weekday selection empty and keeps unsupported cron intact', () => {
    expect(toggleWeekday([2], 2)).toBe('all')
    expect(toggleWeekday('all', 1)).toEqual([1])
    expect(fromCron('0 8 1 * *')).toEqual({ type: 'custom' })
    expect(fromCron('0 8 * * MON')).toEqual({ type: 'custom' })
  })
})
