// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import Register from './Register'

const post = vi.hoisted(() => vi.fn())
vi.mock('@/lib/httpClient', () => ({ default: { post } }))

function submit(password: string, inviteCode: string) {
  const { container } = render(<MemoryRouter><Register /></MemoryRouter>)
  const field = (name: string) => container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!
  const values = { inviteCode, username: 'player', email: 'player@example.com', password, confirmPassword: password }
  for (const [name, value] of Object.entries(values)) fireEvent.change(field(name), { target: { value } })
  fireEvent.submit(container.querySelector('form')!)
  return field
}

describe('Register', () => {
  afterEach(() => { cleanup(); post.mockReset() })

  it('sends the whole 16-character invite code', async () => {
    post.mockRejectedValue(new Error('stop here'))
    const field = submit('Str0ng!pass', ' abcd2345efgh6789 ')
    await waitFor(() => expect(post).toHaveBeenCalledWith('/auth/register', expect.objectContaining({ inviteCode: 'ABCD2345EFGH6789' })))
    // jsdom does not truncate programmatic values, so the limit is checked separately.
    expect(field('inviteCode').maxLength).toBeGreaterThanOrEqual(16)
  })

  it.each(['alllowercase1!', 'NoDigits!!', 'NoSymbol123', `Aa1!${'é'.repeat(35)}`])('refuses %s before calling the API', async (password) => {
    submit(password, 'ABCD2345EFGH6789')
    await waitFor(() => expect(screen.getByText(/Use at (least 8 characters|most 72 bytes)/).className).toContain('text-red-400'))
    expect(post).not.toHaveBeenCalled()
  })
})
