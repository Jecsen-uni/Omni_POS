import { randomUUID } from 'node:crypto'

export class CheckoutError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export function validateCart(body) {
  const items = body?.items
  if (!Array.isArray(items) || items.length < 1 || items.length > 50) {
    throw new CheckoutError(400, 'Add 1 to 50 different products to the cart.')
  }

  const productIds = new Set()
  const cart = items.map((item) => {
    const { productId, quantity } = item ?? {}
    if (!Number.isInteger(productId) || productId < 1 || productId > 2147483647 ||
        !Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
      throw new CheckoutError(400, 'Each item needs a valid product ID and a quantity from 1 to 999.')
    }
    if (productIds.has(productId)) {
      throw new CheckoutError(400, 'Each product can appear only once in the cart.')
    }
    productIds.add(productId)
    return { productId, quantity }
  })

  // Acquire product row locks in a consistent order across checkouts.
  return cart.sort((first, second) => first.productId - second.productId)
}

export async function deductStock(db, productId, quantity) {
  const { rows: [product] } = await db.query(`
    UPDATE products
    SET stock = stock - $2
    WHERE id = $1 AND stock >= $2
    RETURNING name, price_cents AS "unitPriceCents"
  `, [productId, quantity])
  if (!product) throw new CheckoutError(409, `Product #${productId} is unavailable in that quantity.`)
  return product
}

export function cartTotal(items) {
  return items.reduce((total, { unitPriceCents, quantity }) => total + unitPriceCents * quantity, 0)
}

export async function recordSale(db, items) {
  const id = randomUUID()
  const totalCents = cartTotal(items)
  const { rows: [sale] } = await db.query(`
    INSERT INTO sales (id, total_cents)
    VALUES ($1, $2)
    RETURNING created_at AS "createdAt"
  `, [id, totalCents])
  for (const item of items) {
    await db.query(`
      INSERT INTO sale_items (sale_id, product_id, product_name, unit_price_cents, quantity)
      VALUES ($1, $2, $3, $4, $5)
    `, [id, item.productId, item.name, item.unitPriceCents, item.quantity])
  }
  return { id, createdAt: sale.createdAt, totalCents, items }
}

export async function checkout(db, cart) {
  const items = []
  for (const { productId, quantity } of cart) {
    const product = await deductStock(db, productId, quantity)
    items.push({ productId, quantity, ...product })
  }
  return recordSale(db, items)
}

export async function getReceipt(pool, id, customerId = null) {
  const { rows: [sale] } = await pool.query(`
    SELECT sales.id, sales.created_at AS "createdAt", sales.total_cents AS "totalCents",
      json_agg(json_build_object(
        'productId', sale_items.product_id,
        'name', sale_items.product_name,
        'unitPriceCents', sale_items.unit_price_cents,
        'quantity', sale_items.quantity
      ) ORDER BY sale_items.product_id) AS items
    FROM sales
    JOIN sale_items ON sales.id = sale_items.sale_id
    WHERE sales.id = $1
      AND ($2::uuid IS NULL OR EXISTS (
        SELECT 1 FROM orders WHERE receipt_id = sales.id AND customer_id = $2
      ))
    GROUP BY sales.id
  `, [id, customerId])

  if (!sale) throw new CheckoutError(404, 'Receipt not found.')
  return { ...sale, totalCents: Number(sale.totalCents) }
}
