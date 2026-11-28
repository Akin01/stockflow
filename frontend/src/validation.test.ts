import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  money,
  orderLookupSchema,
  orderSchema,
  productSchema,
  relativeTime,
  stockSchema,
} from './validation'

describe('validation', () => {
  it('accepts only safe positive whole quantities', () => {
    expect(orderLookupSchema.safeParse(1).success).toBe(true)
    for (const value of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1])
      expect(orderLookupSchema.safeParse(value).success).toBe(false)
  })

  it('allows zero price but rejects fractional and negative prices', () => {
    const product = { sku: 'A', name: 'Name', price: 0, is_active: true }
    expect(productSchema.safeParse(product).success).toBe(true)
    for (const price of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
      expect(productSchema.safeParse({ ...product, price }).success).toBe(false)
    const result = productSchema.safeParse({
      sku: ' ',
      name: '',
      price: -1,
      is_active: true,
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(result.error.issues.map((issue) => issue.message)).toEqual([
        'SKU is required.',
        'Name is required.',
        'Price must be a non-negative whole number.',
      ])
  })

  it('validates customer, items, quantities and duplicate SKUs', () => {
    const empty = orderSchema.safeParse({ customer: '', items: [] })
    expect(empty.success).toBe(false)
    if (!empty.success)
      expect(empty.error.issues.map((issue) => issue.message)).toEqual([
        'Customer is required.',
        'Add at least one item.',
      ])
    const duplicate = orderSchema.safeParse({
      customer: 'Customer',
      items: [
        { sku: 'A', qty: 1 },
        { sku: 'A', qty: 0 },
      ],
    })
    expect(duplicate.success).toBe(false)
    if (!duplicate.success)
      expect(duplicate.error.issues.map((issue) => issue.message)).toEqual([
        'Each quantity must be a positive whole number.',
        'SKU A is repeated.',
      ])
    expect(
      orderSchema.safeParse({
        customer: 'Customer',
        items: [{ sku: 'A', qty: 1 }],
      }).success,
    ).toBe(true)
  })

  it('preserves error ordering and trims duplicate SKUs for comparison', () => {
    const result = orderSchema.safeParse({
      customer: ' ',
      items: [
        { sku: ' A ', qty: NaN },
        { sku: 'A', qty: 0 },
        { sku: ' ', qty: 1 },
      ],
    })
    expect(result.success).toBe(false)
    if (!result.success)
      expect(
        result.error.issues.map((issue) => ({
          message: issue.message,
          path: issue.path,
        })),
      ).toEqual([
        { message: 'Customer is required.', path: ['customer'] },
        {
          message: 'Each quantity must be a positive whole number.',
          path: ['items', 0, 'qty'],
        },
        {
          message: 'Each quantity must be a positive whole number.',
          path: ['items', 1, 'qty'],
        },
        { message: 'SKU A is repeated.', path: ['items', 1, 'sku'] },
        { message: 'Choose a SKU for each item.', path: ['items', 2, 'sku'] },
      ])
  })

  it('reports repeated SKUs when their quantities are invalid without changing input', () => {
    const order = {
      customer: 'Customer',
      items: [
        { sku: 'A', qty: 1 },
        { sku: ' A ', qty: NaN },
      ],
    }
    const result = orderSchema.safeParse(order)
    expect(result.success).toBe(false)
    if (!result.success)
      expect(result.error.issues.map((issue) => issue.message)).toEqual([
        'Each quantity must be a positive whole number.',
        'SKU A is repeated.',
      ])
    expect(Reflect.ownKeys(order.items[1])).toEqual(['sku', 'qty'])
  })

  it('rejects unsafe and empty stock quantities and order numbers', () => {
    for (const value of [0, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
      expect(
        stockSchema.safeParse({ type: 'in', qty: value, note: '' }).success,
      ).toBe(false)
      expect(orderLookupSchema.safeParse(value).success).toBe(false)
    }
    expect(
      stockSchema.safeParse({ type: 'out', qty: 1, note: '' }).success,
    ).toBe(true)
    expect(orderLookupSchema.safeParse(1).success).toBe(true)
  })

  it('formats rupiah exactly with Indonesian separators', () => {
    expect(money(1234567)).toBe('Rp 1.234.567')
    expect(money('9223372036854775807')).toBe('Rp 9.223.372.036.854.775.807')
    expect(money(BigInt(9007199254740991) * 2n)).toBe(
      'Rp 18.014.398.509.481.982',
    )
    expect(money(0n)).toBe('Rp 0')
  })

  it('caps product price, stock qty, and order item qty at MaxInt32', () => {
    const maxInt32 = 2_147_483_647
    const overMaxInt32 = 2_147_483_648

    expect(
      productSchema.safeParse({
        sku: 'A',
        name: 'Name',
        price: maxInt32,
        is_active: true,
      }).success,
    ).toBe(true)
    const badProduct = productSchema.safeParse({
      sku: 'A',
      name: 'Name',
      price: overMaxInt32,
      is_active: true,
    })
    expect(badProduct.success).toBe(false)
    if (!badProduct.success) {
      expect(badProduct.error.issues.map((issue) => issue.message)).toEqual([
        'Price must be 2,147,483,647 or less.',
      ])
    }

    expect(
      stockSchema.safeParse({ type: 'in', qty: maxInt32, note: '' }).success,
    ).toBe(true)
    const badStock = stockSchema.safeParse({
      type: 'in',
      qty: overMaxInt32,
      note: '',
    })
    expect(badStock.success).toBe(false)
    if (!badStock.success) {
      expect(badStock.error.issues.map((issue) => issue.message)).toEqual([
        'Quantity must be 2,147,483,647 or less.',
      ])
    }

    expect(
      orderSchema.safeParse({
        customer: 'Customer',
        items: [{ sku: 'A', qty: maxInt32 }],
      }).success,
    ).toBe(true)
    const badOrder = orderSchema.safeParse({
      customer: 'Customer',
      items: [{ sku: 'A', qty: overMaxInt32 }],
    })
    expect(badOrder.success).toBe(false)
    if (!badOrder.success) {
      expect(badOrder.error.issues.map((issue) => issue.message)).toEqual([
        'Each quantity must be 2,147,483,647 or less.',
      ])
    }
  })

  describe('relativeTime', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('handles empty, invalid, future, and elapsed timestamps', () => {
      vi.useFakeTimers()
      const now = new Date('2026-06-01T12:00:00Z')
      vi.setSystemTime(now)

      const ago = (ms: number) => new Date(now.getTime() - ms).toISOString()

      expect(relativeTime(null)).toBe('No movements')
      expect(relativeTime('')).toBe('No movements')
      expect(relativeTime('not-a-date')).toBe('Unknown date')
      expect(relativeTime(new Date(now.getTime() + 30_000).toISOString())).toBe(
        'Just now',
      )
      expect(relativeTime(ago(0))).toBe('Just now')
      expect(relativeTime(ago(59_000))).toBe('Just now')
      expect(relativeTime(ago(60_000))).toBe('1m ago')
      expect(relativeTime(ago(59 * 60_000 + 59_000))).toBe('59m ago')
      expect(relativeTime(ago(3_600_000))).toBe('1h ago')
      expect(relativeTime(ago(23 * 3_600_000 + 59_000))).toBe('23h ago')
      expect(relativeTime(ago(86_400_000))).toBe('1d ago')
      expect(relativeTime(ago(3 * 86_400_000))).toBe('3d ago')
    })
  })
})
