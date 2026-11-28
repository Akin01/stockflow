// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { ApiError, api } from './api'
import type { Order, Product } from './types'

vi.mock('./components/orders/DailySales', () => ({ default: () => null }))
vi.mock('./components/shared/Modal', () => ({
  default: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
}))

const product: Product = {
  id: 1,
  sku: 'SKU-1',
  name: 'Widget',
  price: 100,
  stock: 5,
  is_active: true,
  created_at: '2026-01-01T00:00:00Z',
  last_movement_at: null,
}

let container: HTMLDivElement
let root: Root

function button(label: string): HTMLButtonElement {
  const match = [...container.querySelectorAll('button')].find(
    (item) =>
      (item.getAttribute('aria-label') ?? item.textContent?.trim()) === label,
  )
  if (!match) throw new Error(`Button not found: ${label}`)
  return match
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.spyOn(api, 'allProducts').mockResolvedValue([product])
  await act(async () => {
    root.render(<App />)
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  sessionStorage.clear()
  vi.restoreAllMocks()
})

describe('App recovery', () => {
  it('keeps inventory and summary after a deletion conflict', async () => {
    vi.spyOn(api, 'deleteProduct').mockRejectedValue(
      new ApiError(409, {
        code: 'PRODUCT_HAS_HISTORY',
        message: 'Conflict',
      }),
    )
    const summary = container.querySelector('[aria-label="Inventory summary"]')
    const before = summary?.textContent

    await act(async () => button('Delete').click())
    await act(async () => button('Confirm delete SKU-1').click())

    expect(container.textContent).toContain('Widget')
    expect(summary?.textContent).toBe(before)
    expect(container.textContent).toContain(
      'This product has movement history and cannot be deleted.',
    )
    await act(async () => button('Dismiss').click())
    expect(container.textContent).not.toContain(
      'This product has movement history and cannot be deleted.',
    )
  })

  it('locks the order number until the lookup finishes', async () => {
    let resolveOrder!: (order: Order) => void
    vi.spyOn(api, 'order').mockReturnValue(
      new Promise((resolve) => {
        resolveOrder = resolve
      }),
    )
    const input = container.querySelector<HTMLInputElement>(
      'input[type="number"]',
    )
    if (!input) throw new Error('Order number input not found')
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set
    if (!setter) throw new Error('Input value setter not found')
    await act(async () => {
      setter.call(input, '42')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const form = input.closest('form')
    if (!form) throw new Error('Lookup form not found')
    await act(async () =>
      form.dispatchEvent(
        new Event('submit', { bubbles: true, cancelable: true }),
      ),
    )
    expect(input.disabled).toBe(true)
    expect(api.order).toHaveBeenCalledWith(42)

    await act(async () =>
      resolveOrder({
        id: 42,
        customer: 'Customer',
        status: 'CANCELLED',
        total: '0',
        created_at: '2026-01-01T00:00:00Z',
        cancelled_at: null,
        items: [],
      }),
    )
    expect(input.disabled).toBe(false)
    expect(container.textContent).toContain('Customer')
  })
})
