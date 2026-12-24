import { AxiosError } from 'axios'
import { getDiagnosticReference } from '@/lib/diagnostics'

import { translate } from '@/i18n'
interface ApiErrorResponse {
  message?: string
  title?: string
  errors?: Record<string, string[]>
}

/**
 * Extracts a user-friendly error message from an unknown caught error.
 * Handles AxiosError responses, native Error objects, and unknown types.
 */
export function getErrorMessage(error: unknown, fallback = translate('An unexpected error occurred')): string {
  if (error instanceof AxiosError) {
    const data = error.response?.data as ApiErrorResponse | undefined
    // Validation failures carry a generic title; the reasons are listed per field.
    const reasons = Object.values(data?.errors ?? {}).flat().map((reason) => translate(reason)).join(' ')
    const server = data?.message || reasons || data?.title
    return (server ? translate(server) : error.message || fallback) + getDiagnosticReference(error)
  }

  if (error instanceof Error) {
    return error.message || fallback
  }

  if (typeof error === 'string') {
    return error
  }

  return fallback
}
