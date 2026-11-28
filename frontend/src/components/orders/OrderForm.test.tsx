import {
  type FormEvent,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from '../../api'
import type { Order, Product } from '../../types'
import OrderForm from './OrderForm'

const hooks = {
  active: false,
  states: [] as unknown[],
  refs: [] as { current: unknown }[],
  effects: [] as Array<() => void>,
  stateIndex: 0,
  refIndex: 0,
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      if (!hooks.active) return actual.useState(initial)
      const slot = hooks.stateIndex++
      if (!(slot in hooks.states)) {
        hooks.states[slot] =
          typeof initial === 'function' ? (initial as () => T)() : initial
      }
      return [
        hooks.states[slot] as T,
        (next: T | ((prev: T) => T)) => {
          hooks.states[slot] =
            typeof next === 'function'
              ? (next as (prev: T) => T)(hooks.states[slot] as T)
              : next
        },
      ] as const
    },
    useRef<T>(initial: T) {
      if (!hooks.active) return actual.useRef(initial)
      const slot = hooks.refIndex++
      if (!(slot in hooks.refs)) {
        hooks.refs[slot] = { current: initial }
      }
      return hooks.refs[slot] as { current: T }
    },
    useEffect(effect: () => void) {
      if (!hooks.active) return actual.useEffect(effect)
      hooks.effects.push(effect)
    },
  }
})

const input = { customer: 'Ada', items: [{ sku: 'A', qty: 2 }] }
const pending = { key: 'original-key', input }
const order: Order = {
  id: 1,
  customer: 'Ada',
  status: 'CREATED',
  total: '20',
  created_at: '2026-01-01T00:00:00Z',
  cancelled_at: null,
  items: [{ sku: 'A', qty: 2, unit_price: 10 }],
}

type ElementProps = {
  children?: ReactNode
  className?: string
  type?: string
  value?: string
  disabled?: boolean
  ref?: ((el: unknown) => void) | { current: unknown }
  onClick?: () => void
  onChange?: (event: { target: { value: string } }) => void
}

function findAll(
  node: ReactNode,
  predicate: (element: ReactElement<ElementProps>) => boolean,
  found: ReactElement<ElementProps>[] = [],
): ReactElement<ElementProps>[] {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, predicate, found)
  } else if (isValidElement<ElementProps>(node)) {
    if (predicate(node)) found.push(node)
    findAll(node.props.children, predicate, found)
  }
  return found
}

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return collectText(node.props.children)
  }
  return ''
}

function mount(
  options: {
    products?: Product[]
    created?: (order: Order) => void | Promise<void>
    close?: () => void
  } = {},
) {
  hooks.states = []
  hooks.refs = []
  hooks.effects = []
  const created = options.created ?? vi.fn(async (_order: Order) => {})
  const endSave = vi.fn()
  const render = () => {
    hooks.active = true
    hooks.stateIndex = 0
    hooks.refIndex = 0
    hooks.effects = []
    try {
      return OrderForm({
        products: options.products ?? [],
        created,
        close: options.close,
        beginSave: () => true,
        endSave,
      })
    } finally {
      hooks.active = false
    }
  }
  return { render, endSave, created }
}

function submit(element: ReturnType<typeof OrderForm>) {
  return element.props.onSubmit({ preventDefault() {} } as FormEvent)
}

describe('order submission recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('locks a pending order across remounts and retries its original request', async () => {
    let saved: string | null = JSON.stringify(pending)
    vi.stubGlobal('localStorage', {
      getItem: () => saved,
      setItem: (_key: string, value: string) => {
        saved = value
      },
      removeItem: () => {
        saved = null
      },
    })
    const create = vi
      .spyOn(api, 'createOrder')
      .mockRejectedValueOnce(new Error('Connection lost'))
      .mockResolvedValueOnce(order)
    const first = mount()
    expect(renderToStaticMarkup(first.render())).toContain('details are locked')
    await submit(first.render())
    expect(saved).toBe(JSON.stringify(pending))
    const reopened = mount()
    const html = renderToStaticMarkup(reopened.render())
    expect(html).toContain('Retry order submission')
    expect(html).toContain('disabled')
    await submit(reopened.render())
    expect(create).toHaveBeenNthCalledWith(1, input, pending.key)
    expect(create).toHaveBeenNthCalledWith(2, input, pending.key)
    expect(saved).toBeNull()
    expect(reopened.created).toHaveBeenCalledWith(order)
  })

  it('unlocks after a definitive stock failure', async () => {
    let saved: string | null = JSON.stringify(pending)
    vi.stubGlobal('localStorage', {
      getItem: () => saved,
      removeItem: () => {
        saved = null
      },
    })
    vi.spyOn(api, 'createOrder').mockRejectedValue(
      new ApiError(409, {
        code: 'INSUFFICIENT_STOCK',
        message: 'Insufficient stock',
        sku: 'A',
        available: 0,
      }),
    )
    const view = mount()
    await submit(view.render())
    expect(saved).toBeNull()
    expect(renderToStaticMarkup(view.render())).toContain(
      'No order was created',
    )
  })

  it('blocks submission if saved state cannot be read', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
    })
    const create = vi.spyOn(api, 'createOrder')
    const view = mount()
    expect(renderToStaticMarkup(view.render())).toContain('cannot be read')
    await submit(view.render())
    expect(create).not.toHaveBeenCalled()
  })
})

const sampleProducts: Product[] = [
  {
    id: 1,
    sku: 'OUT-1',
    name: 'Empty SKU',
    price: 50000,
    stock: 0,
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    last_movement_at: null,
  },
  {
    id: 2,
    sku: 'OLD-1',
    name: 'Retired SKU',
    price: 30000,
    stock: 5,
    is_active: false,
    created_at: '2026-01-01T00:00:00Z',
    last_movement_at: null,
  },
  {
    id: 3,
    sku: 'ACT-1',
    name: 'Paper A4',
    price: 78000,
    stock: 49,
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    last_movement_at: null,
  },
  {
    id: 4,
    sku: 'ACT-2',
    name: 'Ink Bottle',
    price: 125000,
    stock: 12,
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    last_movement_at: null,
  },
]

describe('OrderForm UX', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('sorts active in-stock SKUs first, formats unit price, and disables zero-stock and already-selected options', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    })
    const view = mount({ products: sampleProducts })

    let element = view.render()
    const addBtn = findAll(
      element,
      (el) =>
        el.type === 'button' && collectText(el.props.children) === 'Add item',
    )[0]
    addBtn?.props.onClick?.()

    element = view.render()
    const selects = findAll(element, (el) => el.type === 'select')
    expect(selects).toHaveLength(2)

    const firstRowOptions = findAll(selects[0], (el) => el.type === 'option')
    expect(firstRowOptions.map((o) => o.props.value)).toEqual([
      '',
      'ACT-1',
      'ACT-2',
      'OLD-1',
      'OUT-1',
    ])
    expect(collectText(firstRowOptions[1])).toBe(
      'ACT-1 · Paper A4 · Rp 78.000 (49 available)',
    )
    expect(collectText(firstRowOptions[3])).toBe(
      'OLD-1 · Retired SKU · Rp 30.000 (5 available) (Inactive)',
    )
    expect(collectText(firstRowOptions[4])).toBe(
      'OUT-1 · Empty SKU · Rp 50.000 (Out of stock)',
    )
    expect(firstRowOptions[4].props.disabled).toBe(true)
    expect(firstRowOptions[1].props.disabled).toBe(false)

    selects[0].props.onChange?.({ target: { value: 'ACT-1' } })
    element = view.render()
    const updatedSelects = findAll(element, (el) => el.type === 'select')
    const secondRowOptions = findAll(
      updatedSelects[1],
      (el) => el.type === 'option',
    )
    const act1InSecondRow = secondRowOptions.find(
      (o) => o.props.value === 'ACT-1',
    )
    expect(act1InSecondRow?.props.disabled).toBe(true)
    expect(collectText(act1InSecondRow)).toContain('(Already selected)')

    const act1InFirstRow = findAll(
      updatedSelects[0],
      (el) => el.type === 'option',
    ).find((o) => o.props.value === 'ACT-1')
    expect(act1InFirstRow?.props.disabled).toBe(false)
    expect(collectText(act1InFirstRow)).not.toContain('(Already selected)')
  })

  it('computes live line subtotals, BigInt-safe estimated total, and inline stock warning without blocking submit', async () => {
    let saved: string | null = null
    vi.stubGlobal('localStorage', {
      getItem: () => saved,
      setItem: (_k: string, v: string) => {
        saved = v
      },
      removeItem: () => {
        saved = null
      },
    })
    const createSpy = vi.spyOn(api, 'createOrder').mockRejectedValue(
      new ApiError(409, {
        code: 'INSUFFICIENT_STOCK',
        message: 'Insufficient stock',
        sku: 'ACT-1',
        available: 49,
      }),
    )

    const view = mount({ products: sampleProducts })
    let element = view.render()
    const customerInput = findAll(
      element,
      (el) => el.type === 'input' && el.props.type !== 'number',
    )[0]
    customerInput.props.onChange?.({ target: { value: 'Budi' } })

    const addBtn = findAll(
      element,
      (el) =>
        el.type === 'button' && collectText(el.props.children) === 'Add item',
    )[0]
    addBtn.props.onClick?.()
    element = view.render()

    const selects = findAll(element, (el) => el.type === 'select')
    let qtyInputs = findAll(
      element,
      (el) => el.type === 'input' && el.props.type === 'number',
    )
    selects[0].props.onChange?.({ target: { value: 'ACT-1' } })
    qtyInputs[0].props.onChange?.({ target: { value: '2' } })
    selects[1].props.onChange?.({ target: { value: 'ACT-2' } })
    qtyInputs[1].props.onChange?.({ target: { value: '3' } })

    element = view.render()
    const html = renderToStaticMarkup(element)
    expect(html).toContain('2 × Rp 78.000 = Rp 156.000')
    expect(html).toContain('3 × Rp 125.000 = Rp 375.000')
    expect(html).toContain('Estimated total: Rp 531.000')
    expect(html).toContain('Final total confirmed by server')
    expect(html).not.toContain('Exceeds available stock')

    qtyInputs = findAll(
      element,
      (el) => el.type === 'input' && el.props.type === 'number',
    )
    qtyInputs[0].props.onChange?.({ target: { value: '60' } })
    element = view.render()
    const warnHtml = renderToStaticMarkup(element)
    expect(warnHtml).toContain('Exceeds available stock (49).')
    expect(warnHtml).toContain('class="preview-note warn"')

    await submit(element)
    expect(createSpy).toHaveBeenCalledTimes(1)
    expect(renderToStaticMarkup(view.render())).toContain(
      'Insufficient stock for ACT-1. Available: 49.',
    )
  })

  it('focuses customer on mount, newly added row SKU on Add item, and renders Cancel when close is provided', () => {
    vi.stubGlobal('localStorage', { getItem: () => null })
    const close = vi.fn()
    const view = mount({ products: sampleProducts, close })

    let element = view.render()
    const customerFocus = vi.fn()
    const customerInput = findAll(
      element,
      (el) => el.type === 'input' && el.props.type !== 'number',
    )[0]
    const customerRef = customerInput.props.ref
    if (customerRef && typeof customerRef === 'object') {
      customerRef.current = { focus: customerFocus }
    }
    for (const effect of hooks.effects) effect()
    expect(customerFocus).toHaveBeenCalledTimes(1)

    const cancelBtn = findAll(
      element,
      (el) =>
        el.type === 'button' && collectText(el.props.children) === 'Cancel',
    )[0]
    expect(cancelBtn?.props.type).toBe('button')
    cancelBtn?.props.onClick?.()
    expect(close).toHaveBeenCalledTimes(1)

    const addBtn = findAll(
      element,
      (el) =>
        el.type === 'button' && collectText(el.props.children) === 'Add item',
    )[0]
    addBtn.props.onClick?.()
    element = view.render()
    const selects = findAll(element, (el) => el.type === 'select')
    const secondFocus = vi.fn()
    const secondRef = selects[1].props.ref
    if (typeof secondRef === 'function') {
      secondRef({ focus: secondFocus })
    }
    for (const effect of hooks.effects) effect()
    expect(secondFocus).toHaveBeenCalledTimes(1)

    const noCloseView = mount({ products: sampleProducts })
    expect(renderToStaticMarkup(noCloseView.render())).not.toContain('>Cancel<')
  })
})
