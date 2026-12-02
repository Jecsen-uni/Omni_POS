import { CheckoutError, validateCart } from './checkout.js'
import { transaction } from './transaction.js'

export const uuidPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const uuid = new RegExp(`^${uuidPattern}$`, 'i')

export function checkoutAttempt(pool, account, operation, key, body, complete) {
  if (typeof key !== 'string' || !uuid.test(key)) {
    throw new CheckoutError(400, 'Send a UUID in the Idempotency-Key header.')
  }
  const cart = validateCart(body)
  return transaction(pool, async (db) => {
    const params = [account.id, operation, key, JSON.stringify(cart)]
    const added = await db.query(`
      INSERT INTO checkout_attempts (account_id, operation, request_key, cart)
      VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING
    `, params)
    if (!added.rowCount) {
      const { rows: [saved] } = await db.query(`
        SELECT cart = $4::jsonb AS matches, response FROM checkout_attempts
        WHERE account_id = $1 AND operation = $2 AND request_key = $3
      `, params)
      if (!saved.matches) throw new CheckoutError(409, 'This checkout key was already used for a different cart.')
      return saved.response
    }
    const response = await complete(db, cart)
    await db.query(`
      UPDATE checkout_attempts SET response = $4
      WHERE account_id = $1 AND operation = $2 AND request_key = $3
    `, [account.id, operation, key, JSON.stringify(response)])
    return response
  })
}
