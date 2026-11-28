import type { FormEvent } from 'react'
import { useEffect, useId, useRef, useState } from 'react'
import { ApiError, api } from '../../api'
import type { Product } from '../../types'
import { stockSchema } from '../../validation'
import Errors from '../shared/Errors'
import { message } from '../shared/format'

export default function StockForm({
  product,
  saved,
  close,
  completed,
  beginSave,
  endSave,
}: {
  product: Product
  saved: () => Promise<void>
  close: () => void
  completed: (notice?: string) => void
  beginSave: () => boolean
  endSave: () => void
}) {
  const [direction, setDirection] = useState<'in' | 'out'>('in')
  const [qty, setQty] = useState('')
  const [note, setNote] = useState('')
  const [errors, setErrors] = useState<string[]>([])
  const [qtyInvalid, setQtyInvalid] = useState(false)
  const [saving, setSaving] = useState(false)
  const qtyRef = useRef<HTMLInputElement>(null)
  const directionLabelId = useId()

  useEffect(() => {
    qtyRef.current?.focus()
  }, [])

  const parsedQty = qty.trim() === '' ? NaN : Number(qty)
  const hasValidQty = Number.isInteger(parsedQty) && parsedQty > 0
  const overDeduction =
    hasValidQty && direction === 'out' && parsedQty > product.stock
  const resultingStock = hasValidQty
    ? direction === 'in'
      ? product.stock + parsedQty
      : product.stock - parsedQty
    : null
  const statusNote =
    resultingStock === 0
      ? 'Out of stock after adjustment.'
      : resultingStock !== null && resultingStock <= 10
        ? 'Low stock after adjustment.'
        : ''

  async function submit(event: FormEvent) {
    event.preventDefault()
    const result = stockSchema.safeParse({
      type: direction,
      qty: Number(qty),
      note: note.trim(),
    })
    if (!result.success) {
      setQtyInvalid(
        result.error.issues.some((issue) => issue.path[0] === 'qty'),
      )
      setErrors(result.error.issues.map((issue) => issue.message))
      return
    }

    if (!beginSave()) return
    setSaving(true)
    setErrors([])
    setQtyInvalid(false)

    try {
      const updated = await api.adjustStock(product.id, result.data)
      await saved()
      completed(
        `Stock updated for ${updated.sku} (${product.stock} -> ${updated.stock}).`,
      )
    } catch (error) {
      if (
        error instanceof ApiError &&
        error.detail.code === 'INSUFFICIENT_STOCK'
      ) {
        setQtyInvalid(true)
      }
      setErrors([
        error instanceof ApiError && error.detail.code === 'INSUFFICIENT_STOCK'
          ? `Insufficient stock. Available: ${error.detail.available ?? 'unknown'}.`
          : message(error),
      ])
    } finally {
      endSave()
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <p className="muted">
        {product.sku} · Current stock: <strong>{product.stock}</strong>
      </p>
      <Errors errors={errors} />
      <div className="form-grid">
        <fieldset
          aria-labelledby={directionLabelId}
          style={{
            border: 0,
            margin: 0,
            padding: 0,
            minWidth: 0,
            display: 'grid',
            gap: '0.4rem',
            alignContent: 'start',
          }}
        >
          <span
            id={directionLabelId}
            style={{ fontSize: '0.82rem', fontWeight: 700 }}
          >
            Direction
          </span>
          <div className="segmented">
            <button
              type="button"
              disabled={saving}
              aria-pressed={direction === 'in'}
              onClick={() => {
                setDirection('in')
                if (qtyInvalid) setQtyInvalid(false)
              }}
            >
              Stock in
            </button>
            <button
              type="button"
              disabled={saving}
              aria-pressed={direction === 'out'}
              onClick={() => {
                setDirection('out')
                if (qtyInvalid) setQtyInvalid(false)
              }}
            >
              Stock out
            </button>
          </div>
        </fieldset>
        <label>
          Quantity
          <input
            ref={qtyRef}
            type="number"
            min="1"
            step="1"
            inputMode="numeric"
            disabled={saving}
            value={qty}
            aria-invalid={qtyInvalid || undefined}
            onChange={(e) => {
              setQty(e.target.value)
              if (qtyInvalid) setQtyInvalid(false)
            }}
          />
        </label>
        <label className="full">
          Note <span className="muted">(optional)</span>
          <textarea
            value={note}
            disabled={saving}
            placeholder="e.g. Restock delivery, damaged units, stock count"
            onChange={(e) => setNote(e.target.value)}
            rows={3}
          />
        </label>
      </div>
      {hasValidQty &&
        resultingStock !== null &&
        (overDeduction ? (
          <p className="preview-note warn" aria-live="polite">
            Exceeds current stock ({product.stock} available).
          </p>
        ) : (
          <p className="preview-note" aria-live="polite">
            Stock after adjustment: {product.stock} -&gt; {resultingStock} (
            {direction === 'in' ? `+${parsedQty}` : `-${parsedQty}`})
            {statusNote ? `. ${statusNote}` : ''}
          </p>
        ))}
      <div className="form-actions">
        <button
          type="button"
          className="secondary"
          onClick={close}
          disabled={saving}
        >
          Cancel
        </button>
        <button type="submit" disabled={saving}>
          {saving ? 'Saving...' : 'Save adjustment'}
        </button>
      </div>
    </form>
  )
}
