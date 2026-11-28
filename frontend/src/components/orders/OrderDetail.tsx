import { useState } from 'react'
import { api } from '../../api'
import type { Order } from '../../types'
import { money } from '../../validation'
import Errors from '../shared/Errors'
import { dateTime, message } from '../shared/format'

export default function OrderDetail({
  order,
  notice,
  close,
  updated,
  beginSave,
  endSave,
}: {
  order: Order
  notice?: string
  close?: () => void
  updated: (order: Order) => void | Promise<void>
  beginSave: () => boolean
  endSave: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function cancel() {
    if (!beginSave()) return
    setSaving(true)
    setError('')

    try {
      let result: Order
      try {
        result = await api.cancelOrder(order.id)
      } catch (err) {
        try {
          const current = await api.order(order.id)
          if (current.status === 'CANCELLED') {
            await updated(current)
            setConfirming(false)
            return
          }
        } catch {
          // Keep the cancellation error if reconciliation cannot complete.
        }
        setError(message(err))
        return
      }
      await updated(result)
      setConfirming(false)
    } catch (err) {
      setError(message(err))
    } finally {
      endSave()
      setSaving(false)
    }
  }

  return (
    <>
      {notice && (
        <p className="status-banner" role="status">
          {notice}
        </p>
      )}
      <div className="detail-meta">
        <div>
          <span className="muted">Customer</span>
          <strong>{order.customer}</strong>
        </div>
        <div>
          <span className="muted">Status</span>
          <span
            className={order.status === 'CREATED' ? 'status active' : 'status'}
          >
            {order.status === 'CREATED' ? 'Created' : 'Cancelled'}
          </span>
        </div>
        <div>
          <span className="muted">Created</span>
          <strong>{dateTime(order.created_at)}</strong>
        </div>
        {order.cancelled_at && (
          <div>
            <span className="muted">Cancelled</span>
            <strong>{dateTime(order.cancelled_at)}</strong>
          </div>
        )}
      </div>
      <Errors errors={error ? [error] : []} />
      <div className="order-lines">
        {order.items.map((item) => (
          <div className="order-line" key={item.sku}>
            <div>
              <strong>{item.sku}</strong>
              <div className="muted">
                {item.qty} × {money(item.unit_price)}
              </div>
            </div>
            <strong>{money(BigInt(item.qty) * BigInt(item.unit_price))}</strong>
          </div>
        ))}
        <div className="order-line total">
          <strong>Total</strong>
          <strong>{money(order.total)}</strong>
        </div>
      </div>
      {order.status === 'CREATED' && confirming ? (
        <div className="confirmation">
          <p>Cancel this order and restore its stock?</p>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => setConfirming(false)}
              disabled={saving}
            >
              Keep order
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => void cancel()}
              disabled={saving}
            >
              {saving ? 'Cancelling...' : 'Confirm cancellation'}
            </button>
          </div>
        </div>
      ) : (
        (order.status === 'CREATED' || close) && (
          <div className="form-actions">
            {order.status === 'CREATED' && (
              <button
                type="button"
                className="secondary"
                onClick={() => setConfirming(true)}
              >
                Cancel order
              </button>
            )}
            {close && (
              <button type="button" onClick={close}>
                Close
              </button>
            )}
          </div>
        )
      )}
    </>
  )
}
