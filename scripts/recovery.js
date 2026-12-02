import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const source = 'omni'
const postgres = ['--username=omni']
const psql = ['psql', ...postgres, '--no-psqlrc', '--quiet', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1']

function startDb(args, stdio) {
  const child = spawn('docker', ['compose', 'exec', '-T', 'db', ...args], { cwd: root, stdio })
  const completed = once(child, 'close').then(([code, signal]) => {
    if (code !== 0) throw new Error(`${args[0]} failed (${signal ?? `exit ${code}`}).`)
  })
  return { child, completed }
}

async function runDb(args, { input, output } = {}) {
  const { child, completed } = startDb(args, [input ? 'pipe' : 'ignore', output ? 'pipe' : 'inherit', 'inherit'])
  const pending = [completed]
  if (input) pending.push(pipeline(input, child.stdin))
  if (output) pending.push(pipeline(child.stdout, output))
  const results = await Promise.allSettled(pending)
  const failure = results.find(({ status }) => status === 'rejected')
  if (failure) throw failure.reason
}

async function fingerprint(database, version, snapshot) {
  const hash = createHash('sha256')
  const output = new Writable({
    write(chunk, _encoding, done) {
      hash.update(chunk)
      done()
    }
  })
  const transaction = snapshot
    ? `BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET TRANSACTION SNAPSHOT '${snapshot}';`
    : ''
  const workspaceRows = version >= 2 ? `
        UNION ALL
        SELECT 'accounts', to_jsonb(account)::text FROM public.accounts AS account
        UNION ALL
        SELECT 'orders', to_jsonb(placed_order)::text FROM public.orders AS placed_order
        UNION ALL
        SELECT 'store_settings', to_jsonb(settings)::text FROM public.store_settings AS settings
  ` : ''
  const attemptRows = version >= 3 ? `
        UNION ALL
        SELECT 'checkout_attempts', to_jsonb(attempt)::text FROM public.checkout_attempts AS attempt
  ` : ''
  await runDb([...psql, '--dbname', database, '--command', `
    ${transaction}
    SET TIME ZONE 'UTC';
    COPY (
      SELECT relation, record FROM (
        SELECT 'products' AS relation, to_jsonb(product)::text AS record FROM public.products AS product
        UNION ALL
        SELECT 'sales', to_jsonb(sale)::text FROM public.sales AS sale
        UNION ALL
        SELECT 'sale_items', to_jsonb(item)::text FROM public.sale_items AS item
        ${workspaceRows}
        ${attemptRows}
      ) AS rows
      ORDER BY relation COLLATE "C", record COLLATE "C"
    ) TO STDOUT;
  `], { output })
  return hash.digest('hex')
}

async function backup() {
  const version = 3
  const backups = join(root, 'backups')
  await mkdir(backups, { recursive: true })
  const directory = await mkdtemp(join(backups, 'omni-'))
  const { child, completed } = startDb([...psql, '--dbname', source], ['pipe', 'pipe', 'inherit'])
  const lines = createInterface({ input: child.stdout })
  let dataSha256
  // Keep the exporting transaction open until both readers finish.
  child.stdin.on('error', () => child.kill())
  try {
    const snapshotLine = once(lines, 'line')
    child.stdin.write('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSELECT pg_export_snapshot();\n')
    const [snapshot] = await Promise.race([snapshotLine, completed.then(() => [])])
    if (!/^[\da-f]+-[\da-f]+-\d+$/i.test(snapshot ?? '')) {
      throw new Error('PostgreSQL did not return a valid snapshot ID.')
    }
    dataSha256 = await fingerprint(source, version, snapshot)
    await runDb([
      'pg_dump', ...postgres, '--dbname', source, '--format=custom', '--schema=public',
      '--no-owner', '--no-privileges', '--exclude-table-data=public.sessions', '--snapshot', snapshot
    ], { output: createWriteStream(join(directory, 'omni.dump'), { flags: 'wx' }) })
  } finally {
    child.stdin.end('ROLLBACK;\n')
    lines.close()
    await completed
  }
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({ version, dataSha256 }, null, 2) + '\n', { flag: 'wx' })
  console.log(`Backup written to ${directory}`)
  return directory
}

async function verify(directory) {
  const manifest = JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8'))
  if (![1, 2, 3].includes(manifest?.version) || !/^[a-f0-9]{64}$/.test(manifest.dataSha256)) {
    throw new Error('Unsupported or invalid backup manifest.')
  }
  const target = `omni_restore_${randomUUID().replaceAll('-', '')}`
  const started = performance.now()
  await runDb(['createdb', ...postgres, '--template=template0', target])
  try {
    // A schema-filtered dump includes CREATE SCHEMA public.
    await runDb([...psql, '--dbname', target, '--command', 'DROP SCHEMA public;'])
    await runDb([
      'pg_restore', ...postgres, '--dbname', target, '--single-transaction', '--exit-on-error',
      '--no-owner', '--no-privileges'
    ], { input: createReadStream(join(directory, 'omni.dump')) })
    if (await fingerprint(target, manifest.version) !== manifest.dataSha256) {
      throw new Error('Restored data differs from the backup manifest.')
    }
    await runDb([...psql, '--dbname', target, '--command', `
      SELECT json_build_object(
        'products', (SELECT count(*) FROM public.products),
        'receipts', (SELECT count(*) FROM public.sales),
        'receiptLines', (SELECT count(*) FROM public.sale_items)
      );
    `])
    console.log(`Restore and data verification passed in ${((performance.now() - started) / 1000).toFixed(2)} s.`)
  } finally {
    await runDb(['dropdb', ...postgres, target])
  }
}

try {
  const [command, directory, extra] = process.argv.slice(2)
  if (command === 'backup' && !directory) await backup()
  else if (command === 'drill' && !directory) await verify(await backup())
  else if (command === 'verify' && directory && !extra) await verify(directory)
  else throw new Error('Use npm run backup, npm run recovery-drill, or npm run verify-backup -- <backup-directory>.')
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
