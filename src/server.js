import { createServer } from 'node:http'
import pg from 'pg'
import { createHandler } from './http.js'

const port = Number(process.env.PORT ?? 3000)
const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 3000,
  statement_timeout: 5000
})
pool.on('error', (error) => console.error('Idle database connection failed', error.message))

const server = createServer(createHandler(pool))
server.listen(port, '0.0.0.0', () => console.log(`Omni POS listening on port ${port}`))

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => void pool.end()))
}
