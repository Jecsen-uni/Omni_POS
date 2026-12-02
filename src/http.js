import { readFile } from 'node:fs/promises'
import { checkout, CheckoutError, getReceipt } from './checkout.js'
import { checkoutAttempt, uuidPattern } from './checkout-attempt.js'
import {
  changePassword, createAccount, currentAccount, listEmployees, sessionCookie, sessionToken,
  setEmployeeActive, signIn, signOut, updateProfile
} from './accounts.js'
import { listOrders, placeOrder, updateOrder } from './orders.js'
import { addProduct, getReport, getStore, listProducts, updateProduct, updateStore } from './store.js'

const staticFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']]
])
const resourcePath = new RegExp(`^/api/(sales|orders|employees)/(${uuidPattern})$`, 'i')
const productPath = /^\/api\/products\/(\d{1,10})$/
const staff = ['employee', 'owner']

function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

async function readJson(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new CheckoutError(415, 'Send the request as JSON.')
  }
  let bytes = 0
  const chunks = []
  const maxBytes = 16 * 1024
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes <= maxBytes) chunks.push(chunk)
  }
  if (bytes > maxBytes) throw new CheckoutError(413, 'The request is too large.')
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new CheckoutError(400, 'Send valid JSON.')
  }
}

function requireRole(account, ...roles) {
  if (!roles.includes(account.role)) throw new CheckoutError(403, 'Your account cannot perform this action.')
}

export function createHandler(pool) {
  const signInAttempts = new Map()
  let windowStarted = Date.now()
  return async (request, response) => {
    try {
      const { pathname, searchParams } = new URL(request.url, 'http://localhost')
      const method = request.method
      const route = `${method} ${pathname}`
      if (method === 'GET') {
        if (staticFiles.has(pathname)) {
          const [name, type] = staticFiles.get(pathname)
          const body = await readFile(new URL(`../public/${name}`, import.meta.url))
          response.writeHead(200, { 'Content-Type': type })
          response.end(body)
          return
        }
        if (pathname === '/health') {
          try {
            await pool.query('SELECT id FROM store_settings WHERE id = 1')
            return json(response, 200, { status: 'ready' })
          } catch (error) {
            console.error('Database readiness check failed', error.message)
            return json(response, 503, { status: 'unavailable' })
          }
        }
      }
      if (route === 'GET /api/demo') return json(response, 200, { enabled: process.env.DEMO_MODE === 'true' })
      const token = sessionToken(request)
      if (route === 'POST /api/session' || route === 'POST /api/register') {
        const now = Date.now()
        if (now - windowStarted > 60_000) {
          signInAttempts.clear()
          windowStarted = now
        }
        const address = request.socket.remoteAddress
        const attempts = signInAttempts.get(address) ?? 0
        if (attempts >= 20 || signInAttempts.size >= 2048) {
          throw new CheckoutError(429, 'Too many attempts. Try again in a minute.')
        }
        signInAttempts.set(address, attempts + 1)
        const body = await readJson(request)
        const registering = pathname === '/api/register'
        if (registering) await createAccount(pool, body, 'customer')
        const session = await signIn(pool, body)
        if (token) await signOut(pool, token)
        response.setHeader('Set-Cookie', sessionCookie(session.token))
        return json(response, registering ? 201 : 200, session.account)
      }
      if (route === 'DELETE /api/session') {
        await signOut(pool, token)
        response.setHeader('Set-Cookie', sessionCookie())
        return json(response, 200, { signedOut: true })
      }
      if (!pathname.startsWith('/api/')) return json(response, 404, { error: 'Page not found.' })
      const account = await currentAccount(pool, token)
      if (!account) throw new CheckoutError(401, 'Sign in to continue.')

      switch (route) {
        case 'GET /api/session':
          return json(response, 200, account)
        case 'PATCH /api/profile':
          return json(response, 200, await updateProfile(pool, account, await readJson(request)))
        case 'PATCH /api/profile/password':
          await changePassword(pool, account, token, await readJson(request))
          return json(response, 200, { updated: true })
        case 'GET /api/store':
          return json(response, 200, await getStore(pool))
        case 'PATCH /api/store':
          requireRole(account, 'owner')
          return json(response, 200, await updateStore(pool, await readJson(request)))
        case 'GET /api/products':
          return json(response, 200, await listProducts(pool))
        case 'POST /api/products':
          requireRole(account, 'owner')
          return json(response, 201, await addProduct(pool, await readJson(request)))
        case 'GET /api/orders':
          return json(response, 200, await listOrders(pool, account, searchParams))
        case 'POST /api/orders':
          requireRole(account, 'customer')
          return json(response, 201, await checkoutAttempt(
            pool, account, 'order', request.headers['idempotency-key'], await readJson(request),
            (db, cart) => placeOrder(db, account, cart)
          ))
        case 'POST /api/sales':
          requireRole(account, ...staff)
          return json(response, 201, await checkoutAttempt(
            pool, account, 'sale', request.headers['idempotency-key'], await readJson(request), checkout
          ))
        case 'GET /api/employees':
          requireRole(account, 'owner')
          return json(response, 200, await listEmployees(pool))
        case 'POST /api/employees':
          requireRole(account, 'owner')
          return json(response, 201, await createAccount(pool, await readJson(request), 'employee'))
        case 'GET /api/reports/sales':
          requireRole(account, 'owner')
          return json(response, 200, await getReport(pool, searchParams.get('days')))
      }
      const [, resource, id] = resourcePath.exec(pathname) ?? []
      if (method === 'GET' && resource === 'sales') {
        return json(response, 200, await getReceipt(pool, id, account.role === 'customer' ? account.id : null))
      }
      if (method === 'PATCH' && resource === 'orders') {
        requireRole(account, ...staff)
        return json(response, 200, await updateOrder(pool, id, account, (await readJson(request))?.action))
      }
      if (method === 'PATCH' && resource === 'employees') {
        requireRole(account, 'owner')
        return json(response, 200, await setEmployeeActive(pool, id, (await readJson(request))?.active))
      }
      const [, productId] = productPath.exec(pathname) ?? []
      if (method === 'PATCH' && productId) {
        requireRole(account, 'owner')
        if (Number(productId) > 2147483647) throw new CheckoutError(404, 'Product not found.')
        return json(response, 200, await updateProduct(pool, Number(productId), await readJson(request)))
      }
      return json(response, 404, { error: 'Page not found.' })
    } catch (error) {
      if (error instanceof CheckoutError) return json(response, error.status, { error: error.message })
      console.error(error)
      return json(response, 500, { error: 'The request could not be completed.' })
    }
  }
}
