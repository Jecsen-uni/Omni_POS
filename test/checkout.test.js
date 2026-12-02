import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import pg from 'pg'
import { validateCart } from '../src/checkout.js'
import { createHandler } from '../src/http.js'
import { migrate } from '../src/migrate.js'

test('cart validation rejects invalid quantities and duplicate IDs', () => {
  for (const items of [
    [],
    [{ productId: 1, quantity: 0 }],
    [{ productId: 1, quantity: 1.5 }],
    [{ productId: 1, quantity: 1 }, { productId: 1, quantity: 2 }]
  ]) {
    assert.throws(() => validateCart({ items }), { status: 400 })
  }
})

const connectionString = process.env.TEST_DATABASE_URL

test('checkout HTTP API against PostgreSQL', {
  skip: !connectionString && 'Set TEST_DATABASE_URL to run PostgreSQL integration tests.'
}, async (t) => {
  const schema = `omni_test_${randomUUID().replaceAll('-', '')}`
  const admin = new pg.Pool({ connectionString })
  t.after(() => admin.end())
  await admin.query(`CREATE SCHEMA ${schema}`)
  const pool = new pg.Pool({ connectionString, options: `-c search_path=${schema}` })
  const server = createServer(createHandler(pool))
  t.after(async () => {
    if (server.listening) {
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    }
    await pool.end()
    const cleanup = new pg.Client({ connectionString })
    await cleanup.connect()
    try {
      await cleanup.query(`DROP SCHEMA ${schema} CASCADE`)
    } finally {
      await cleanup.end()
    }
  })

  await migrate(pool, { seed: true })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const api = (path, method = 'GET', cookie, body, key = randomUUID()) => fetch(`${base}/api${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(key && method === 'POST' && ['/orders', '/sales'].includes(path) ? { 'Idempotency-Key': key } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  async function signIn(email, password = 'OmniDemo2026!') {
    const response = await api('/session', 'POST', null, { email, password })
    assert.equal(response.status, 200)
    assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/)
    return response.headers.get('set-cookie').split(';')[0]
  }
  const employee = await signIn('employee@omni.test')
  const placeSale = (items) => api('/sales', 'POST', employee, { items })
  const { rows: [coffee] } = await pool.query("SELECT * FROM products WHERE sku = 'DR-001'")
  const { rows: [muffin] } = await pool.query("SELECT * FROM products WHERE sku = 'FD-004'")

  await t.test('records a receipt and deducts stock at the database price', async () => {
    const response = await placeSale([{ productId: coffee.id, quantity: 2, unitPriceCents: 1 }])
    assert.equal(response.status, 201)
    const sale = await response.json()
    assert.equal(sale.totalCents, coffee.price_cents * 2)
    assert.equal(sale.items.length, 1)
    assert.equal(sale.items[0].quantity, 2)
    const lookup = await api(`/sales/${sale.id}`, 'GET', employee)
    assert.equal(lookup.status, 200)
    assert.deepEqual(await lookup.json(), sale)

    await migrate(pool, { seed: true })
    const { rows: [product] } = await pool.query('SELECT stock FROM products WHERE id = $1', [coffee.id])
    assert.equal(product.stock, coffee.stock - 2)
  })

  await t.test('rolls back the whole cart when a later product is unavailable', async () => {
    const response = await placeSale([
      { productId: coffee.id, quantity: 1 },
      { productId: muffin.id, quantity: 2 }
    ])
    assert.equal(response.status, 409)
    await response.json()
    const { rows: [product] } = await pool.query('SELECT stock FROM products WHERE id = $1', [coffee.id])
    const { rows: [sales] } = await pool.query('SELECT count(*)::int AS count FROM sales')
    const { rows: [lines] } = await pool.query('SELECT count(*)::int AS count FROM sale_items')
    assert.equal(product.stock, coffee.stock - 2)
    assert.equal(sales.count, 1)
    assert.equal(lines.count, 1)
  })

  await t.test('concurrent checkouts can sell the last unit only once', async () => {
    const items = [{ productId: muffin.id, quantity: 1 }]
    const responses = await Promise.all([placeSale(items), placeSale(items)])
    assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409])
    await Promise.all(responses.map((response) => response.json()))
    const { rows: [product] } = await pool.query('SELECT stock FROM products WHERE id = $1', [muffin.id])
    const { rows: [lines] } = await pool.query(
      'SELECT count(*)::int AS count FROM sale_items WHERE product_id = $1',
      [muffin.id]
    )
    assert.equal(product.stock, 0)
    assert.equal(lines.count, 1)
  })

  await t.test('role permissions, order billing, and owner reports share one workflow', async () => {
    assert.equal((await api('/products')).status, 401)
    const customer = await signIn('customer@omni.test')
    const owner = await signIn('owner@omni.test')
    const signup = await api('/register', 'POST', null, {
      email: 'second@example.test', displayName: 'Second Customer', password: 'TestPassword2026!', role: 'owner'
    })
    assert.equal(signup.status, 201)
    assert.equal((await signup.json()).role, 'customer')
    const second = signup.headers.get('set-cookie').split(';')[0]
    assert.equal((await api('/reports/sales', 'GET', customer)).status, 403)
    assert.equal((await api('/employees', 'GET', employee)).status, 403)
    assert.equal((await api('/sales', 'POST', customer, { items: [] })).status, 403)

    const orderResponse = await api('/orders', 'POST', customer, {
      items: [{ productId: coffee.id, quantity: 1, unitPriceCents: 1 }]
    })
    assert.equal(orderResponse.status, 201)
    const order = await orderResponse.json()
    assert.equal(order.status, 'pending')
    assert.equal(order.totalCents, coffee.price_cents)
    assert.deepEqual(await (await api('/orders', 'GET', second)).json(), { orders: [], nextCursor: null })
    assert.equal((await api(`/orders/${order.id}`, 'PATCH', customer, { action: 'accept' })).status, 403)
    assert.equal((await api(`/orders/${order.id}`, 'PATCH', employee, { action: 'bill' })).status, 409)
    const accepted = await api(`/orders/${order.id}`, 'PATCH', employee, { action: 'accept' })
    assert.equal((await accepted.json()).status, 'accepted')

    const repriced = await api(`/products/${coffee.id}`, 'PATCH', owner, { priceCents: 999, priceVersion: 1 })
    assert.equal(repriced.status, 200)
    const adjusted = await api(`/products/${coffee.id}`, 'PATCH', owner, { stockDelta: 1 })
    assert.equal(adjusted.status, 200)
    const inventory = await adjusted.json()
    assert.equal(inventory.stock, coffee.stock - 1)
    assert.equal(inventory.priceCents, 999)
    assert.equal((await api(`/products/${coffee.id}`, 'PATCH', owner, { priceCents: 450, priceVersion: 1 })).status, 409)
    const billed = await Promise.all(Array.from({ length: 2 }, () =>
      api(`/orders/${order.id}`, 'PATCH', employee, { action: 'bill' }).then((response) => response.json())
    ))
    assert.equal(billed[0].status, 'billed')
    assert.equal(billed[0].receiptId, billed[1].receiptId)
    const receiptPath = `/sales/${billed[0].receiptId}`
    assert.equal((await api(receiptPath, 'GET', second)).status, 404)
    assert.equal((await (await api(receiptPath, 'GET', customer)).json()).totalCents, coffee.price_cents)

    const report = await (await api('/reports/sales?days=7', 'GET', owner)).json()
    assert.equal(report.receipts, 3)
    assert.equal(report.grossCents, coffee.price_cents * 3 + muffin.price_cents)
    const { rows: [product] } = await pool.query('SELECT stock FROM products WHERE id = $1', [coffee.id])
    assert.equal(product.stock, coffee.stock - 2)
  })

  await t.test('concurrent retries reuse one receipt and one customer order', async () => {
    const customer = await signIn('customer@omni.test')
    const body = { items: [{ productId: coffee.id, quantity: 1 }] }
    for (const [path, cookie, table] of [['/sales', employee, 'sales'], ['/orders', customer, 'orders']]) {
      const key = randomUUID()
      const count = async () => (await pool.query(`SELECT count(*)::int AS count FROM ${table}`)).rows[0].count
      const before = await count()
      const responses = await Promise.all([api(path, 'POST', cookie, body, key), api(path, 'POST', cookie, body, key)])
      assert.deepEqual(responses.map(({ status }) => status), [201, 201])
      const [first, second] = await Promise.all(responses.map((response) => response.json()))
      assert.deepEqual(first, second)
      assert.equal(await count(), before + 1)
      const changed = { items: [{ productId: coffee.id, quantity: 2 }] }
      assert.equal((await api(path, 'POST', cookie, changed, key)).status, 409)
      assert.equal((await api(path, 'POST', cookie, body, null)).status, 400)
    }
  })

  await t.test('staff and customers can page through every filtered order', async () => {
    const customer = await signIn('customer@omni.test')
    const { id } = await (await api('/session', 'GET', customer)).json()
    await pool.query(`
      INSERT INTO orders (id, customer_id, items, total_cents)
      SELECT gen_random_uuid(), $1, '[]', 0 FROM generate_series(1, 105)
    `, [id])
    for (const cookie of [employee, customer]) {
      let next
      const ids = new Set()
      do {
        const params = new URLSearchParams({ status: 'open' })
        if (next) params.set('after', next)
        const response = await api(`/orders?${params}`, 'GET', cookie)
        assert.equal(response.status, 200)
        const page = await response.json()
        for (const order of page.orders) {
          assert.equal(order.status, 'pending')
          assert.ok(!ids.has(order.id))
          ids.add(order.id)
        }
        next = page.nextCursor
      } while (next)
      assert.equal(ids.size, 106)
    }
  })

  await t.test('owners can manage staff and store settings', async () => {
    const owner = await signIn('owner@omni.test')
    const customer = await signIn('customer@omni.test')
    const profile = await api('/profile', 'PATCH', customer, { displayName: 'Renamed Customer', role: 'owner' })
    assert.equal((await profile.json()).role, 'customer')
    assert.equal((await (await api('/session', 'GET', customer)).json()).displayName, 'Renamed Customer')
    assert.equal((await api('/store', 'PATCH', employee, { name: 'Unauthorized' })).status, 403)
    const settings = { name: 'Omni Café', receiptFooter: 'Come back soon.' }
    assert.equal((await api('/store', 'PATCH', owner, settings)).status, 200)
    assert.deepEqual(await (await api('/store', 'GET', customer)).json(), settings)

    const email = 'shift@example.test'
    const password = 'TestEmployee2026!'
    const added = await api('/employees', 'POST', owner, { displayName: 'Shift Employee', email, password })
    assert.equal(added.status, 201)
    const member = await added.json()
    const memberSession = await signIn(email, password)
    assert.equal((await api('/orders', 'GET', memberSession)).status, 200)
    assert.equal((await api(`/employees/${member.id}`, 'PATCH', owner, { active: false })).status, 200)
    assert.equal((await api('/orders', 'GET', memberSession)).status, 401)
    assert.equal((await api('/session', 'POST', null, { email, password })).status, 401)
    assert.equal((await api(`/employees/${member.id}`, 'PATCH', owner, { active: true })).status, 200)
    assert.equal((await api('/orders', 'GET', memberSession)).status, 401)
    assert.ok(await signIn(email, password))
    const otherSession = await signIn(email, password)
    const currentSession = await signIn(email, password)
    const newPassword = 'DifferentEmployee2026!'
    assert.equal((await api('/profile/password', 'PATCH', currentSession, { currentPassword: password, newPassword })).status, 200)
    assert.equal((await api('/session', 'GET', otherSession)).status, 401)
    assert.equal((await api('/session', 'GET', currentSession)).status, 200)
    assert.ok(await signIn(email, newPassword))
  })
})
