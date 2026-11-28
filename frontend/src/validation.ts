import { z } from 'zod'

const duplicateSku = Symbol('duplicateSku')
const MAX_INT32 = 2_147_483_647

export const productSchema = z.object({
  sku: z
    .string()
    .refine((value) => value.trim().length > 0, 'SKU is required.'),
  name: z
    .string()
    .refine((value) => value.trim().length > 0, 'Name is required.'),
  price: z
    .int('Price must be a non-negative whole number.')
    .nonnegative('Price must be a non-negative whole number.')
    .max(MAX_INT32, 'Price must be 2,147,483,647 or less.'),
  is_active: z.boolean(),
})

export const stockSchema = z.object({
  type: z.enum(['in', 'out']),
  qty: z
    .int('Quantity must be a positive whole number.')
    .positive('Quantity must be a positive whole number.')
    .max(MAX_INT32, 'Quantity must be 2,147,483,647 or less.'),
  note: z.string(),
})

export const orderLookupSchema = z
  .int('Enter a valid order number.')
  .positive('Enter a valid order number.')

export const orderSchema = z.object({
  customer: z
    .string()
    .refine((value) => value.trim().length > 0, 'Customer is required.'),
  items: z.preprocess(
    (value) => {
      if (!Array.isArray(value)) return value
      const skus = new Set<string>()

      return value.map((item: unknown) => {
        if (
          !item ||
          typeof item !== 'object' ||
          !('sku' in item) ||
          typeof item.sku !== 'string'
        )
          return item

        const sku = item.sku.trim()
        const repeated = sku !== '' && skus.has(sku)
        skus.add(sku)
        return repeated ? { ...item, [duplicateSku]: sku } : item
      })
    },
    z
      .array(
        z.intersection(
          z.object({
            sku: z
              .string()
              .refine(
                (value) => value.trim().length > 0,
                'Choose a SKU for each item.',
              ),
            qty: z
              .int('Each quantity must be a positive whole number.')
              .positive('Each quantity must be a positive whole number.')
              .max(MAX_INT32, 'Each quantity must be 2,147,483,647 or less.'),
          }),
          z
            .unknown()
            .superRefine((item, ctx) => {
              if (item && typeof item === 'object' && duplicateSku in item)
                ctx.addIssue({
                  code: 'custom',
                  path: ['sku'],
                  message: `SKU ${item[duplicateSku]} is repeated.`,
                })
            })
            .transform(() => ({})),
        ),
      )
      .min(1, 'Add at least one item.'),
  ),
})

export const money = (amount: number | bigint | string): string =>
  `Rp ${new Intl.NumberFormat('id-ID').format(typeof amount === 'string' ? BigInt(amount) : amount)}`

export function relativeTime(value: string | null): string {
  if (!value) return 'No movements'

  const seconds = Math.max(
    0,
    Math.floor((Date.now() - new Date(value).getTime()) / 1000),
  )

  if (!Number.isFinite(seconds)) return 'Unknown date'
  if (seconds < 60) return 'Just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}
