import { randomUUID } from 'node:crypto'
import { cartTotal, CheckoutError, deductStock, recordSale } from './checkout.js'
import { uuidPattern } from './checkout-attempt.js'
import { transaction } from './transaction.js'

const fields = `
  orders.id, orders.status, orders.items, orders.total_cents AS "totalCents",
  orders.receipt_id AS "receiptId", orders.created_at AS "createdAt", orders.updated_at AS "updatedAt"
`

function serialize(order) {
  return { ...order, totalCents: Number(order.totalCents) }
}

export async function placeOrder(db, account, cart) {
  const { rows } = await db.query(`
    SELECT id, name, stock, price_cents AS "unitPriceCents"
    FROM products WHERE id = ANY($1::integer[])
  `, [cart.map(({ productId }) => productId)])
  const products = new Map(rows.map((product) => [product.id, product]))
  const items = cart.map(({ productId, quantity }) => {
    const product = products.get(productId)
    if (!product || product.stock < quantity) {
      throw new CheckoutError(409, `Product #${productId} is unavailable in that quantity.`)
    }
    return { productId, quantity, name: product.name, unitPriceCents: product.unitPriceCents }
  })
  const { rows: [order] } = await db.query(`
    INSERT INTO orders (id, customer_id, items, total_cents)
    VALUES ($1, $2, $3, $4) RETURNING ${fields}
  `, [randomUUID(), account.id, JSON.stringify(items), cartTotal(items)])
  return serialize(order)
}

const statuses = {
  all: null, open: ['pending', 'accepted'], pending: ['pending'], accepted: ['accepted'],
  billed: ['billed'], cancelled: ['cancelled']
}
const cursorPattern = new RegExp(`^${uuidPattern}$`, 'i')
const pageSize = 25

export async function listOrders(db, account, filters) {
  const customerId = account.role === 'customer' ? account.id : null
  const status = filters.get('status') ?? 'all'
  const cursor = filters.get('after')
  if (!Object.hasOwn(statuses, status) || (cursor !== null && !cursorPattern.test(cursor))) {
    throw new CheckoutError(400, 'Invalid order filter or page cursor.')
  }
  const { rows } = await db.query(`
    SELECT ${fields}, accounts.display_name AS "customerName"
    FROM orders JOIN accounts ON accounts.id = orders.customer_id
    WHERE ($1::uuid IS NULL OR orders.customer_id = $1)
      AND ($2::text[] IS NULL OR orders.status = ANY($2))
      AND ($3::uuid IS NULL OR (orders.created_at, orders.id) < (
        SELECT created_at, id FROM orders WHERE id = $3 AND ($1::uuid IS NULL OR customer_id = $1)
      ))
    ORDER BY orders.created_at DESC, orders.id DESC
    LIMIT $4
  `, [customerId, statuses[status], cursor, pageSize + 1])
  const orders = rows.slice(0, pageSize).map(serialize)
  return { orders, nextCursor: rows.length > pageSize ? orders.at(-1).id : null }
}

export async function updateOrder(pool, id, account, action) {
  if (!['accept', 'cancel', 'bill'].includes(action)) throw new CheckoutError(400, 'Choose a valid order action.')
  return transaction(pool, async (db) => {
    const { rows: [order] } = await db.query(`SELECT ${fields} FROM orders WHERE id = $1 FOR UPDATE`, [id])
    if (!order) throw new CheckoutError(404, 'Order not found.')
    if (action === 'bill' && order.status === 'billed') return serialize(order)

    const allowedFrom = { accept: ['pending'], cancel: ['pending', 'accepted'], bill: ['accepted'] }
    if (!allowedFrom[action].includes(order.status)) {
      throw new CheckoutError(409, `This order is already ${order.status}.`)
    }

    let receiptId = null
    if (action === 'bill') {
      for (const { productId, quantity } of order.items) await deductStock(db, productId, quantity)
      receiptId = (await recordSale(db, order.items)).id
    }
    const status = { accept: 'accepted', bill: 'billed', cancel: 'cancelled' }[action]
    const { rows: [updated] } = await db.query(`
      UPDATE orders SET status = $2, receipt_id = $3, handled_by = $4, updated_at = now()
      WHERE id = $1 RETURNING ${fields}
    `, [id, status, receiptId, account.id])
    return serialize(updated)
  })
}
