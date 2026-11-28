import { describe, expect, it } from 'vitest'
import { dateTime, message } from './format'

describe('format', () => {
  describe('message', () => {
    it('returns error message for Error instances', () => {
      expect(message(new Error('Request timed out'))).toBe('Request timed out')
      expect(message(new TypeError('Invalid input'))).toBe('Invalid input')
    })

    it('falls back to default message for non-Error values', () => {
      const fallback = 'Could not reach the server. Please try again.'
      expect(message('boom')).toBe(fallback)
      expect(message(null)).toBe(fallback)
      expect(message(undefined)).toBe(fallback)
      expect(message({ message: 'plain object' })).toBe(fallback)
      expect(message(500)).toBe(fallback)
    })
  })

  describe('dateTime', () => {
    it('formats valid date strings using en-GB medium date and short time', () => {
      const input = '2026-03-15T14:30:00'
      const expected = new Date(input).toLocaleString('en-GB', {
        dateStyle: 'medium',
        timeStyle: 'short',
      })

      expect(dateTime(input)).toBe(expected)
      expect(dateTime(input)).toContain('15 Mar 2026')
      expect(dateTime(input)).toContain('14:30')
    })

    it('returns Invalid Date for unparseable strings', () => {
      expect(dateTime('not-a-date')).toBe('Invalid Date')
    })
  })
})
