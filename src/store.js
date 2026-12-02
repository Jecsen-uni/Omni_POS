import { requiredText } from './accounts.js'
import { CheckoutError } from './checkout.js'

const settingsFields = 'name, receipt_footer AS "receiptFooter"'
const productFields = 'id, sku, name, price_cents AS "priceCents", price_version AS "priceVersion", stock'
const maxInteger = 2147483647

function isAmount(value) {
  return Number.isInteger(value) && value >= 0 && value <= maxInteger
}

export async function getStore(db) {
  const { rows: [settings] } = await db.query(`SELECT ${settingsFields} FROM store_settings WHERE id = 1`)
  return settings
}

export async function updateStore(db, body) {
  const name = requiredText(body?.name, 'a store name', 80)
  const footer = typeof body?.receiptFooter === 'string' ? body.receiptFooter.trim() : ''
  if (footer.length > 240) throw new CheckoutError(400, 'Use up to 240 characters for the receipt footer.')
  const { rows: [settings] } = await db.query(`
    UPDATE store_settings SET name = $1, receipt_footer = $2 WHERE id = 1 RETURNING ${settingsFields}
  `, [name, footer])
  return settings
}

export async function listProducts(db) {
  const { rows } = await db.query(`SELECT ${productFields} FROM products ORDER BY sku`)
  return rows
}

export async function updateProduct(db, id, body) {
  const { priceCents, priceVersion, stockDelta } = body ?? {}
  if (priceCents !== undefined) {
    if (stockDelta !== undefined || !isAmount(priceCents) || !isAmount(priceVersion) || priceVersion < 1) {
      throw new CheckoutError(400, 'Send a valid price and its current version separately from stock adjustments.')
    }
    const { rows: [product] } = await db.query(`
      UPDATE products SET price_cents = $2, price_version = price_version + 1
      WHERE id = $1 AND price_version = $3 RETURNING ${productFields}
    `, [id, priceCents, priceVersion])
    if (!product) throw new CheckoutError(409, 'The price has changed. Refresh inventory before editing it again.')
    return product
  }
  if (!Number.isInteger(stockDelta) || !stockDelta || Math.abs(stockDelta) > maxInteger) {
    throw new CheckoutError(400, 'Enter a nonzero whole-number stock adjustment.')
  }
  const { rows: [product] } = await db.query(`
    UPDATE products SET stock = stock::bigint + $2
    WHERE id = $1 AND stock::bigint + $2 BETWEEN 0 AND 2147483647
    RETURNING ${productFields}
  `, [id, stockDelta])
  if (!product) throw new CheckoutError(409, 'The product is missing or the adjustment would put stock out of range.')
  return product
}

export async function addProduct(db, body) {
  const name = requiredText(body?.name, 'a product name', 80)
  const sku = requiredText(body?.sku, 'an SKU', 32).toUpperCase()
  if (!isAmount(body?.priceCents) || !isAmount(body?.stock)) {
    throw new CheckoutError(400, 'Enter a valid price in cents and initial stock.')
  }
  const { rows: [product] } = await db.query(`
    INSERT INTO products (sku, name, price_cents, stock) VALUES ($1, $2, $3, $4)
    ON CONFLICT (sku) DO NOTHING RETURNING ${productFields}
  `, [sku, name, body.priceCents, body.stock])
  if (!product) throw new CheckoutError(409, 'A product already uses that SKU.')
  return product
}

export async function getReport(db, period) {
  const days = Number(period ?? 30)
  if (![7, 30, 90].includes(days)) throw new CheckoutError(400, 'Choose a period of 7, 30, or 90 days.')
  const { rows } = await db.query(`
    SELECT ((created_at AT TIME ZONE 'UTC')::date)::text AS day,
      count(*)::int AS receipts,
      sum(total_cents)::text AS "grossCents"
    FROM sales
    WHERE created_at >= date_trunc('day', now(), 'UTC') - (($1::int - 1) * interval '24 hours')
    GROUP BY 1 ORDER BY 1 DESC
  `, [days])
  const daily = rows.map((row) => ({ ...row, grossCents: Number(row.grossCents) }))
  const receipts = daily.reduce((total, row) => total + row.receipts, 0)
  const grossCents = daily.reduce((total, row) => total + row.grossCents, 0)
  return { days, receipts, grossCents, averageCents: receipts ? Math.round(grossCents / receipts) : 0, daily }
}
