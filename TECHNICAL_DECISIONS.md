# Technical Decisions

Everything below was verified against MySQL 8.0 (migration on the seeded legacy schema, plus a live end-to-end run) and by `npm test` (31 tests).

## 0. Findings before changing anything

| Finding                                  | Evidence                                                                                                                                         | Resolution                                                                                                                      |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| App did not boot                         | `app.js` required `./route/delivery` (missing); `service/delivery.js` required `../repositories/...`, `../utils/logger` (paths that don't exist) | Recreated the route/controller, fixed imports                                                                                   |
| README paths don't match the repo        | README says `src/routes/deliveryRoutes.js`, `src/controllers/...`; the repo uses singular folders (`route/`, `controller/`, `service/`)          | Followed the **repo's** convention (`src/route/delivery.js`, `src/controller/delivery.js`); `app.js` already imported that path |
| `GET /orders/:id` would crash            | controller called `orderService.getOrderById`, which didn't exist                                                                                | Added                                                                                                                           |
| `001_init.sql` fails via the `mysql` CLI | `USE` and the db name were split across two lines (CLI parses `USE` client-side); docker-entrypoint uses the CLI                                 | Joined onto one line. Semantics unchanged; the only edit to a historical migration                                              |

## 1. Schema changes (migration `003_production_ready.sql`)

**Migration path.** `003` is an in-place `ALTER` upgrade; the legacy tables and rows are preserved, never dropped. `npm run migrate` applies pending files once each (tracked in `schema_migrations`) and _baselines_ 001/002 on an existing database. Verified on the seeded legacy DB: data survived (`FLOAT 49.99 -> DECIMAL 49.99`, `'1001' -> 1001`), a second run is a no-op.

| Change                                                                                                                                                 | Why                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| FLOAT -> `DECIMAL(10,2)` (`total_amount`, `unit_price`; `subtotal` `DECIMAL(12,2)`)                                                                    | binary floats can't represent 0.10; sums drift. App also does money maths in integer cents                                     |
| `user_id`, `product_id` VARCHAR -> `BIGINT UNSIGNED`                                                                                                   | correct type, smaller indexes, rejects junk. **No FK**: users/catalog live in other services, so there is no parent table here |
| `status` VARCHAR -> `ENUM` (orders, deliveries, drivers); `payment_status` ENUM                                                                        | DB rejects typos; added `cancelling` (see section 5)                                                                           |
| FKs: `order_items.order_id` (CASCADE), `deliveries.order_id` (RESTRICT), `refunds.order_id` (RESTRICT)                                                 | no orphans. Orders with deliveries/refunds can't be deleted by accident                                                        |
| `UNIQUE(deliveries.order_id)`                                                                                                                          | one delivery per order; also the FK index; makes `ensureForOrder` race-safe                                                    |
| Indexes: `orders(user_id,id)`, `orders(status,id)`, `orders(created_at)`, `order_items(order_id)`, `deliveries(status)`, `deliveries(tracking_number)` | `(x, id)` composites serve filtered keyset pagination without a sort                                                           |
| `created_at`/`updated_at` (`DATETIME(3)`, auto-maintained) on all tables, `orders.cancelled_at`                                                        | auditing, debugging, ordering                                                                                                  |
| `deliveries`: `driver_name`, `driver_phone`, `current_lat/lng`, `delivery_attempts`, `failure_reason`                                                  | fields the original flagged as missing; `failure_reason`/`attempts` support the partner-down fallback                          |
| `CHECK (quantity > 0)`                                                                                                                                 | enforced by MySQL 8.0.16+                                                                                                      |
| utf8 -> utf8mb4 (db + tables)                                                                                                                          | emoji / 4-byte chars (verified with a pizza emoji order). Side effect: `TEXT` becomes `MEDIUMTEXT` after conversion            |
| New: `audit_log`, `outbox_events`, `refunds`                                                                                                           | cancel feature + reliable notifications (below)                                                                                |

**Rollout safety (what I'd do in prod).** (1) Run the pre-flight queries at the top of `003` and fix any rows. (2) `ALTER`s that rewrite tables (`CONVERT TO CHARACTER SET`, type changes) lock/copy the table, so on large tables use `gh-ost`/`pt-online-schema-change` or run in a low-traffic window. (3) Expand/contract: this migration is mostly _expand_; the old code (which sent `FLOAT`s and strings) keeps working with the new columns, so the app can roll out after. (4) Rollback = restore from the pre-migration snapshot; the type changes are not losslessly reversible, which is why the backup is a hard prerequisite, not a nicety.

**Not done / assumptions:** no `deleted_at` (README didn't ask; soft-delete complicates unique keys); `drivers` unused by any endpoint (no driver-assignment requirement); `subtotal` kept as a stored column computed server-side rather than a generated column (can't safely convert an existing column in place).

## 2. Query changes: before / after

| Query                 | Before                                                                                                                                                   | After                                                                                                                           |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `getOrdersWithItems`  | `SELECT * FROM orders` (unbounded) + 1 query per order, **O(N) round trips**, string-concatenated SQL (injection), full scan on `order_items` (no index) | **2 queries per page**, O(1) round trips: keyset page + `order_items WHERE order_id IN (?)` (indexed). All values parameterised |
| Order list pagination | none, response size grows with the table                                                                                                                 | keyset `WHERE id < ? ORDER BY id DESC LIMIT n+1`: O(limit) at any depth                                                         |
| Order create          | 1 + K sequential inserts, 1 new TCP connection each, no transaction                                                                                      | 1 connection, 1 transaction, items in **one multi-row INSERT**                                                                  |
| Every query           | `createConnection` per call (TCP + auth handshake each time), connection leaked if a query threw                                                         | pool of `DB_POOL_SIZE`; bounded queue; always released. Verified: 60 parallel requests used <=10 DB connections                 |

**Batched fetch vs JOIN.** README allows either. A JOIN of `orders x order_items` duplicates order columns per item and breaks `LIMIT` (limits rows, not orders), which is awkward with pagination. The two-query form keeps `LIMIT` on orders and stays 2 queries. For a _single_ order I'd also be fine with a JOIN.

**Why `query()` and not `execute()` in two places:** `execute` (server-side prepared) can't expand `IN (?)` arrays and trips "Incorrect arguments to mysqld_stmt_execute" for `LIMIT ?` on newer MySQL. `query()` still escapes every value client-side; the values are validated integers anyway.

## 3. Trade-offs

**Cursor vs offset pagination.** Chose cursor (keyset on `id`). Pros: stable under concurrent inserts (offset skips/duplicates rows when new orders arrive, which is constant for orders), constant cost per page. Cons: no "jump to page 50", ordering is tied to the cursor column, cursor is opaque (base64 of `{id}`), clients must go forward. `id DESC` approximates newest-first; if ordering must be by `created_at`, the cursor becomes `(created_at, id)`.

**Transactions: where the boundary is.** DB work is in short transactions; **network calls are never inside one** (they'd hold row locks for seconds and exhaust the pool if the partner is slow). This is why cancel is 3 phases (section 5).

**Partner API hardening.** 3s timeout; up to 3 retries with exponential backoff + full jitter, **only** for network errors, 429, 5xx (never for other 4xx); an `Idempotency-Key` header so a retried POST can't double-book; correlation id forwarded. **Fallback:** after retries fail, the delivery stays `pending`, `failure_reason`/`delivery_attempts` are recorded, and the API answers **202 + `degraded: true`** rather than lying with 201 or returning `null`. Not built: a circuit breaker and a background re-assignment sweeper (see "2 more days"). Pickup address now comes from `RESTAURANT_ADDRESS`; delivery address includes city/state/zip/country.

**Notifications / outbox.** Notification events are inserted **in the same transaction** as the business change, and `worker/outbox.js` delivers them (`FOR UPDATE SKIP LOCKED` so multiple workers are safe, lease for crashed workers, exponential backoff, `dead` after 8 attempts). Consequences: a failing notification service no longer slows or fails requests; no "order rolled back but email sent" or "order committed but email lost". Verified: with a dead notification URL events retried with backoff; after pointing at a live one they drained to `sent` with the original request's correlation id. Delivery is **at-least-once**, so consumers should de-duplicate on `orderId`+template.

**Validation.** Hand-rolled (`src/validation`), whitelist-based: the server computes `total_amount` and forces initial `status`/`payment_status`; the client can no longer set them (the old code stored whatever the body said). Path ids must match `^[1-9]\d{0,9}$`.

**Auth.** 401 for missing/invalid/expired (distinct codes), `Bearer` parsing, algorithm pinned to HS256. `authorize(role)` helper is provided but **not applied**: the token's role claims are unspecified. Known gap: any authenticated user can read any order (no ownership check).

**Errors.** One central handler; typed errors map to 400/404/409/502/503; unknown errors return a generic 500 with the correlation id and **never** `err.message` (the old code returned raw SQL errors to clients).

**Probes / logging / shutdown.** `/healthz` (liveness, touches nothing) and `/readyz` (DB ping + drain flag; 503 while shutting down). JSON logs with `correlationId` from `AsyncLocalStorage` (inbound `X-Correlation-Id` honoured if well-formed, echoed in the response, forwarded to the partner and notification calls). Graceful shutdown on SIGTERM/SIGINT: flip readiness -> stop accepting -> drain in-flight -> stop worker -> close pool, with a hard 10s timeout.

## 4. D: Restored deliveries API, and why I did NOT copy `controller/order.js`

Endpoints: `POST /api/v1/deliveries` (assign), `PATCH /api/v1/deliveries/:id` (status), `GET /api/v1/deliveries/:id`. Mounted in `app.js`.

| Legacy `controller/order.js`                                                                                      | `controller/delivery.js`                                                                                         |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `try/catch` in every handler, all failures -> `500`                                                               | no per-handler catch; `asyncHandler` forwards to the central handler                                             |
| 404 for missing but a **thrown** not-found becomes 500; service returns `null` and callers must remember to check | services **throw** `NotFoundError`, mapped to 404 automatically                                                  |
| `res.status(500).json({error: err.message})` leaks SQL / internals                                                | stable `{error:{code,message,correlationId}}`, internals only in logs                                            |
| no input validation: `"abc"`, `"1 OR 1=1"` reach the DB                                                           | ids and bodies validated -> 400                                                                                  |
| invalid state change silently accepted                                                                            | state machine -> 409 `INVALID_TRANSITION`                                                                        |
| `completed_at` set on _every_ update; order status never synced                                                   | `completed_at` only for terminal states; `delivered` also moves the order to `delivered` in the same transaction |
| create returns 200                                                                                                | 201 created / 200 idempotent replay / 202 partner degraded                                                       |

I fixed the order controller the same way; **the justification for not copying:** a legacy pattern that is wrong in a security- and correctness-relevant way (information leak, wrong status codes that break client retry logic, since a 500 for a 404 makes clients retry forever) should not be propagated just for consistency; consistency is better achieved by migrating the old code, which cost ~20 lines here.

## 5. B: Cancel order (`POST /api/v1/orders/:id/cancel`)

**Rules:** only `pending`/`confirmed` (else 409 `ORDER_NOT_CANCELLABLE`); also 409 if the courier already `picked_up`/`in_transit` (`DELIVERY_IN_PROGRESS`), since cancelling food that's on a bike needs a different flow.

**Three phases**, so no DB transaction spans a network call:

1. **TX:** lock the order row (`FOR UPDATE`), validate, set `cancelling`, audit `cancel_requested`.
2. **I/O:** partner cancel, then refund (`paymentService`, mock, **only if `payment_status = 'paid'`**). Both are idempotent by key (`cancel-order-<id>`, `refund-order-<id>`).
3. **TX:** lock again; if a concurrent call already finished, return its result; else insert the refund, mark `refunded`/`cancelled`, cancel the delivery, audit `cancelled`, enqueue the `order.cancelled` notification.

**Idempotency has three layers:** (a) terminal state: a repeat call sees `cancelled` and returns the stored result (`alreadyCancelled: true`, same refund id, same 200); (b) `UNIQUE(refunds.order_id)` makes a second refund row impossible; (c) provider idempotency keys make a second partner cancel / refund a no-op even if the process crashed between phases. If it crashes (or the partner is down) the order stays `cancelling` and simply calling cancel again resumes it. Verified live: double call -> identical body, one refund row; 2 simultaneous calls -> both 200, one `cancelled` audit entry.

**Why `cancelling`?** A failed external call must not leave the order looking `pending` (someone could confirm it mid-cancel) or `cancelled` (refund never issued). The extra state makes "in progress" explicit and resumable.

**Audit:** `audit_log` (entity_type, entity_id, action, actor from the JWT `sub`, correlation_id, before/after JSON, metadata). Written in the same transaction as the change; no FK so audit rows outlive their entities.

**Mocks:** `service/payment.js` (idempotent in-memory provider) and `DELIVERY_PARTNER_MOCK=true` for the partner. Partner `404/409` on cancel is treated as "already cancelled" (assumption, flagged in code).

## 6. What I'd do with 2 more days

1. **Integration tests against a real MySQL** (see below) in CI; today the SQL is verified by hand-run and the logic by mocked unit tests.
2. **Background re-assignment sweeper** for `pending` deliveries with `delivery_attempts < N` + a **circuit breaker** around the partner client.
3. **Authorization:** ownership check (customers only see their orders), roles for status updates / cancels, per-user rate limiting.
4. **Create-order idempotency** via an `Idempotency-Key` header + table, so a client retry can't create two orders.
5. **Deadlock retry** wrapper for transactions (lock-order is consistent today, but cheap insurance), and `max_execution_time` on queries.
6. **Observability:** Prometheus metrics (pool saturation, outbox lag/dead count, partner latency), alert on `dead` outbox rows. Retention/archival for `audit_log` and `outbox_events` (partition by month).
7. **Real payments integration** (refund state machine, partial refunds, async webhooks) and a drivers/dispatch module.
8. Replace the hand-rolled validator with `zod`/`ajv` once the API surface grows; add OpenAPI docs.

## 7. Integration-test plan

- **Harness:** Jest + Supertest against a throwaway MySQL (Testcontainers, or the compose `mysql` service) running `npm run migrate` once per run; each test file wraps work in unique data (or truncates in `beforeEach`), run `--runInBand`.
- **Partner/notification:** `nock` (or a local stub server) to script 200 / 503-then-200 / timeout; fake timers or injected `sleep` for backoff.
- **Must-have cases:** create order is atomic (force the items insert to fail -> no order/delivery row); pagination (no dupes/gaps while inserting between pages, last page `nextCursor=null`); cancel: happy path, replay, concurrent (`Promise.all` x2), partner down -> `cancelling` -> retry succeeds, not-cancellable states, cash order (no refund); assign: replay, partner down -> 202; outbox: exactly-once-ish delivery, backoff, dead-letter; auth 401 vs 403; `/readyz` 503 when the DB is down; graceful shutdown drains an in-flight request.
- **Migration test:** load the legacy `001`+`002`, run `003`, assert row counts, decimal values, FKs; run it a second time to prove idempotence.
