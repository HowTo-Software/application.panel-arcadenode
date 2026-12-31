export interface WorkshopItem {
  workshopId: string
  name: string
  image: string | null
  description: string
  tags: string[]
  subscriptions: number | null
  score: number | null
  updatedAt: number | null
  modIds: string[]
  modIdSource: 'steam_metadata' | 'workshop_description' | 'unknown'
}

export const uniqueValues = (values: string[]): string[] =>
  Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)))

/** Mod IDs typed by the user: ";" separated, the B42 "\Id" prefix removed, same limits as the server. */
export const parseManualModIds = (value: string): string[] =>
  uniqueValues(value.split(';').map((id) => id.trim().replace(/^\\+/, ''))).filter(
    // eslint-disable-next-line no-control-regex
    (id) => id.length <= 128 && !/[\u0000-\u001f\u007f]/.test(id),
  )

export const toggleModId = (mods: string[], modId: string): string[] =>
  mods.includes(modId) ? mods.filter((id) => id !== modId) : [...mods, modId]

export const sameList = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index])

export const addSelection = (workshopIds: string[], modIds: string[], workshopId: string, itemModIds: string[]) => ({
  workshopIds: uniqueValues([...workshopIds, workshopId]),
  modIds: uniqueValues([...modIds, ...itemModIds]),
})

/** Removes a Workshop item and the Mod IDs only it provides. `modsOf` returns the Mod IDs known for an item. */
export const removeSelection = (workshopIds: string[], modIds: string[], workshopId: string, modsOf: (id: string) => string[]) => {
  const remaining = workshopIds.filter((id) => id !== workshopId)
  const mine = modsOf(workshopId)
  const stillUsed = new Set(remaining.flatMap(modsOf))
  return { workshopIds: remaining, modIds: modIds.filter((id) => !mine.includes(id) || stillUsed.has(id)) }
}

export const moveValue = (values: string[], index: number, direction: -1 | 1): string[] => {
  const target = index + direction
  if (target < 0 || target >= values.length) return values
  const next = [...values]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}
