import type { FormEvent } from 'react'
import { useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../../api'
import type { Order, OrderInput, Product } from '../../types'
import { money, orderSchema } from '../../validation'
import Errors from '../shared/Errors'
import { message } from '../shared/format'

interface OrderRow {
  id: string
  sku: string
  qty: string
}

interface RowErrors {
  sku?: string
  qty?: string
}

interface PendingOrder {
  key: string
  input: OrderInput
}

const pendingOrderStorageKey = 'stockflow.pendingOrder'

function readPendingOrder(): { pending: PendingOrder | null; problem: string } {
  try {
    const raw = localStorage.getItem(pendingOrderStorageKey)
    if (raw === null) return { pending: null, problem: '' }
    const value: unknown = JSON.parse(raw)
    if (
      typeof value !== 'object' ||
      value === null ||
      !('key' in value) ||
      typeof value.key !== 'string' ||
      !value.key ||
      !('input' in value) ||
      !orderSchema.safeParse(value.input).success
    )
      throw new Error('Invalid pending order')
    return { pending: value as PendingOrder, problem: '' }
  } catch {
    return {
      pending: null,
      problem:
        'The saved order submission cannot be read. Order creation is unavailable until browser storage is restored.',
    }
  }
}

function createRow(): OrderRow {
  return { id: crypto.randomUUID(), sku: '', qty: '' }
}

function parsePositiveQty(value: string): number | null {
  const trimmed = value.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const parsed = Number(trimmed)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null
  return parsed
}

function productRank(product: Product): number {
  if (product.is_active && product.stock > 0) return 0
  if (product.stock > 0) return 1
  if (product.is_active) return 2
  return 3
}

export default function OrderForm({
  products,
  created,
  close,
  beginSave,
  endSave,
}: {
  products: Product[]
  created: (order: Order) => void | Promise<void>
  close?: () => void
  beginSave: () => boolean
  endSave: () => void
}) {
  const [recovery, setRecovery] = useState(readPendingOrder)
  const pending = recovery.pending
  const [customer, setCustomer] = useState(() => pending?.input.customer ?? '')
  const [items, setItems] = useState<OrderRow[]>(() =>
    pending
      ? pending.input.items.map((item) => ({
          id: crypto.randomUUID(),
          sku: item.sku,
          qty: String(item.qty),
        }))
      : [createRow()],
  )
  const [errors, setErrors] = useState<string[]>([])
  const [customerError, setCustomerError] = useState('')
  const [rowErrors, setRowErrors] = useState<Record<string, RowErrors>>({})
  const [conflict, setConflict] = useState<{
    sku: string
    available?: number
  } | null>(null)
  const [saving, setSaving] = useState(false)
  const customerRef = useRef<HTMLInputElement>(null)
  const skuRefs = useRef<Record<string, HTMLSelectElement | null>>({})
  const pendingFocusRowId = useRef<string | null>(null)

  useEffect(() => {
    customerRef.current?.focus()
  }, [])

  useEffect(() => {
    const rowId = pendingFocusRowId.current
    if (!rowId) return
    const target = items.some((item) => item.id === rowId)
      ? skuRefs.current[rowId]
      : null
    if (target) {
      target.focus()
      pendingFocusRowId.current = null
    }
  }, [items])

  function update(id: string, field: 'sku' | 'qty', value: string) {
    setItems((current) =>
      current.map((item) =>
        item.id === id ? { ...item, [field]: value } : item,
      ),
    )
    setConflict(null)
    setRowErrors((current) => {
      const next: Record<string, RowErrors> = {}
      for (const [rowId, rowError] of Object.entries(current)) {
        if (rowId === id) {
          const remaining: RowErrors = { ...rowError, [field]: undefined }
          if (remaining.sku || remaining.qty) next[rowId] = remaining
          continue
        }
        // Editing a SKU can resolve a duplicate-SKU error on another row.
        const sku =
          field === 'sku' && rowError.sku?.endsWith('is repeated.')
            ? undefined
            : rowError.sku
        if (sku || rowError.qty) next[rowId] = { ...rowError, sku }
      }
      return next
    })
  }

  function removeRow(id: string) {
    setItems((current) => current.filter((item) => item.id !== id))
    setConflict(null)
    setRowErrors((current) => {
      const next: Record<string, RowErrors> = {}
      for (const [rowId, rowError] of Object.entries(current)) {
        if (rowId === id) continue
        const sku = rowError.sku?.endsWith('is repeated.')
          ? undefined
          : rowError.sku
        if (sku || rowError.qty) next[rowId] = { ...rowError, sku }
      }
      return next
    })
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    const input: OrderInput = pending?.input ?? {
      customer: customer.trim(),
      items: items.map((item) => ({ sku: item.sku, qty: Number(item.qty) })),
    }
    if (recovery.problem) return
    const result = orderSchema.safeParse(input)
    if (!result.success) {
      let nextCustomerError = ''
      const nextRowErrors: Record<string, RowErrors> = {}
      for (const issue of result.error.issues) {
        if (issue.path[0] === 'customer' && !nextCustomerError) {
          nextCustomerError = issue.message
        } else if (
          issue.path[0] === 'items' &&
          typeof issue.path[1] === 'number'
        ) {
          const row = items[issue.path[1]]
          const field = issue.path[2]
          if (row && (field === 'sku' || field === 'qty')) {
            nextRowErrors[row.id] ??= {}
            nextRowErrors[row.id][field] ??= issue.message
          }
        }
      }
      setCustomerError(nextCustomerError)
      setRowErrors(nextRowErrors)
      setErrors(
        Array.from(new Set(result.error.issues.map((issue) => issue.message))),
      )
      return
    }

    if (!beginSave()) return
    setSaving(true)
    setErrors([])
    setCustomerError('')
    setRowErrors({})
    setConflict(null)

    let submission = pending
    try {
      const stored = readPendingOrder()
      if (stored.problem) throw new Error(stored.problem)
      if (
        stored.pending &&
        (!submission || stored.pending.key !== submission.key)
      ) {
        setRecovery(stored)
        setCustomer(stored.pending.input.customer)
        setItems(
          stored.pending.input.items.map((item) => ({
            id: crypto.randomUUID(),
            sku: item.sku,
            qty: String(item.qty),
          })),
        )
        setErrors([
          'Another order submission is pending. Reopen the form to review and retry it.',
        ])
        endSave()
        setSaving(false)
        return
      }
      if (
        submission &&
        (!stored.pending ||
          JSON.stringify(stored.pending) !== JSON.stringify(submission))
      ) {
        throw new Error('The saved order submission changed.')
      }
      if (!submission) {
        const next = { key: crypto.randomUUID(), input }
        localStorage.setItem(pendingOrderStorageKey, JSON.stringify(next))
        submission = next
        setRecovery({ pending: submission, problem: '' })
      }
    } catch {
      setErrors([
        'The order could not be saved in browser storage. No request was sent; restore browser storage and try again.',
      ])
      endSave()
      setSaving(false)
      return
    }

    let order: Order
    try {
      order = await api.createOrder(submission.input, submission.key)
    } catch (error) {
      try {
        const safeFailure =
          error instanceof ApiError &&
          (error.detail.code === 'INSUFFICIENT_STOCK' ||
            error.detail.code === 'VALIDATION_ERROR')
        if (safeFailure) {
          try {
            localStorage.removeItem(pendingOrderStorageKey)
            setRecovery({ pending: null, problem: '' })
          } catch {
            setErrors([
              message(error),
              'The saved submission could not be cleared. Restore browser storage and retry this order.',
            ])
            return
          }
        }
        if (
          error instanceof ApiError &&
          error.detail.code === 'INSUFFICIENT_STOCK' &&
          error.detail.sku
        ) {
          setConflict({
            sku: error.detail.sku,
            available: error.detail.available,
          })
          setErrors([
            `Insufficient stock for ${error.detail.sku}. Available: ${error.detail.available ?? 'unknown'}. No order was created.`,
          ])
        } else {
          setErrors([message(error)])
        }
        return
      } finally {
        endSave()
        setSaving(false)
      }
    }
    try {
      try {
        localStorage.removeItem(pendingOrderStorageKey)
        setRecovery({ pending: null, problem: '' })
      } catch {
        setErrors([
          'The order was created, but the saved submission could not be cleared. Restore browser storage before creating another order.',
        ])
      }
      await created(order)
    } catch (error) {
      setErrors([message(error)])
    } finally {
      endSave()
      setSaving(false)
    }
  }

  const productBySku = new Map(
    products.map((product) => [product.sku, product]),
  )
  const sortedProducts = [...products].sort(
    (a, b) => productRank(a) - productRank(b),
  )

  let estimatedTotal = 0n
  for (const item of items) {
    const selectedProduct = item.sku ? productBySku.get(item.sku) : undefined
    const parsedQty = parsePositiveQty(item.qty)
    if (selectedProduct && parsedQty !== null) {
      estimatedTotal += BigInt(parsedQty) * BigInt(selectedProduct.price)
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      {pending && (
        <p role="status">
          This order may already have been created. Its details are locked until
          you retry the same submission and its outcome is confirmed.
        </p>
      )}
      {recovery.problem && <Errors errors={[recovery.problem]} />}
      <Errors errors={errors} />
      <label>
        Customer name
        <input
          ref={customerRef}
          value={customer}
          onChange={(e) => {
            setCustomer(e.target.value)
            setCustomerError('')
          }}
          aria-invalid={Boolean(customerError)}
          disabled={saving || Boolean(pending) || Boolean(recovery.problem)}
        />
        {customerError && <span className="field-error">{customerError}</span>}
      </label>
      <div className="order-items">
        <div className="subheading">
          <h3>Items</h3>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              const row = createRow()
              pendingFocusRowId.current = row.id
              setItems((current) => [...current, row])
            }}
            disabled={saving || Boolean(pending) || Boolean(recovery.problem)}
          >
            Add item
          </button>
        </div>
        {items.length === 0 ? (
          <p className="muted">
            No items added. Click Add item to include a product.
          </p>
        ) : (
          items.map((item, index) => {
            const rowError = rowErrors[item.id]
            const skuError =
              rowError?.sku ??
              (conflict?.sku === item.sku
                ? `Available: ${conflict.available ?? 'unknown'}`
                : undefined)
            const qtyError = rowError?.qty
            const selectedProduct = item.sku
              ? productBySku.get(item.sku)
              : undefined
            const parsedQty = parsePositiveQty(item.qty)
            const lineSubtotal =
              selectedProduct && parsedQty !== null
                ? BigInt(parsedQty) * BigInt(selectedProduct.price)
                : null
            const exceedsStock =
              selectedProduct !== undefined &&
              parsedQty !== null &&
              parsedQty > selectedProduct.stock

            return (
              <div
                className={
                  skuError || qtyError ? 'item-row item-error' : 'item-row'
                }
                key={item.id}
              >
                <label>
                  SKU
                  <select
                    ref={(el) => {
                      if (el) skuRefs.current[item.id] = el
                      else delete skuRefs.current[item.id]
                    }}
                    value={item.sku}
                    onChange={(e) => update(item.id, 'sku', e.target.value)}
                    aria-invalid={Boolean(skuError)}
                    disabled={
                      saving || Boolean(pending) || Boolean(recovery.problem)
                    }
                  >
                    <option value="">Select product</option>
                    {sortedProducts.map((product) => {
                      const selectedHere = item.sku === product.sku
                      const selectedElsewhere =
                        !selectedHere &&
                        items.some(
                          (other) =>
                            other.id !== item.id && other.sku === product.sku,
                        )
                      const outOfStock = product.stock === 0
                      const disabled =
                        selectedElsewhere || (outOfStock && !selectedHere)
                      const stockLabel = outOfStock
                        ? 'Out of stock'
                        : `${product.stock} available`
                      const inactiveLabel = product.is_active
                        ? ''
                        : ' (Inactive)'
                      const duplicateLabel = selectedElsewhere
                        ? ' (Already selected)'
                        : ''
                      const optionLabel = `${product.sku} · ${product.name} · ${money(product.price)} (${stockLabel})${inactiveLabel}${duplicateLabel}`

                      return (
                        <option
                          key={product.id}
                          value={product.sku}
                          disabled={disabled}
                        >
                          {optionLabel}
                        </option>
                      )
                    })}
                  </select>
                  {skuError && <span className="field-error">{skuError}</span>}
                </label>
                <label>
                  Quantity
                  <input
                    type="number"
                    min="1"
                    step="1"
                    inputMode="numeric"
                    value={item.qty}
                    onChange={(e) => update(item.id, 'qty', e.target.value)}
                    aria-invalid={Boolean(qtyError)}
                    disabled={
                      saving || Boolean(pending) || Boolean(recovery.problem)
                    }
                  />
                  {qtyError && <span className="field-error">{qtyError}</span>}
                </label>
                <button
                  type="button"
                  className="quiet"
                  onClick={() => removeRow(item.id)}
                  aria-label={`Remove item ${index + 1}`}
                  disabled={
                    saving || Boolean(pending) || Boolean(recovery.problem)
                  }
                >
                  Remove
                </button>
                {lineSubtotal !== null &&
                  selectedProduct &&
                  parsedQty !== null && (
                    <p className="line-subtotal">
                      {parsedQty} × {money(selectedProduct.price)} ={' '}
                      {money(lineSubtotal)}
                    </p>
                  )}
                {exceedsStock && selectedProduct && (
                  <p className="preview-note warn">
                    Exceeds available stock ({selectedProduct.stock}).
                  </p>
                )}
              </div>
            )
          })
        )}
      </div>
      <div className="order-estimate">
        <strong>Estimated total: {money(estimatedTotal)}</strong>
        <span className="muted">Final total confirmed by server</span>
      </div>
      <div className="form-actions">
        {close && (
          <button
            type="button"
            className="secondary"
            onClick={() => close()}
            disabled={saving}
          >
            Cancel
          </button>
        )}
        <button type="submit" disabled={saving || Boolean(recovery.problem)}>
          {saving
            ? 'Creating...'
            : pending
              ? 'Retry order submission'
              : 'Create order'}
        </button>
      </div>
    </form>
  )
}
