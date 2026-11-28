import type { FormEvent } from 'react'
import { useEffect, useRef, useState } from 'react'
import { ApiError, api } from '../../api'
import type { Product, ProductInput } from '../../types'
import { productSchema } from '../../validation'
import Errors from '../shared/Errors'
import { message } from '../shared/format'

export default function ProductForm({
  product,
  saved,
  close,
  completed,
  beginSave,
  endSave,
}: {
  product?: Product
  saved: () => Promise<void>
  close: () => void
  completed: (notice?: string) => void
  beginSave: () => boolean
  endSave: () => void
}) {
  const [sku, setSku] = useState(product?.sku ?? '')
  const [name, setName] = useState(product?.name ?? '')
  const [price, setPrice] = useState(product ? String(product.price) : '')
  const [active, setActive] = useState(product?.is_active ?? true)
  const [errors, setErrors] = useState<string[]>([])
  const [skuInvalid, setSkuInvalid] = useState(false)
  const [saving, setSaving] = useState(false)
  const skuRef = useRef<HTMLInputElement>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const hasHistory = product != null && product.last_movement_at !== null

  useEffect(() => {
    if (hasHistory) nameRef.current?.focus()
    else skuRef.current?.focus()
  }, [hasHistory])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const input: ProductInput = {
      sku: sku.trim(),
      name: name.trim(),
      price: price.trim() ? Number(price) : NaN,
      is_active: active,
    }
    const result = productSchema.safeParse(input)
    if (!result.success) {
      setSkuInvalid(
        result.error.issues.some((issue) => issue.path[0] === 'sku'),
      )
      setErrors(result.error.issues.map((issue) => issue.message))
      return
    }

    if (!beginSave()) return
    setSaving(true)
    setErrors([])
    setSkuInvalid(false)

    try {
      const savedProduct = product
        ? await api.updateProduct(product.id, input)
        : await api.createProduct(input)
      await saved()
      completed(
        `Product ${savedProduct.sku} ${product ? 'updated' : 'created'}.`,
      )
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.detail.code === 'DUPLICATE_SKU' ||
          error.detail.code === 'PRODUCT_HAS_HISTORY')
      ) {
        setSkuInvalid(true)
      }
      setErrors([message(error)])
    } finally {
      endSave()
      setSaving(false)
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <Errors errors={errors} />
      <div className="form-grid">
        <label>
          SKU
          <input
            ref={skuRef}
            value={sku}
            disabled={saving}
            aria-invalid={skuInvalid || undefined}
            onChange={(e) => {
              setSku(e.target.value)
              if (skuInvalid) setSkuInvalid(false)
            }}
          />
          {hasHistory && (
            <span className="field-hint">
              SKU cannot be changed after stock or order history exists.
            </span>
          )}
        </label>
        <label>
          Product name
          <input
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={saving}
          />
        </label>
        <label>
          Price (IDR)
          <input
            type="number"
            min="0"
            step="1"
            inputMode="numeric"
            value={price}
            disabled={saving}
            onChange={(e) => setPrice(e.target.value)}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => setActive(e.target.checked)}
            disabled={saving}
          />{' '}
          Active product
        </label>
      </div>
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
          {saving ? 'Saving...' : product ? 'Save changes' : 'Create product'}
        </button>
      </div>
    </form>
  )
}
