# Order Delivery Service Interview Assessment

## Context

You've inherited a **legacy order & delivery service** for a food delivery startup.
It "works" in dev but fails under load and is unsafe for production. Your job is to
make it production-ready **and** ship one new feature within the timebox.

## Time Limit: 4 Hours (Hard Cap)

Submit whatever you have at 4 hours. Incomplete work with strong reasoning
beats a complete solution with no documentation.

## Your Mission

### A. Make it Production-Ready

1. **Fix the schema** — add FKs, indexes, DECIMAL for money, ENUM for status,
   `created_at`/`updated_at`. Provide a migration (not a drop-and-recreate).
2. **Wrap Order + Items + Delivery creation in a transaction** — no orphans.
3. **Fix the N+1 query** in `getOrdersWithItems` with a JOIN or batched fetch.
4. **Add pagination** to `GET /orders` (cursor-based preferred; document why).
5. **Replace per-request connections with a pool** and add graceful shutdown.
6. **Harden the external delivery API call** — timeout, retry w/ exponential
   backoff, and a fallback path when the partner is down.
7. **Fix the SQL injection** in `getOrdersWithItems`.
8. **Add input validation** (any lib or hand-rolled).
9. **Fix the notification service** — at minimum, don't swallow errors silently.
   Bonus: outbox pattern.
10. **Add `/healthz` and `/readyz` endpoints**, and structured JSON logging
    with a correlation id.

### B. New Feature — Cancel Order

Implement `POST /api/v1/orders/:id/cancel`:

- Only allowed from `pending` or `confirmed` status.
- Calls the delivery partner's cancel endpoint (mock it if needed).
- Issues a mock refund via `paymentService` (you write it).
- Sends a cancellation notification.
- Idempotent: calling twice returns the same result, not a second refund.
- Uses a DB transaction where possible.
- Emits an audit log entry (`audit_log` table — you design it).

### C. Documentation (Non-Negotiable)

Create `TECHNICAL_DECISIONS.md` covering:

- Every schema change + a **migration path** from the old schema.
- Every query change and the **before/after** complexity.
- The trade-offs you made (e.g., cursor vs offset pagination).
- What you'd do with 2 more days.
- How you'd add **integration tests** (you don't need to write them all).

Create `ONBOARDING.md`: a 5-point guide for a junior engineer who will maintain
this service next sprint.

### D. Restore the Deliveries API

During a bad merge last week, the deliveries HTTP layer was accidentally deleted:

- `src/routes/deliveryRoutes.js` — MISSING
- `src/controllers/deliveryController.js` — MISSING

The service layer (`src/services/deliveryService.js`) and repository
(`src/repositories/deliveryRepository.js`) are intact.

Your task:

1. Recreate the route + controller files so the following endpoints work:
   - `POST /api/v1/deliveries` → assign a delivery partner to an order
   - `PATCH /api/v1/deliveries/:id` → update delivery status
   - `GET /api/v1/deliveries/:id` → fetch a delivery
2. Mount the router in `src/app.js`.
3. While you're in there: DO NOT copy the error-handling style from
   `orderController.js` (it swallows errors and returns 500 for 404s).
   Write it correctly and explain the difference in TECHNICAL_DECISIONS.md.

**Evaluation note:** We are watching whether you copy the broken patterns
or fix them as you rebuild. Both are defensible — but you must justify your choice.

## Getting Started

```bash
npm install
docker-compose up -d mysql
npm run dev
```

## Status of this repository (after the rework)

- Run: `cp .env.example .env && docker-compose up -d mysql && npm install && npm run migrate && npm run dev` (use `npm test` for the suite).
- See `TECHNICAL_DECISIONS.md` (what changed and why) and `ONBOARDING.md` (5-point maintainer guide).
- API: `POST/GET /api/v1/orders`, `GET /api/v1/orders/:id` (cursor pagination: `?limit=&cursor=&status=&userId=`), `PATCH /api/v1/orders/:id/status`, `POST /api/v1/orders/:id/cancel`, `POST /api/v1/deliveries`, `GET|PATCH /api/v1/deliveries/:id`, `GET /healthz`, `GET /readyz`.
