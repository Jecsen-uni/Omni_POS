# Omni POS

A single-store point-of-sale demo built with Node.js, PostgreSQL, and Docker Compose. Customers order from the catalog, employees bill orders and record walk-in sales, and owners manage the store and review revenue. PostgreSQL stores the receipt and deducts inventory in the same transaction.

## Run locally

With Docker running, execute:

```sh
docker compose up --build --wait
```

Open [Omni POS](http://127.0.0.1:3000). The setup service applies the schema and adds six demo products and three local demo accounts. Rerunning setup preserves existing accounts, receipts, and stock balances. The sample catalog uses USD. Set `OMNI_PORT` before starting Compose if port 3000 is occupied.

## Try the three workspaces

Select a demo role on the sign-in page to fill its login, then select **Sign in**. The local accounts are `customer@omni.test`, `employee@omni.test`, and `owner@omni.test`. Their initial password is `OmniDemo2026!`.

| Workspace | What you can do |
| --- | --- |
| Customer | Register, search the catalog, place an order, track its status, and open your receipts. |
| Employee | Accept or cancel customer orders, bill accepted orders, record walk-in sales, and look up receipts. |
| Owner | Review gross sales, receipt counts, and average sale over 7, 30, or 90 days. Add products, adjust stock and prices, manage employee accounts, and update store branding. |

Settings lets each signed-in user change their display name and password. Owners can set the store name and receipt footer. Deactivating an employee revokes their existing sessions.

Orders retain the prices quoted at placement. Billing records simulated payment, deducts inventory, and issues the receipt. Pending or accepted orders do not reserve stock. Reports group billed sales by UTC day and include walk-in sales.

To stop the stack and keep receipts and inventory:

```sh
docker compose down
```

## Test checkout against PostgreSQL

With the stack running:

```sh
docker compose exec -e TEST_DATABASE_URL=postgres://omni:omni-local@db:5432/omni app npm test
```

The integration tests create a temporary schema. They cover concurrent checkout, rollback, role permissions, receipt privacy, retry-safe billing, sales reporting, employee deactivation, and password changes. Running `npm test` without `TEST_DATABASE_URL` runs cart validation and skips the PostgreSQL tests.

## API

| Endpoint | Behavior |
| --- | --- |
| `GET /health` | Checks application and database readiness |
| `POST /api/session` | Signs in and issues the session cookie |
| `GET /api/products` | Lists the catalog and available stock for signed-in users |
| `GET /api/orders` | Returns 25 orders per page with `nextCursor`. Supports `status` and `after` filters. |
| `POST /api/orders` | Places a customer order from a cart such as `{"items":[{"productId":1,"quantity":2}]}` |
| `PATCH /api/orders/{id}` | Accepts, bills, or cancels an order as an employee or owner |
| `POST /api/sales` | Records a walk-in sale as an employee or owner |
| `GET /api/sales/{id}` | Retrieves a staff-accessible receipt or a receipt belonging to the signed-in customer |
| `GET /api/reports/sales` | Returns billed sales by day to the owner |

Checkout updates stock only when enough remains and acquires product row locks in ascending ID order. Receipt line items preserve the product name and unit price at the time of sale.

Send a UUID in `Idempotency-Key` for a new order or counter sale. Retry with the same key and cart after a timeout to recover the original result. Reuse with a different cart returns `409`. Order filters accept `all`, `open`, `pending`, `accepted`, `billed`, and `cancelled`.

Inventory price edits require the version returned by the catalog. Stock adjustments apply a relative change independently of the price.

## Backup and restore drill

With Node.js and the local Compose stack running, complete a demo sale and run:

```sh
npm run recovery-drill
```

The command writes a PostgreSQL archive and its verification manifest under `backups/`. Both use the same database snapshot, so checkout can continue during backup. The drill restores into a new database on the local PostgreSQL server and compares inventory, receipts, orders, accounts, and store settings with the original snapshot. It prints sales row counts and elapsed restore time, then drops the temporary database. Session data is excluded so everyone signs in again after recovery.

To take a backup now and verify it later, use the directory printed by the first command:

```sh
npm run backup
npm run verify-backup -- "backups/omni-REPLACE_WITH_DIRECTORY_SUFFIX"
```

Keep the archive and its manifest together. A successful verification exits with code zero. A dump, restore, or data mismatch exits with a nonzero code.

## GitHub Actions and release

The CI workflow builds the Docker image, runs the PostgreSQL integration tests, restores a backup, and runs an isolated rollback drill. The manual release workflow reruns those checks, publishes an image to GitHub Container Registry, and can deploy the resulting digest to a Linux VM. See the [deployment runbook](deploy/README.md).
