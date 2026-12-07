import { afterEach, describe, expect, it } from 'vitest'
import { en } from './en'
import { pt } from './pt'
import { setLanguage, translate } from './index'

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort()

describe('translate', () => {
  afterEach(() => setLanguage('pt-BR'))

  it('translates a Portuguese source string to English and fills placeholders', () => {
    setLanguage('en')
    expect(translate('Recomendações pelo log')).toBe('Recommendations from the log')
    expect(translate('Planos ({count})', { count: 3 })).toBe('Plans (3)')
  })

  it('keeps Portuguese source text in Portuguese and translates English API messages back', () => {
    setLanguage('pt-BR')
    expect(translate('Recomendações pelo log')).toBe('Recomendações pelo log')
    expect(translate('A plan with this code already exists.')).toBe('Já existe um plano com este código.')
  })

  it('returns an unknown string unchanged and leaves unknown placeholders alone', () => {
    setLanguage('en')
    expect(translate('texto sem tradução {x}')).toBe('texto sem tradução {x}')
  })
})

describe('dictionaries', () => {
  it('keep the same placeholders in every English translation', () => {
    const broken = Object.entries(en).filter(([source, text]) => placeholders(source).join() !== placeholders(text).join())
    expect(broken.map(([source]) => source)).toEqual([])
  })

  it('keep the same placeholders in every Portuguese translation of an English message', () => {
    const broken = Object.entries(pt).filter(([source, text]) => placeholders(source).join() !== placeholders(text).join())
    expect(broken.map(([source]) => source)).toEqual([])
  })
})
