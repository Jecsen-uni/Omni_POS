import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { CheckoutError } from './checkout.js'
import { transaction } from './transaction.js'

const deriveKey = promisify(scrypt)
const sessionSeconds = 8 * 60 * 60
const accountFields = 'id, email, display_name AS "displayName", role, active'
const demoAccounts = [
  ['customer@omni.test', 'Demo Customer', 'customer'],
  ['employee@omni.test', 'Demo Employee', 'employee'],
  ['owner@omni.test', 'Demo Owner', 'owner']
]
const demoPassword = 'OmniDemo2026!'

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex')
  const key = await deriveKey(password, salt, 64)
  return `${salt}:${key.toString('hex')}`
}

async function matchesPassword(password, hash) {
  const [salt, key] = (hash ?? `${'0'.repeat(32)}:${'0'.repeat(128)}`).split(':')
  return timingSafeEqual(await deriveKey(password, salt, 64), Buffer.from(key, 'hex')) && Boolean(hash)
}

function emailAddress(email) {
  const normalized = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (normalized.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(normalized)) {
    throw new CheckoutError(400, 'Enter a valid email address.')
  }
  return normalized
}

export function requiredText(value, label, limit) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (!text || text.length > limit) {
    throw new CheckoutError(400, `Enter ${label} of 1 to ${limit} characters.`)
  }
  return text
}

function newPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128) {
    throw new CheckoutError(400, 'Use a password of 12 to 128 characters.')
  }
  return password
}

export async function createAccount(db, body, role) {
  const email = emailAddress(body?.email)
  const name = requiredText(body?.displayName, 'a display name', 80)
  const hash = await hashPassword(newPassword(body?.password))
  const { rows: [account] } = await db.query(`
    INSERT INTO accounts (id, email, display_name, password_hash, role)
    VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING
    RETURNING ${accountFields}
  `, [randomUUID(), email, name, hash, role])
  if (!account) throw new CheckoutError(409, 'An account already uses that email.')
  return account
}

export async function seedAccounts(db) {
  for (const [email, displayName, role] of demoAccounts) {
    const { rowCount } = await db.query('SELECT 1 FROM accounts WHERE email = $1', [email])
    if (!rowCount) await createAccount(db, { email, displayName, password: demoPassword }, role)
  }
}

function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex')
}

export function sessionToken(request) {
  return /(?:^|;\s*)omni_session=([a-f0-9]{64})(?:;|$)/.exec(request.headers.cookie ?? '')?.[1]
}

export function sessionCookie(token = '') {
  const secure = process.env.COOKIE_SECURE === 'true' ? '; Secure' : ''
  return `omni_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${token ? sessionSeconds : 0}${secure}`
}

export async function signIn(db, body) {
  const email = emailAddress(body?.email)
  const password = body?.password
  if (typeof password !== 'string' || password.length > 128) {
    throw new CheckoutError(401, 'Invalid email or password.')
  }
  const { rows: [account] } = await db.query(`
    SELECT ${accountFields}, password_hash FROM accounts WHERE email = $1
  `, [email])
  if (!await matchesPassword(password, account?.password_hash) || !account?.active) {
    throw new CheckoutError(401, 'Invalid email or password.')
  }

  const { password_hash: passwordHash, ...profile } = account
  const token = randomBytes(32).toString('hex')
  await db.query('DELETE FROM sessions WHERE expires_at <= now()')
  const result = await db.query(`
    INSERT INTO sessions (token_hash, account_id, expires_at)
    SELECT $1, id, now() + $2 * interval '1 second'
    FROM accounts WHERE id = $3 AND password_hash = $4 AND active
    FOR UPDATE
  `, [tokenHash(token), sessionSeconds, profile.id, passwordHash])
  if (!result.rowCount) throw new CheckoutError(401, 'Invalid email or password.')
  return { account: profile, token }
}

export async function currentAccount(db, token) {
  if (!token) return null
  const { rows: [account] } = await db.query(`
    SELECT ${accountFields} FROM accounts
    JOIN sessions ON sessions.account_id = accounts.id
    WHERE sessions.token_hash = $1 AND sessions.expires_at > now() AND accounts.active
  `, [tokenHash(token)])
  return account
}

export async function signOut(db, token) {
  if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)])
}

export async function updateProfile(db, account, body) {
  const name = requiredText(body?.displayName, 'a display name', 80)
  const { rows: [profile] } = await db.query(`
    UPDATE accounts SET display_name = $2 WHERE id = $1 RETURNING ${accountFields}
  `, [account.id, name])
  return profile
}

export async function changePassword(pool, account, token, body) {
  const password = newPassword(body?.newPassword)
  const current = body?.currentPassword
  const { rows: [credentials] } = await pool.query('SELECT password_hash FROM accounts WHERE id = $1', [account.id])
  if (typeof current !== 'string' || current.length > 128 ||
      !await matchesPassword(current, credentials?.password_hash)) {
    throw new CheckoutError(400, 'The current password is incorrect.')
  }
  const hash = await hashPassword(password)
  await transaction(pool, async (db) => {
    const updated = await db.query(`
      UPDATE accounts SET password_hash = $2 WHERE id = $1 AND password_hash = $3 AND active
    `, [account.id, hash, credentials.password_hash])
    if (!updated.rowCount) throw new CheckoutError(409, 'Account credentials changed. Sign in and try again.')
    await db.query('DELETE FROM sessions WHERE account_id = $1 AND token_hash <> $2', [account.id, tokenHash(token)])
  })
}

export async function listEmployees(db) {
  const { rows } = await db.query(`SELECT ${accountFields} FROM accounts WHERE role = 'employee' ORDER BY email`)
  return rows
}

export async function setEmployeeActive(pool, id, active) {
  if (typeof active !== 'boolean') throw new CheckoutError(400, 'Choose an active or inactive status.')
  return transaction(pool, async (db) => {
    const { rows: [employee] } = await db.query(`
      UPDATE accounts SET active = $2 WHERE id = $1 AND role = 'employee' RETURNING ${accountFields}
    `, [id, active])
    if (!employee) throw new CheckoutError(404, 'Employee not found.')
    if (!active) await db.query('DELETE FROM sessions WHERE account_id = $1', [id])
    return employee
  })
}
