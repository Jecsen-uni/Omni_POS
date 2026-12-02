import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import pg from 'pg'
import { seedAccounts } from './accounts.js'
import { transaction } from './transaction.js'

export async function migrate(pool, { seed = false } = {}) {
  await transaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(716120047)')
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version integer PRIMARY KEY
      )
    `)
    for (const [version, file] of [
      [1, '001-initial.sql'], [2, '002-workspaces.sql'], [3, '003-reliable-checkout.sql']
    ]) {
      const applied = await client.query('SELECT 1 FROM schema_migrations WHERE version = $1', [version])
      if (!applied.rowCount) {
        await client.query(await readFile(new URL(`../sql/${file}`, import.meta.url), 'utf8'))
        await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [version])
      }
    }
    if (seed) {
      await client.query(await readFile(new URL('../sql/seed.sql', import.meta.url), 'utf8'))
      await seedAccounts(client)
    }
  })
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL })
  try {
    await migrate(pool, { seed: process.argv.includes('--seed') })
    console.log('Database is ready.')
  } finally {
    await pool.end()
  }
}
