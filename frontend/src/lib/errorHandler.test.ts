import { AxiosError, type AxiosResponse } from 'axios'
import { describe, expect, it } from 'vitest'
import { getErrorMessage } from './errorHandler'

const failure = (data: unknown) => new AxiosError('Request failed', 'ERR_BAD_REQUEST', undefined, undefined, { status: 409, data } as AxiosResponse)

describe('getErrorMessage', () => {
  it('uses the message the API sent', () => {
    expect(getErrorMessage(failure({ message: 'Stop the server before changing its mods.' }))).toContain('Stop the server')
  })

  it('lists the reasons of a validation failure instead of its generic title', () => {
    const message = getErrorMessage(failure({
      title: 'One or more validation errors occurred.',
      errors: { Email: ['Email is wrong.'], Password: ['Password is weak.'] },
    }))
    expect(message).toBe('Email is wrong. Password is weak.')
  })

  it('falls back for values that are not errors', () => {
    expect(getErrorMessage(42, 'fallback')).toBe('fallback')
    expect(getErrorMessage('plain text')).toBe('plain text')
    expect(getErrorMessage(new Error(''), 'fallback')).toBe('fallback')
  })
})
