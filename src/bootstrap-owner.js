import pg from 'pg'
import { createAccount } from './accounts.js'
import { transaction } from './transaction.js'

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
try {
  await transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(716120047)')
    const existing = await db.query("SELECT 1 FROM accounts WHERE role = 'owner'")
    if (existing.rowCount) throw new Error('An owner account already exists.')
    const owner = await createAccount(db, {
      email: process.env.OWNER_EMAIL,
      displayName: process.env.OWNER_NAME,
      password: process.env.OWNER_PASSWORD
    }, 'owner')
    console.log(`Owner account created for ${owner.email}.`)
  })
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  await pool.end()
}
