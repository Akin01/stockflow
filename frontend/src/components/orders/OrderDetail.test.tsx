import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from '../../api'
import type { Order } from '../../types'
import { dateTime } from '../shared/format'
import OrderDetail from './OrderDetail'

const hookDriver = {
  active: false,
  states: [] as unknown[],
  index: 0,
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      if (!hookDriver.active) return actual.useState(initial)
      const slot = hookDriver.index++
      if (!(slot in hookDriver.states)) {
        hookDriver.states[slot] =
          typeof initial === 'function' ? (initial as () => T)() : initial
      }
      const setState = (next: T | ((prev: T) => T)) => {
        hookDriver.states[slot] =
          typeof next === 'function'
            ? (next as (prev: T) => T)(hookDriver.states[slot] as T)
            : next
      }
      return [hookDriver.states[slot] as T, setState] as const
    },
  }
})

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return collectText(node.props.children)
  }
  return ''
}

function findButton(
  node: ReactNode,
  label: string,
): ReactElement<{ onClick?: () => void; children?: ReactNode }> | null {
  if (node == null || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findButton(child, label)
      if (found) return found
    }
    return null
  }
  if (isValidElement<{ onClick?: () => void; children?: ReactNode }>(node)) {
    if (node.type === 'button' && collectText(node.props.children) === label) {
      return node
    }
    return findButton(node.props.children, label)
  }
  return null
}

function mountOrderDetail(props: {
  order: Order
  notice?: string
  close?: () => void
  updated: (order: Order) => Promise<void>
  beginSave: () => boolean
  endSave: () => void
}) {
  hookDriver.states = []
  const render = () => {
    hookDriver.active = true
    hookDriver.index = 0
    try {
      const element = OrderDetail(props)
      return {
        element,
        html: renderToStaticMarkup(element),
      }
    } finally {
      hookDriver.active = false
    }
  }
  return {
    render,
    click(element: ReactNode, label: string) {
      const button = findButton(element, label)
      if (!button?.props.onClick) {
        throw new Error(`Button "${label}" not found`)
      }
      button.props.onClick()
    },
  }
}

const baseOrder: Order = {
  id: 1,
  customer: 'Customer',
  status: 'CREATED',
  total: '9223372036854775807',
  created_at: '2026-01-01T00:00:00Z',
  cancelled_at: null,
  items: [{ sku: 'A', qty: 2, unit_price: Number.MAX_SAFE_INTEGER }],
}

describe('OrderDetail', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders large order and line totals without rounding', () => {
    const html = renderToStaticMarkup(
      <OrderDetail
        order={baseOrder}
        updated={async () => {}}
        beginSave={() => true}
        endSave={() => {}}
      />,
    )
    expect(html).toContain('Rp 18.014.398.509.481.982')
    expect(html).toContain('Rp 9.223.372.036.854.775.807')
  })

  it('shows confirmation on Cancel click, supports keeping order, and confirms cancellation', async () => {
    const cancelledOrder: Order = {
      ...baseOrder,
      status: 'CANCELLED',
      cancelled_at: '2026-01-02T03:04:00Z',
    }
    const cancelSpy = vi
      .spyOn(api, 'cancelOrder')
      .mockResolvedValue(cancelledOrder)
    const onCancel = vi.fn(async (_order: Order) => {})
    const beginSave = vi.fn(() => true)
    const endSave = vi.fn()

    const view = mountOrderDetail({
      order: baseOrder,
      updated: onCancel,
      beginSave,
      endSave,
    })

    let rendered = view.render()
    expect(rendered.html).toContain('Created')
    expect(rendered.html).toContain('Cancel order')
    expect(rendered.html).not.toContain('Keep order')
    expect(rendered.html).not.toContain('Confirm cancellation')

    view.click(rendered.element, 'Cancel order')
    rendered = view.render()
    expect(rendered.html).toContain('Cancel this order and restore its stock?')
    expect(rendered.html).toContain('Keep order')
    expect(rendered.html).toContain('Confirm cancellation')
    expect(rendered.html).not.toContain('>Cancel order<')

    view.click(rendered.element, 'Keep order')
    rendered = view.render()
    expect(rendered.html).toContain('Cancel order')
    expect(rendered.html).not.toContain('Confirm cancellation')
    expect(cancelSpy).not.toHaveBeenCalled()

    view.click(rendered.element, 'Cancel order')
    rendered = view.render()
    view.click(rendered.element, 'Confirm cancellation')

    await vi.waitFor(() => {
      expect(endSave).toHaveBeenCalledTimes(1)
    })

    expect(beginSave).toHaveBeenCalledTimes(1)
    expect(cancelSpy).toHaveBeenCalledWith(baseOrder.id)
    expect(onCancel).toHaveBeenCalledWith(cancelledOrder)

    rendered = view.render()
    expect(rendered.html).not.toContain('Confirm cancellation')
  })

  it.each(['lost response', 'already cancelled'])(
    'reconciles cancellation after %s',
    async (reason) => {
      const cancelled: Order = { ...baseOrder, status: 'CANCELLED' }
      vi.spyOn(api, 'cancelOrder').mockRejectedValue(
        reason === 'already cancelled'
          ? new ApiError(409, {
              code: 'ORDER_ALREADY_CANCELLED',
              message: reason,
            })
          : new Error(reason),
      )
      const lookup = vi.spyOn(api, 'order').mockResolvedValue(cancelled)
      const updated = vi.fn(async (_order: Order) => {})
      const endSave = vi.fn()
      const view = mountOrderDetail({
        order: baseOrder,
        updated,
        beginSave: () => true,
        endSave,
      })
      view.click(view.render().element, 'Cancel order')
      view.click(view.render().element, 'Confirm cancellation')
      await vi.waitFor(() => expect(endSave).toHaveBeenCalledTimes(1))
      expect(lookup).toHaveBeenCalledWith(baseOrder.id)
      expect(updated).toHaveBeenCalledWith(cancelled)
      expect(view.render().html).not.toContain(reason)
    },
  )

  it('preserves the cancellation error if reconciliation fails', async () => {
    vi.spyOn(api, 'cancelOrder').mockRejectedValue(
      new Error('Cancellation failed'),
    )
    vi.spyOn(api, 'order').mockRejectedValue(new Error('Lookup failed'))
    const updated = vi.fn(async (_order: Order) => {})
    const endSave = vi.fn()
    const view = mountOrderDetail({
      order: baseOrder,
      updated,
      beginSave: () => true,
      endSave,
    })
    view.click(view.render().element, 'Cancel order')
    view.click(view.render().element, 'Confirm cancellation')
    await vi.waitFor(() => expect(endSave).toHaveBeenCalledTimes(1))
    expect(updated).not.toHaveBeenCalled()
    expect(view.render().html).toContain('Cancellation failed')
  })

  it('hides Cancel button and shows cancelled status and timestamp for CANCELLED order', () => {
    const cancelledAt = '2026-01-02T03:04:00Z'
    const cancelledOrder: Order = {
      ...baseOrder,
      status: 'CANCELLED',
      cancelled_at: cancelledAt,
    }
    const html = renderToStaticMarkup(
      <OrderDetail
        order={cancelledOrder}
        updated={async () => {}}
        beginSave={() => true}
        endSave={() => {}}
      />,
    )

    expect(html).toContain('Cancelled')
    expect(html).toContain(dateTime(cancelledAt))
    expect(html).not.toContain('Cancel order')
    expect(html).not.toContain('Confirm cancellation')
    expect(html).toContain('class="status"')
    expect(html).not.toContain('class="status active"')
    expect(html).not.toContain('>Close<')
  })

  it('renders optional notice banner, status badge, and footer Close button when close is provided', () => {
    const close = vi.fn()
    const view = mountOrderDetail({
      order: baseOrder,
      notice: 'Order #1 created.',
      close,
      updated: async () => {},
      beginSave: () => true,
      endSave: () => {},
    })

    const rendered = view.render()
    expect(rendered.html).toContain('class="status-banner" role="status"')
    expect(rendered.html).toContain('Order #1 created.')
    expect(rendered.html).toContain('class="status active"')
    expect(rendered.html).toContain('>Close<')

    view.click(rendered.element, 'Close')
    expect(close).toHaveBeenCalledTimes(1)

    const cancelledHtml = renderToStaticMarkup(
      <OrderDetail
        order={{
          ...baseOrder,
          status: 'CANCELLED',
          cancelled_at: '2026-01-02T03:04:00Z',
        }}
        close={close}
        updated={async () => {}}
        beginSave={() => true}
        endSave={() => {}}
      />,
    )
    expect(cancelledHtml).not.toContain('status-banner')
    expect(cancelledHtml).toContain('>Close<')
  })
})
