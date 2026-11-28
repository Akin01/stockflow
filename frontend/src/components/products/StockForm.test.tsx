import type * as React from 'react'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from '../../api'
import type { Product } from '../../types'
import StockForm from './StockForm'

const hooks = vi.hoisted(() => ({
  active: false,
  states: [] as unknown[],
  refs: [] as { current: unknown }[],
  stateIndex: 0,
  refIndex: 0,
  effects: [] as (() => void)[],
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof React>()
  return {
    ...actual,
    useState<T>(initial: T | (() => T)) {
      if (!hooks.active) return actual.useState(initial)
      const slot = hooks.stateIndex++
      if (!(slot in hooks.states)) {
        hooks.states[slot] =
          typeof initial === 'function' ? (initial as () => T)() : initial
      }
      const setState = (next: T | ((prev: T) => T)) => {
        hooks.states[slot] =
          typeof next === 'function'
            ? (next as (prev: T) => T)(hooks.states[slot] as T)
            : next
      }
      return [hookSafe(hooks.states[slot] as T), setState] as const
    },
    useRef<T>(initial: T) {
      if (!hooks.active) return actual.useRef(initial)
      const slot = hooks.refIndex++
      hooks.refs[slot] ??= { current: initial }
      return hooks.refs[slot]
    },
    useEffect(effect: () => void) {
      if (!hooks.active) return actual.useEffect(effect)
      hooks.effects.push(effect)
    },
    useId() {
      if (!hooks.active) return actual.useId()
      return 'stock-direction-label'
    },
  }
})

function hookSafe<T>(value: T): T {
  return value
}

type ElementProps = {
  children?: ReactNode
  type?: string
  value?: string
  placeholder?: string
  'aria-pressed'?: boolean
  'aria-invalid'?: boolean
  onClick?: () => void
  onChange?: (event: { target: { value: string } }) => void
  onSubmit?: (event: { preventDefault: () => void }) => void
}

function collectText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(collectText).join('')
  if (isValidElement<ElementProps>(node)) {
    return collectText(node.props.children)
  }
  return ''
}

function find(
  node: ReactNode,
  predicate: (element: ReactElement<ElementProps>) => boolean,
): ReactElement<ElementProps> | null {
  if (node == null || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, predicate)
      if (found) return found
    }
    return null
  }
  if (isValidElement<ElementProps>(node)) {
    if (predicate(node)) return node
    return find(node.props.children, predicate)
  }
  return null
}

function mountStockForm(
  overrides: Partial<{
    product: Product
    saved: () => Promise<void>
    close: () => void
    completed: (notice?: string) => void
    beginSave: () => boolean
    endSave: () => void
  }> = {},
) {
  hooks.states = []
  hooks.refs = []
  hooks.effects = []

  const props = {
    product: baseProduct,
    saved: vi.fn(async () => {}),
    close: vi.fn(),
    completed: vi.fn(),
    beginSave: vi.fn(() => true),
    endSave: vi.fn(),
    ...overrides,
  }

  const render = () => {
    hooks.active = true
    hooks.stateIndex = 0
    hooks.refIndex = 0
    hooks.effects = []
    try {
      const element = StockForm(props)
      return {
        element,
        html: renderToStaticMarkup(element),
      }
    } finally {
      hooks.active = false
    }
  }

  return {
    props,
    render,
    clickButton(element: ReactNode, label: string) {
      const button = find(
        element,
        (el) =>
          el.type === 'button' && collectText(el.props.children) === label,
      )
      if (!button?.props.onClick) {
        throw new Error(`Button "${label}" not found`)
      }
      button.props.onClick()
    },
    setQuantity(element: ReactNode, value: string) {
      const input = find(
        element,
        (el) => el.type === 'input' && el.props.type === 'number',
      )
      if (!input?.props.onChange) {
        throw new Error('Quantity input not found')
      }
      input.props.onChange({ target: { value } })
    },
    setNote(element: ReactNode, value: string) {
      const textarea = find(element, (el) => el.type === 'textarea')
      if (!textarea?.props.onChange) {
        throw new Error('Note textarea not found')
      }
      textarea.props.onChange({ target: { value } })
    },
    submit(element: ReactNode) {
      const form = find(element, (el) => el.type === 'form')
      if (!form?.props.onSubmit) {
        throw new Error('Form not found')
      }
      return form.props.onSubmit({ preventDefault: () => {} })
    },
  }
}

const baseProduct: Product = {
  id: 7,
  sku: 'RICE-5KG',
  name: 'Jasmine Rice 5kg',
  price: 78000,
  stock: 49,
  is_active: true,
  created_at: '2026-01-01T00:00:00Z',
  last_movement_at: null,
}

describe('StockForm', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    hooks.states = []
    hooks.refs = []
    hooks.effects = []
  })

  it('switches segmented Stock in / Stock out toggle and updates live preview', () => {
    const view = mountStockForm()

    let rendered = view.render()
    const focus = vi.fn()
    hooks.refs[0].current = { focus }
    for (const effect of hooks.effects) effect()
    expect(focus).toHaveBeenCalledTimes(1)

    expect(rendered.html).toContain('aria-pressed="true">Stock in</button>')
    expect(rendered.html).toContain('aria-pressed="false">Stock out</button>')
    expect(rendered.html).toContain(
      'placeholder="e.g. Restock delivery, damaged units, stock count"',
    )

    view.setQuantity(rendered.element, '10')
    rendered = view.render()
    expect(rendered.html).toContain('class="preview-note"')
    expect(rendered.html).toContain('Stock after adjustment: 49 -&gt; 59 (+10)')

    view.clickButton(rendered.element, 'Stock out')
    rendered = view.render()
    view.setQuantity(rendered.element, '5')
    rendered = view.render()
    expect(rendered.html).toContain('aria-pressed="false">Stock in</button>')
    expect(rendered.html).toContain('aria-pressed="true">Stock out</button>')
    expect(rendered.html).toContain('Stock after adjustment: 49 -&gt; 44 (-5)')

    view.setQuantity(rendered.element, '49')
    rendered = view.render()
    expect(rendered.html).toContain(
      'Stock after adjustment: 49 -&gt; 0 (-49). Out of stock after adjustment.',
    )
  })

  it('shows inline warning on over-deduction and renders 409 INSUFFICIENT_STOCK available qty', async () => {
    vi.spyOn(api, 'adjustStock').mockRejectedValue(
      new ApiError(409, {
        code: 'INSUFFICIENT_STOCK',
        message: 'Insufficient stock',
        available: 12,
      }),
    )

    const view = mountStockForm()
    let rendered = view.render()

    view.clickButton(rendered.element, 'Stock out')
    rendered = view.render()
    view.setQuantity(rendered.element, '60')
    rendered = view.render()

    expect(rendered.html).toContain('class="preview-note warn"')
    expect(rendered.html).toContain('Exceeds current stock (49 available).')

    await view.submit(rendered.element)
    rendered = view.render()

    expect(rendered.html).toContain('Insufficient stock. Available: 12.')
    expect(rendered.html).toContain('aria-invalid="true"')
    expect(view.props.completed).not.toHaveBeenCalled()
    expect(view.props.endSave).toHaveBeenCalledTimes(1)
  })

  it('calls api.adjustStock on valid submit and passes notice to completed', async () => {
    const updatedProduct: Product = {
      ...baseProduct,
      stock: 59,
      last_movement_at: '2026-01-02T00:00:00Z',
    }
    const adjustSpy = vi
      .spyOn(api, 'adjustStock')
      .mockResolvedValue(updatedProduct)

    const view = mountStockForm()
    let rendered = view.render()
    view.setQuantity(rendered.element, '10')
    view.setNote(rendered.element, '  Morning delivery  ')
    rendered = view.render()

    await view.submit(rendered.element)

    expect(view.props.beginSave).toHaveBeenCalledTimes(1)
    expect(adjustSpy).toHaveBeenCalledWith(baseProduct.id, {
      type: 'in',
      qty: 10,
      note: 'Morning delivery',
    })
    expect(view.props.saved).toHaveBeenCalledTimes(1)
    expect(view.props.completed).toHaveBeenCalledWith(
      'Stock updated for RICE-5KG (49 -> 59).',
    )
    expect(view.props.endSave).toHaveBeenCalledTimes(1)
  })
})
