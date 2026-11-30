# Onboarding: 5 things to know before you touch this service

1. **Run it.** `cp .env.example .env`, `docker-compose up -d mysql`, `npm install`, `npm run migrate`, `npm run dev`. `DELIVERY_PARTNER_MOCK=true` keeps the partner fake so you need no network. Probes: `GET /healthz`, `GET /readyz`. Mint a dev token: `node -e "require('dotenv').config(); console.log(require('jsonwebtoken').sign({sub:'me'}, process.env.JWT_SECRET))"`. Tests: `npm test`.

2. **Layering is strict: route -> controller -> service -> repository.** Controllers parse/validate and return HTTP; services own business rules and **transaction boundaries** (`withTransaction`); repositories only run SQL and take `db` (pool _or_ the transaction connection) as their first argument. Never `require('mysql2')` outside `config/db.js`, and never concatenate values into SQL: use `?` placeholders.

3. **Errors: throw, don't catch.** Throw `NotFoundError` / `ValidationError` / `ConflictError` from services; the central handler turns them into 404/400/409. Don't add `try/catch` that returns `500`, and never return `err.message` to a client. Every response and log line carries a `correlationId`; search logs by it.

4. **Never call the network inside a DB transaction, and never send notifications inline.** External calls (partner, payment) go _between_ short transactions and must be idempotent (see the cancel flow in `service/order.js`). Notifications are written to `outbox_events` in the same transaction as the change; `worker/outbox.js` sends them. If you need a new notification, add an event type + a handler there.

5. **Schema changes are new numbered files in `migrations/`, never edits.** Add `004_*.sql`, make it additive first (expand), deploy code, then remove old things later (contract). Money is `DECIMAL` and handled in integer cents in code. Status columns are `ENUM` + a transition map in the service; if you add a status, update **both**. Read `TECHNICAL_DECISIONS.md` for the why behind all of this, especially section 5 (cancel/idempotency) before changing order or delivery state.

_Known gaps that I'm aware of:_ no ownership/role checks yet, no circuit breaker or re-assignment sweeper, no create-order idempotency key. They're listed in `TECHNICAL_DECISIONS.md` section 6.
