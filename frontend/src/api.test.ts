import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from './api'
import type { Product } from './types'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function makeProduct(id: number): Product {
  return {
    id,
    sku: `SKU-${id}`,
    name: `Product ${id}`,
    price: 1000 * id,
    stock: 10,
    is_active: true,
    created_at: '2026-01-01T00:00:00Z',
    last_movement_at: null,
  }
}

describe('api', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('parses 409 INSUFFICIENT_STOCK including available=0', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'INSUFFICIENT_STOCK',
            message: 'Insufficient stock',
            sku: 'SKU-A',
            available: 0,
          },
        },
        409,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      api.createOrder(
        { customer: 'Ada', items: [{ sku: 'SKU-A', qty: 2 }] },
        'key-1',
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(ApiError)
      const apiError = error as ApiError
      expect(apiError.status).toBe(409)
      expect(apiError.message).toBe('Insufficient stock')
      expect(apiError.detail).toEqual({
        code: 'INSUFFICIENT_STOCK',
        message: 'Insufficient stock',
        sku: 'SKU-A',
        available: 0,
      })
      return true
    })
  })

  it('parses 409 PRODUCT_HAS_HISTORY error envelope', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          error: {
            code: 'PRODUCT_HAS_HISTORY',
            message: 'Product has history and cannot be deleted',
          },
        },
        409,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    await expect(api.deleteProduct(7)).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(ApiError)
      const apiError = error as ApiError
      expect(apiError.status).toBe(409)
      expect(apiError.detail).toEqual({
        code: 'PRODUCT_HAS_HISTORY',
        message: 'Product has history and cannot be deleted',
        sku: undefined,
        available: undefined,
      })
      return true
    })
  })

  it('parses 400 error details and falls back cleanly for incomplete or non-JSON bodies', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'VALIDATION_ERROR',
              message: 'Price must be non-negative',
            },
          },
          400,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            error: {
              code: 'VALIDATION_ERROR',
            },
          },
          400,
        ),
      )
      .mockResolvedValueOnce(new Response('Bad Request', { status: 400 }))

    vi.stubGlobal('fetch', fetchMock)

    await expect(
      api.createProduct({ sku: 'A', name: 'Item', price: -1, is_active: true }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Price must be non-negative',
      detail: {
        code: 'VALIDATION_ERROR',
        message: 'Price must be non-negative',
      },
    })

    await expect(
      api.createProduct({ sku: 'A', name: 'Item', price: -1, is_active: true }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Request failed (400).',
      detail: {
        code: 'VALIDATION_ERROR',
        message: 'Request failed (400).',
      },
    })

    await expect(
      api.createProduct({ sku: 'A', name: 'Item', price: -1, is_active: true }),
    ).rejects.toMatchObject({
      status: 400,
      message: 'Request failed (400).',
      detail: {
        code: 'REQUEST_FAILED',
        message: 'Request failed (400).',
      },
    })
  })

  it('handles 204 No Content without parsing a JSON body', async () => {
    const jsonSpy = vi.fn()
    const response = {
      ok: true,
      status: 204,
      json: jsonSpy,
    } as unknown as Response

    const fetchMock = vi.fn().mockResolvedValue(response)
    vi.stubGlobal('fetch', fetchMock)

    const result = await api.deleteProduct(42)

    expect(result).toBeUndefined()
    expect(jsonSpy).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledWith('/api/products/42', {
      method: 'DELETE',
      headers: {},
    })
  })

  it('paginates through all pages in allProducts()', async () => {
    const page1 = [makeProduct(1), makeProduct(2)]
    const page2 = [makeProduct(3)]

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ data: page1, page: 1, limit: 100, total: 3 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ data: page2, page: 2, limit: 100, total: 3 }),
      )

    vi.stubGlobal('fetch', fetchMock)

    const products = await api.allProducts()

    expect(products).toEqual([...page1, ...page2])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/products?page=1&limit=100',
      { headers: {} },
    )
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/products?page=2&limit=100',
      { headers: {} },
    )
  })

  it('stops allProducts() pagination when an empty page is returned', async () => {
    const page1 = [makeProduct(1)]

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ data: page1, page: 1, limit: 100, total: 5 }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ data: [], page: 2, limit: 100, total: 5 }),
      )

    vi.stubGlobal('fetch', fetchMock)

    const products = await api.allProducts()

    expect(products).toEqual(page1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('sends Idempotency-Key on createOrder and encodes date on dailySales', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          id: 1,
          customer: 'Ada',
          status: 'CREATED',
          total: '1000',
          created_at: '2026-01-01T00:00:00Z',
          cancelled_at: null,
          items: [],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({ date: '2026-01-01', order_count: 1, total: '1000' }),
      )

    vi.stubGlobal('fetch', fetchMock)

    await api.createOrder(
      { customer: 'Ada', items: [{ sku: 'A', qty: 1 }] },
      'idem-123',
    )
    await api.dailySales('2026-01-01')

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/api/orders', {
      method: 'POST',
      body: JSON.stringify({ customer: 'Ada', items: [{ sku: 'A', qty: 1 }] }),
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': 'idem-123',
      },
    })
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/reports/daily-sales?date=2026-01-01',
      {
        headers: {},
      },
    )
  })
})
