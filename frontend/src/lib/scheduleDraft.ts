/** The simplified frequency editor, ported from our Pterodactyl panel. Anything it cannot express stays as a custom cron. */
export type ScheduleFrequency =
  | { type: 'interval'; minutes: number }
  | { type: 'hourly'; minute: number }
  | { type: 'days'; weekdays: 'all' | number[]; hour: number; minute: number }
  | { type: 'custom' }

const within = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max

export const toCron = (frequency: ScheduleFrequency): string | null => {
  if (frequency.type === 'interval') return within(frequency.minutes, 1, 59) ? `*/${frequency.minutes} * * * *` : null
  if (frequency.type === 'hourly') return within(frequency.minute, 0, 59) ? `${frequency.minute} * * * *` : null
  if (frequency.type === 'days') {
    if (!within(frequency.hour, 0, 23) || !within(frequency.minute, 0, 59)) return null
    const weekdays = frequency.weekdays === 'all'
      ? ''
      : [...new Set(frequency.weekdays)].filter((day) => within(day, 0, 6)).sort((a, b) => a - b).join(',')
    return `${frequency.minute} ${frequency.hour} * * ${weekdays || '*'}`
  }
  return null
}

export const fromCron = (cron: string): ScheduleFrequency => {
  const fields = cron.trim().split(/\s+/)
  if (fields.length !== 5) return { type: 'custom' }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields
  if (hour === '*' && dayOfMonth === '*' && month === '*' && dayOfWeek === '*') {
    const interval = minute.match(/^\*\/(\d+)$/)
    if (interval && within(Number(interval[1]), 1, 59)) return { type: 'interval', minutes: Number(interval[1]) }
    if (/^\d+$/.test(minute) && Number(minute) <= 59) return { type: 'hourly', minute: Number(minute) }
  }
  if (dayOfMonth === '*' && month === '*' && /^\d+$/.test(minute) && /^\d+$/.test(hour) && Number(minute) <= 59 && Number(hour) <= 23) {
    const time = { hour: Number(hour), minute: Number(minute) }
    if (dayOfWeek === '*') return { type: 'days', weekdays: 'all', ...time }
    if (/^[0-6](,[0-6])*$/.test(dayOfWeek)) return { type: 'days', weekdays: dayOfWeek.split(',').map(Number), ...time }
  }
  return { type: 'custom' }
}

/** Selecting a day narrows "every day" to it; clearing the last day goes back to "every day". */
export const toggleWeekday = (current: 'all' | number[], day: number): 'all' | number[] => {
  if (current === 'all') return [day]
  const next = current.includes(day) ? current.filter((value) => value !== day) : [...current, day].sort((a, b) => a - b)
  return next.length ? next : 'all'
}

/**
 * The local clock for a UTC time of day, given the zone offset in minutes east of UTC. Crossing midnight moves the
 * weekdays too: Monday 01:00 UTC is Sunday 22:00 in Brasília.
 */
export const toLocalSlot = (weekdays: 'all' | number[], hour: number, minute: number, offsetMinutes: number) => {
  const total = hour * 60 + minute + offsetMinutes
  const dayShift = Math.floor(total / 1440)
  const local = total - dayShift * 1440
  return {
    weekdays: weekdays === 'all' ? weekdays : weekdays.map((day) => (day + dayShift + 7) % 7).sort((a, b) => a - b),
    hour: Math.floor(local / 60),
    minute: local % 60,
  }
}
