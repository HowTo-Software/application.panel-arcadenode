import { describe, expect, it } from 'vitest'
import { addSelection, moveValue, parseManualModIds, removeSelection, toggleModId } from './workshopSelection'

describe('workshop selection', () => {
  it('splits typed Mod IDs and drops the Build 42 prefix', () => {
    expect(parseManualModIds(' \\ModA ; ModB;;ModA ')).toEqual(['ModA', 'ModB'])
  })

  it('adds an item and its Mod IDs once', () => {
    expect(addSelection(['1'], ['a'], '2', ['a', 'b'])).toEqual({ workshopIds: ['1', '2'], modIds: ['a', 'b'] })
  })

  it('keeps a Mod ID another item still provides', () => {
    const mods: Record<string, string[]> = { '1': ['lib', 'a'], '2': ['lib', 'b'] }
    expect(removeSelection(['1', '2'], ['lib', 'a', 'b'], '1', (id) => mods[id] ?? [])).toEqual({ workshopIds: ['2'], modIds: ['lib', 'b'] })
  })

  it('toggles and reorders the load order', () => {
    expect(toggleModId(['a'], 'a')).toEqual([])
    expect(moveValue(['a', 'b'], 1, -1)).toEqual(['b', 'a'])
    expect(moveValue(['a', 'b'], 0, -1)).toEqual(['a', 'b'])
  })
})
