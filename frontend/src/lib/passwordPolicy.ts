import { msg } from '@/i18n'

export const passwordHint = msg('Use pelo menos 8 caracteres, com letra maiúscula, letra minúscula, número e símbolo.')
const passwordTooLong = msg('A senha é longa demais. Use no máximo 72 bytes.')

/** Mirrors the API's PasswordComplexityAttribute. Returns the untranslated reason, or null when the password is accepted. */
export function passwordProblem(password: string): string | null {
  // BCrypt reads at most 72 bytes, and accented letters take more than one.
  if (new TextEncoder().encode(password).length > 72) return passwordTooLong
  const accepted = password.length >= 8 && /\p{Lu}/u.test(password) && /\p{Ll}/u.test(password) &&
    /\p{Nd}/u.test(password) && /[^\p{Lu}\p{Ll}\p{Nd}]/u.test(password)
  return accepted ? null : passwordHint
}
