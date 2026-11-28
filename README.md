# StockFlow

StockFlow is a small inventory and sales application. It uses a React and TypeScript frontend, a Go API with the pgx PostgreSQL driver, and PostgreSQL.

## Run with Docker Compose

Start Docker Desktop if needed, then run from the repository root:

```sh
docker compose up --build
```

Open <http://localhost:5173>. Compose builds the frontend with Node.js and serves its static files with Nginx, which proxies `/api` requests to the backend over the Compose bridge network. The backend connects to PostgreSQL using the `db` service name. The API is also available at <http://localhost:8080>.

On first startup, PostgreSQL creates the schema and loads 12 products and two sample orders. Its data persists in a Docker volume. Initialization scripts in `backend/migrations` run only when the volume is first created. `docker compose down` stops the services without deleting the volume.

## Run the apps locally

Requirements: Docker with Compose, Go 1.27 or later, and Node.js 22.12 or later (use an even-numbered release) with npm.

1. Start PostgreSQL with `docker compose up -d db`.

2. Start the API in a separate terminal:

   ```sh
   cd backend
   ```

   Set the connection string for your shell:

   ```sh
   # macOS or Linux
   export DATABASE_URL='postgres://stockflow:stockflow@localhost:5432/stockflow?sslmode=disable'
   ```

   ```powershell
   # PowerShell
   $env:DATABASE_URL = 'postgres://stockflow:stockflow@localhost:5432/stockflow?sslmode=disable'
   ```

   Then run:

   ```sh
   go run ./cmd/server
   ```

3. Start the frontend in another terminal:

   ```sh
   cd frontend
   npm install
   npm run dev
   ```

4. Open the URL printed by Vite, normally <http://localhost:5173>. The development server proxies `/api` to `http://localhost:8080`. Set `API_PROXY_TARGET` if the API runs elsewhere.

The Compose database credentials are for local development.

## Tests

Start PostgreSQL, then run the backend integration tests from `backend`. They create and remove isolated schemas. Without `TEST_DATABASE_URL`, the database tests are skipped.

```sh
# macOS or Linux
export TEST_DATABASE_URL='postgres://stockflow:stockflow@localhost:5432/stockflow?sslmode=disable'
go test -race ./...
```

```powershell
# PowerShell
$env:TEST_DATABASE_URL = 'postgres://stockflow:stockflow@localhost:5432/stockflow?sslmode=disable'
go test -race ./...
```

Run frontend validation tests and the production build from `frontend`:

```sh
npm test
npm run build
```

Run `npm run lint` to check the frontend and `npm run format` to format it with Biome.

## API examples

These examples use `curl` from a POSIX shell. Write requests change the local database.

```sh
# List products and inspect a seeded order
curl 'http://localhost:8080/api/products?search=rice&page=1&limit=20'
curl http://localhost:8080/api/orders/1
curl 'http://localhost:8080/api/reports/daily-sales?date=2026-11-28'

# Create a product and use the returned id for stock adjustments
curl -X POST http://localhost:8080/api/products \
  -H 'Content-Type: application/json' \
  -d '{"sku":"BOX-001","name":"Packing box","price":12000}'
curl -X POST http://localhost:8080/api/products/PRODUCT_ID/stock \
  -H 'Content-Type: application/json' \
  -d '{"type":"in","qty":5,"note":"Delivery"}'
curl http://localhost:8080/api/products/PRODUCT_ID/movements

# Create an order, then use its returned id to inspect or cancel it
curl -X POST http://localhost:8080/api/orders \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: example-order-001' \
  -d '{"customer":"Example customer","items":[{"sku":"BOX-001","qty":2}]}'
curl http://localhost:8080/api/orders/ORDER_ID
curl -X POST http://localhost:8080/api/orders/ORDER_ID/cancel
```

Replace `PRODUCT_ID` and `ORDER_ID` with the IDs returned by the create requests. Errors have an `error` object with a code and message. Insufficient-stock responses also include the available quantity and, for orders, the SKU.

## Design notes

- Prices and totals are stored as integer rupiah. Order prices come from the database; the API returns order `total` as a decimal string to preserve 64-bit integer precision in JavaScript.
- The frontend validates forms with Zod v4; the Go API uses go-playground/validator in `backend/internal/models`, where request and response models are defined separately from their validation rules.
- Order creation locks product rows in SKU order and commits the order, stock changes, and movements in one transaction. Cancellation restores stock and records movements in a transaction.
- An optional `Idempotency-Key` makes order retries safe. Reusing a key with different order data returns a conflict; a successful retry returns the original response.
- Daily sales include currently created orders for the selected calendar day in Asia/Jakarta (UTC+7), using the transaction start time; cancelled orders are excluded.
- `last_movement_at` is derived from movement history. Products with history cannot be deleted.
- The frontend reloads product data after mutations. Search, filters, and summary counts use the retrieved product data.
