import type { FormEvent } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, api } from './api'
import DailySales from './components/orders/DailySales'
import OrderDetail from './components/orders/OrderDetail'
import OrderForm from './components/orders/OrderForm'
import History from './components/products/History'
import ProductForm from './components/products/ProductForm'
import StockForm from './components/products/StockForm'
import { dateTime, message } from './components/shared/format'
import Modal from './components/shared/Modal'
import { useDebounce } from './hooks/useDebounce'
import type { Order, Product } from './types'
import { money, orderLookupSchema, relativeTime } from './validation'

type Dialog =
  | { kind: 'product'; product?: Product }
  | { kind: 'stock'; product: Product }
  | { kind: 'history'; product: Product }
  | { kind: 'order' }
  | { kind: 'detail'; order: Order }
  | null

type Filter = 'all' | 'active' | 'inactive' | 'low'

interface RecentOrder {
  id: number
  customer: string
  status: Order['status']
}

const recentOrdersKey = 'stockflow.recentOrders'

function readRecentOrders(): RecentOrder[] {
  try {
    const raw = sessionStorage.getItem(recentOrdersKey)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (item): item is RecentOrder =>
          typeof item === 'object' &&
          item !== null &&
          'id' in item &&
          typeof item.id === 'number' &&
          Number.isInteger(item.id) &&
          item.id > 0 &&
          'customer' in item &&
          typeof item.customer === 'string' &&
          'status' in item &&
          (item.status === 'CREATED' || item.status === 'CANCELLED'),
      )
      .slice(0, 6)
  } catch {
    return []
  }
}

function writeRecentOrders(orders: RecentOrder[]) {
  try {
    sessionStorage.setItem(recentOrdersKey, JSON.stringify(orders))
  } catch {
    // Ignore storage failures when sessionStorage is unavailable.
  }
}

export default function App() {
  const [products, setProducts] = useState<Product[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [dialog, setDialog] = useState<Dialog>(null)
  const [orderNotice, setOrderNotice] = useState('')
  const [orderId, setOrderId] = useState('')
  const [lookupError, setLookupError] = useState('')
  const [lookingUp, setLookingUp] = useState(false)
  const [recentOrders, setRecentOrders] =
    useState<RecentOrder[]>(readRecentOrders)
  const [salesVersion, setSalesVersion] = useState(0)
  const debounced = useDebounce(search.trim().toLowerCase(), 250)
  const refreshVersion = useRef(0)
  const dialogVersion = useRef(0)
  const busyRef = useRef(false)
  const deletingRef = useRef(false)
  const cancelDeleteRef = useRef<HTMLButtonElement>(null)
  const [busy, setBusy] = useState(false)

  function openDialog(next: Dialog) {
    if (busyRef.current) return
    if (next) setConfirmDeleteId(null)
    if (next?.kind !== 'detail') setOrderNotice('')
    dialogVersion.current++
    setDialog(next)
  }

  function closeDialog() {
    openDialog(null)
  }

  function completeDialog(source: Dialog, notice?: string) {
    dialogVersion.current++
    setDialog((current) => (current === source ? null : current))
    if (notice) {
      setActionError('')
      setStatusMessage(notice)
    }
  }

  function recordRecentOrder(order: Order) {
    setRecentOrders((current) => {
      const next: RecentOrder[] = [
        { id: order.id, customer: order.customer, status: order.status },
        ...current.filter((item) => item.id !== order.id),
      ].slice(0, 6)
      writeRecentOrders(next)
      return next
    })
  }

  function pruneRecentOrder(id: number) {
    setRecentOrders((current) => {
      const next = current.filter((item) => item.id !== id)
      if (next.length !== current.length) writeRecentOrders(next)
      return next
    })
  }

  function beginSave() {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    return true
  }

  function endSave() {
    busyRef.current = false
    setBusy(false)
  }

  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current
    setLoading(true)
    setError('')
    try {
      const result = await api.allProducts()
      if (version === refreshVersion.current) setProducts(result)
    } catch (err) {
      if (version === refreshVersion.current) setError(message(err))
    } finally {
      if (version === refreshVersion.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (confirmDeleteId !== null) {
      cancelDeleteRef.current?.focus()
    }
  }, [confirmDeleteId])

  async function remove(product: Product) {
    if (deletingRef.current) return
    deletingRef.current = true
    setDeletingId(product.id)
    setActionError('')
    setStatusMessage('')
    try {
      await api.deleteProduct(product.id)
      setConfirmDeleteId((current) => (current === product.id ? null : current))
      setStatusMessage(`Product ${product.sku} deleted.`)
      await refresh()
    } catch (err) {
      setConfirmDeleteId(null)
      setActionError(
        err instanceof ApiError && err.detail.code === 'PRODUCT_HAS_HISTORY'
          ? 'This product has movement history and cannot be deleted.'
          : message(err),
      )
    } finally {
      deletingRef.current = false
      setDeletingId(null)
    }
  }

  async function openOrderById(id: number) {
    if (lookingUp) return
    const version = dialogVersion.current
    setLookingUp(true)
    setLookupError('')
    try {
      const order = await api.order(id)
      recordRecentOrder(order)
      if (version === dialogVersion.current && !busyRef.current) {
        setOrderNotice('')
        openDialog({ kind: 'detail', order })
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        pruneRecentOrder(id)
      }
      setLookupError(message(err))
    } finally {
      setLookingUp(false)
    }
  }

  async function lookup(event: FormEvent) {
    event.preventDefault()
    const result = orderLookupSchema.safeParse(
      orderId.trim() ? Number(orderId) : NaN,
    )
    if (!result.success) {
      setLookupError(result.error.issues[0].message)
      return
    }
    await openOrderById(result.data)
  }

  async function showOrder(order: Order, source: Dialog, notice = '') {
    dialogVersion.current++
    setOrderNotice(notice)
    setDialog((current) =>
      current === source ? { kind: 'detail', order } : current,
    )
    recordRecentOrder(order)
    setSalesVersion((version) => version + 1)
    await refresh()
  }

  const visible = products.filter(
    (product) =>
      (!debounced ||
        product.sku.toLowerCase().includes(debounced) ||
        product.name.toLowerCase().includes(debounced)) &&
      (filter === 'all' ||
        (filter === 'active' && product.is_active) ||
        (filter === 'inactive' && !product.is_active) ||
        (filter === 'low' && product.stock <= 10)),
  )
  const low = products.filter((product) => product.stock <= 10).length

  return (
    <div className="app">
      <main>
        <header className="page-heading">
          <div>
            <h1>StockFlow</h1>
          </div>
          <div className="actions">
            <button
              type="button"
              className="secondary"
              onClick={() => openDialog({ kind: 'order' })}
            >
              Create order
            </button>
            <button
              type="button"
              onClick={() => openDialog({ kind: 'product' })}
            >
              Add product
            </button>
          </div>
        </header>
        <section aria-label="Inventory summary" className="summary">
          <button
            type="button"
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            <span>Total products</span>
            <strong>{loading || error ? '–' : products.length}</strong>
          </button>
          <button
            type="button"
            aria-pressed={filter === 'active'}
            onClick={() =>
              setFilter((current) => (current === 'active' ? 'all' : 'active'))
            }
          >
            <span>Active products</span>
            <strong>
              {loading || error
                ? '–'
                : products.filter((p) => p.is_active).length}
            </strong>
          </button>
          <div>
            <span>Stock value</span>
            <strong>
              {loading || error
                ? '–'
                : money(
                    products.reduce(
                      (total, p) => total + BigInt(p.price) * BigInt(p.stock),
                      0n,
                    ),
                  )}
            </strong>
          </div>
          <button
            type="button"
            aria-pressed={filter === 'low'}
            onClick={() =>
              setFilter((current) => (current === 'low' ? 'all' : 'low'))
            }
          >
            <span>
              Low stock <small>≤ 10 units</small>
            </span>
            <strong>{loading || error ? '–' : low}</strong>
          </button>
        </section>
        <DailySales refreshVersion={salesVersion} />
        <section className="ledger" aria-labelledby="products-title">
          <div className="section-head">
            <div>
              <h2 id="products-title">Products</h2>
              {!loading && !error && (
                <p className="muted">
                  {visible.length} of {products.length} products
                </p>
              )}
            </div>
            <div className="filters">
              <div className="filter-field">
                <label htmlFor="product-search">Search</label>
                <div className="search-wrap">
                  <input
                    id="product-search"
                    type="search"
                    placeholder="Search SKU or name"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  {search && (
                    <button
                      type="button"
                      className="secondary search-clear"
                      onClick={() => setSearch('')}
                      aria-label="Clear search"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <label>
                Filter
                <select
                  value={filter}
                  onChange={(e) => setFilter(e.target.value as Filter)}
                >
                  <option value="all">All products</option>
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                  <option value="low">Low stock (≤ 10)</option>
                </select>
              </label>
            </div>
          </div>
          {statusMessage && (
            <div className="status-banner" role="status">
              <span>{statusMessage}</span>
              <button
                type="button"
                className="link"
                onClick={() => setStatusMessage('')}
              >
                Dismiss
              </button>
            </div>
          )}
          {actionError && (
            <div className="error action-error" role="alert">
              <span>{actionError}</span>
              <button
                type="button"
                className="link"
                onClick={() => setActionError('')}
              >
                Dismiss
              </button>
            </div>
          )}
          {error && (
            <div className="error" role="alert">
              {error}{' '}
              <button
                type="button"
                className="link"
                onClick={() => void refresh()}
              >
                Retry
              </button>
            </div>
          )}
          {loading ? (
            <div className="loading-products" role="status">
              <span>Loading products...</span>
              <div aria-hidden="true">
                {[0, 1, 2].map((row) => (
                  <div className="skeleton-row" key={row}>
                    <span />
                    <span />
                    <span />
                    <span />
                  </div>
                ))}
              </div>
            </div>
          ) : !error && visible.length === 0 ? (
            <div className="empty">
              <p>
                {products.length
                  ? 'No products match these filters. Try another search or filter.'
                  : 'No products yet. Add a product to start your inventory.'}
              </p>
              {products.length > 0 && (
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setSearch('')
                    setFilter('all')
                  }}
                >
                  Reset filters
                </button>
              )}
            </div>
          ) : (
            visible.length > 0 && (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>SKU / Name</th>
                      <th>Price</th>
                      <th>Stock</th>
                      <th>Status</th>
                      <th>Last movement</th>
                      <th>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((product) => (
                      <tr key={product.id}>
                        <td data-label="Product">
                          <strong>{product.sku}</strong>
                          <span className="product-name">{product.name}</span>
                        </td>
                        <td data-label="Price">{money(product.price)}</td>
                        <td data-label="Stock">
                          <strong>{product.stock}</strong>
                          {product.stock === 0 ? (
                            <span className="stock-out">Out of stock</span>
                          ) : (
                            product.stock <= 10 && (
                              <span className="low-label">Low</span>
                            )
                          )}
                        </td>
                        <td data-label="Status">
                          <span
                            className={
                              product.is_active ? 'status active' : 'status'
                            }
                          >
                            {product.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </td>
                        <td
                          data-label="Last movement"
                          title={
                            product.last_movement_at
                              ? dateTime(product.last_movement_at)
                              : undefined
                          }
                        >
                          {relativeTime(product.last_movement_at)}
                        </td>
                        <td data-label="Actions">
                          {confirmDeleteId === product.id ? (
                            <div className="row-actions">
                              <button
                                ref={cancelDeleteRef}
                                type="button"
                                className="secondary"
                                aria-label={`Cancel delete ${product.sku}`}
                                onClick={() => setConfirmDeleteId(null)}
                                disabled={deletingId === product.id}
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                className="danger"
                                aria-label={`Confirm delete ${product.sku}`}
                                onClick={() => void remove(product)}
                                disabled={deletingId === product.id}
                              >
                                {deletingId === product.id
                                  ? 'Deleting...'
                                  : 'Confirm delete'}
                              </button>
                            </div>
                          ) : (
                            <div className="row-actions">
                              <button
                                type="button"
                                className="link"
                                onClick={() =>
                                  openDialog({ kind: 'stock', product })
                                }
                              >
                                Adjust
                              </button>
                              <button
                                type="button"
                                className="link"
                                onClick={() =>
                                  openDialog({ kind: 'history', product })
                                }
                              >
                                History
                              </button>
                              <button
                                type="button"
                                className="link"
                                onClick={() =>
                                  openDialog({ kind: 'product', product })
                                }
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="link delete"
                                onClick={() => {
                                  setActionError('')
                                  setStatusMessage('')
                                  setConfirmDeleteId(product.id)
                                }}
                                disabled={deletingId !== null}
                              >
                                Delete
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          )}
        </section>
        <section className="lookup" aria-labelledby="lookup-title">
          <div>
            <h2 id="lookup-title">Find an order</h2>
            <p className="muted">
              Open an order by its number to review or cancel it.
            </p>
          </div>
          <form onSubmit={lookup} noValidate>
            <label>
              Order number
              <input
                type="number"
                min="1"
                step="1"
                inputMode="numeric"
                value={orderId}
                disabled={lookingUp}
                aria-invalid={lookupError ? true : undefined}
                aria-describedby={lookupError ? 'lookup-error' : undefined}
                onChange={(e) => {
                  setOrderId(e.target.value)
                  if (lookupError) setLookupError('')
                }}
              />
            </label>
            <button type="submit" disabled={lookingUp} className="secondary">
              {lookingUp ? 'Opening...' : 'Open order'}
            </button>
          </form>
          {lookupError && (
            <p id="lookup-error" className="field-error" role="alert">
              {lookupError}
            </p>
          )}
          {recentOrders.length > 0 && (
            <div className="recent-orders">
              <span className="muted">Recent orders</span>
              <div className="recent-order-list">
                {recentOrders.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="secondary recent-chip"
                    disabled={lookingUp}
                    onClick={() => void openOrderById(item.id)}
                  >
                    <span>#{item.id}</span>
                    <span>{item.customer}</span>
                    <span
                      className={
                        item.status === 'CREATED' ? 'status active' : 'status'
                      }
                    >
                      {item.status === 'CREATED' ? 'Created' : 'Cancelled'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </section>
      </main>
      {dialog && (
        <Modal
          title={
            dialog.kind === 'product'
              ? dialog.product
                ? 'Edit product'
                : 'Add product'
              : dialog.kind === 'stock'
                ? 'Adjust stock'
                : dialog.kind === 'history'
                  ? 'Stock history'
                  : dialog.kind === 'order'
                    ? 'Create order'
                    : `Order #${dialog.order.id}`
          }
          close={closeDialog}
          busy={busy}
        >
          {dialog.kind === 'product' ? (
            <ProductForm
              key={dialog.product?.id ?? 'new'}
              product={dialog.product}
              saved={refresh}
              close={closeDialog}
              completed={(notice?: string) => completeDialog(dialog, notice)}
              beginSave={beginSave}
              endSave={endSave}
            />
          ) : dialog.kind === 'stock' ? (
            <StockForm
              key={dialog.product.id}
              product={dialog.product}
              saved={refresh}
              close={closeDialog}
              completed={(notice?: string) => completeDialog(dialog, notice)}
              beginSave={beginSave}
              endSave={endSave}
            />
          ) : dialog.kind === 'history' ? (
            <History key={dialog.product.id} product={dialog.product} />
          ) : dialog.kind === 'order' ? (
            <OrderForm
              products={products}
              created={(order) =>
                showOrder(order, dialog, `Order #${order.id} created.`)
              }
              close={closeDialog}
              beginSave={beginSave}
              endSave={endSave}
            />
          ) : (
            <OrderDetail
              order={dialog.order}
              notice={orderNotice || undefined}
              close={closeDialog}
              updated={(order) =>
                showOrder(
                  order,
                  dialog,
                  order.status === 'CANCELLED'
                    ? `Order #${order.id} cancelled and stock restored.`
                    : undefined,
                )
              }
              beginSave={beginSave}
              endSave={endSave}
            />
          )}
        </Modal>
      )}
    </div>
  )
}
