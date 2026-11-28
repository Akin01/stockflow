import { useCallback, useEffect, useState } from 'react'
import { api } from '../../api'
import type { Movement, Product } from '../../types'
import { dateTime, message } from '../shared/format'

export default function History({ product }: { product: Product }) {
  const [data, setData] = useState<Movement[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      setData((await api.movements(product.id)).data || [])
    } catch (err) {
      setError(message(err))
    } finally {
      setLoading(false)
    }
  }, [product.id])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <>
      <p className="muted">
        {product.sku} · {product.name}
      </p>
      {loading ? (
        <p role="status">Loading movements...</p>
      ) : error ? (
        <div className="error" role="alert">
          {error}{' '}
          <button type="button" className="link" onClick={() => void load()}>
            Retry
          </button>
        </div>
      ) : data.length ? (
        <div className="movement-list">
          {data.map((item) => (
            <div className="movement" key={item.id}>
              <div>
                <strong>
                  {item.type === 'in' ? 'Stock in' : 'Stock out'} · {item.qty}
                </strong>
                <div className="muted">{item.note || 'No note'}</div>
              </div>
              <time dateTime={item.created_at}>
                {dateTime(item.created_at)}
              </time>
            </div>
          ))}
        </div>
      ) : (
        <p className="empty">
          No movements yet. Adjust stock to add the first entry.
        </p>
      )}
    </>
  )
}
