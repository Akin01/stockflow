import type {
  ApiErrorBody,
  DailySales,
  Movement,
  Order,
  OrderInput,
  Product,
  ProductInput,
  ProductPage,
} from './types'

export class ApiError extends Error {
  constructor(
    public status: number,
    public detail: ApiErrorBody,
  ) {
    super(detail.message || 'The request could not be completed.')
    this.name = 'ApiError'
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: {
      ...(options?.body ? { 'Content-Type': 'application/json' } : {}),
      ...options?.headers,
    },
  })

  if (!response.ok) {
    let detail: ApiErrorBody = {
      code: 'REQUEST_FAILED',
      message: `Request failed (${response.status}).`,
    }

    try {
      const body: unknown = await response.json()
      if (body && typeof body === 'object' && 'error' in body) {
        const error = body.error
        if (
          error &&
          typeof error === 'object' &&
          'code' in error &&
          typeof error.code === 'string'
        ) {
          detail = {
            code: error.code,
            message:
              'message' in error && typeof error.message === 'string'
                ? error.message
                : `Request failed (${response.status}).`,
            sku:
              'sku' in error && typeof error.sku === 'string'
                ? error.sku
                : undefined,
            available:
              'available' in error && typeof error.available === 'number'
                ? error.available
                : undefined,
          }
        }
      }
    } catch {
      /* Keep the HTTP status when the response has no JSON body. */
    }

    throw new ApiError(response.status, detail)
  }

  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
})

export const api = {
  async allProducts(): Promise<Product[]> {
    const products: Product[] = []
    let page = 1

    while (true) {
      const result = await request<ProductPage>(
        `/products?page=${page}&limit=100`,
      )

      products.push(...(result.data || []))
      if (products.length >= result.total || result.data.length === 0)
        return products

      page++
    }
  },
  createProduct: (input: ProductInput) =>
    request<Product>('/products', json('POST', input)),
  updateProduct: (id: number, input: ProductInput) =>
    request<Product>(`/products/${id}`, json('PUT', input)),
  deleteProduct: (id: number) =>
    request<void>(`/products/${id}`, { method: 'DELETE' }),
  adjustStock: (
    id: number,
    input: { type: 'in' | 'out'; qty: number; note: string },
  ) => request<Product>(`/products/${id}/stock`, json('POST', input)),
  movements: (id: number) =>
    request<{ data: Movement[] }>(`/products/${id}/movements`),
  createOrder: (input: OrderInput, idempotencyKey: string) =>
    request<Order>('/orders', {
      ...json('POST', input),
      headers: { 'Idempotency-Key': idempotencyKey },
    }),
  dailySales: (date: string) =>
    request<DailySales>(
      `/reports/daily-sales?date=${encodeURIComponent(date)}`,
    ),
  order: (id: number) => request<Order>(`/orders/${id}`),
  cancelOrder: (id: number) =>
    request<Order>(`/orders/${id}/cancel`, { method: 'POST' }),
}
