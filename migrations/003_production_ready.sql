-- =========================================================
-- 003_production.sql
-- In-place, non-destructive upgrade of the 001 schema (NO drop/recreate).
-- Written for MySQL 8.0. See TECHNICAL_DECISIONS.md for the rollout plan.
--
-- PRE-FLIGHT CHECKS (run these on production first; each must return 0 rows,
-- otherwise the matching ALTER below will fail loudly, which is what we want):
--   SELECT id FROM orders WHERE user_id NOT REGEXP '^[0-9]+$';
--   SELECT id FROM order_items WHERE product_id NOT REGEXP '^[0-9]+$';
--   SELECT oi.id FROM order_items oi LEFT JOIN orders o ON o.id = oi.order_id WHERE o.id IS NULL;
--   SELECT d.id FROM deliveries d LEFT JOIN orders o ON o.id = d.order_id WHERE o.id IS NULL;
--   SELECT order_id, COUNT(*) c FROM deliveries GROUP BY order_id HAVING c > 1;
--   SELECT id FROM orders WHERE ABS(total_amount - ROUND(total_amount, 2)) > 0.005;
-- =========================================================

USE order_delivery;

-- Charset changed to utf8 (3-byte, no emoji) -> utf8mb4 (Supports emoji) --
ALTER DATABASE order_delivery CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE orders      CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE order_items CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE deliveries  CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE drivers     CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

UPDATE orders SET status = 'pending'
 WHERE status IS NULL
    OR status NOT IN ('pending','confirmed','preparing','out_for_delivery','delivered','cancelling','cancelled');
UPDATE orders SET payment_status = 'pending'
 WHERE payment_status IS NULL OR payment_status NOT IN ('pending','paid','failed','refunded');
UPDATE orders SET total_amount = 0 WHERE total_amount IS NULL;
UPDATE deliveries SET status = 'pending'
 WHERE status IS NULL
    OR status NOT IN ('pending','assigned','picked_up','in_transit','delivered','failed','cancelled');
UPDATE drivers SET status = 'offline'
 WHERE status IS NULL OR status NOT IN ('available','busy','offline');

ALTER TABLE orders
    MODIFY user_id        BIGINT UNSIGNED NOT NULL,
    MODIFY status         ENUM('pending','confirmed','preparing','out_for_delivery','delivered','cancelling','cancelled')
                              NOT NULL DEFAULT 'pending',
    MODIFY total_amount   DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    MODIFY payment_status ENUM('pending','paid','failed','refunded') NOT NULL DEFAULT 'pending',
    ADD COLUMN cancelled_at DATETIME(3) NULL,
    ADD COLUMN created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN updated_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    ADD KEY idx_orders_user_id_id (user_id, id),   -- "my orders", keyset-paginated
    ADD KEY idx_orders_status_id  (status, id),    -- ops filtering by status
    ADD KEY idx_orders_created_at (created_at);

ALTER TABLE order_items
    MODIFY product_id   BIGINT UNSIGNED NOT NULL,
    MODIFY product_name VARCHAR(255)    NOT NULL,
    MODIFY quantity     INT UNSIGNED    NOT NULL,
    MODIFY unit_price   DECIMAL(10,2)   NOT NULL,
    MODIFY subtotal     DECIMAL(12,2)   NOT NULL,
    ADD COLUMN created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    ADD KEY idx_order_items_order_id (order_id),   -- kills the full scan behind the N+1
    ADD KEY idx_order_items_product_id (product_id),
    ADD CONSTRAINT fk_order_items_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
    ADD CONSTRAINT chk_order_items_qty CHECK (quantity > 0);

ALTER TABLE deliveries
    MODIFY status ENUM('pending','assigned','picked_up','in_transit','delivered','failed','cancelled')
                      NOT NULL DEFAULT 'pending',
    ADD COLUMN driver_name       VARCHAR(100)  NULL,
    ADD COLUMN driver_phone      VARCHAR(20)   NULL,
    ADD COLUMN current_lat       DECIMAL(9,6)  NULL,
    ADD COLUMN current_lng       DECIMAL(9,6)  NULL,
    ADD COLUMN delivery_attempts INT UNSIGNED  NOT NULL DEFAULT 0,
    ADD COLUMN failure_reason    VARCHAR(255)  NULL,
    ADD COLUMN created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    ADD COLUMN updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    ADD UNIQUE KEY uq_deliveries_order_id (order_id),   -- one delivery per order; also the FK index
    ADD KEY idx_deliveries_status (status),
    ADD KEY idx_deliveries_tracking (tracking_number);

ALTER TABLE drivers
    MODIFY name   VARCHAR(100) NOT NULL,
    MODIFY status ENUM('available','busy','offline') NOT NULL DEFAULT 'offline',
    ADD KEY idx_drivers_status (status);

-- Who did what, to which entity, when. No FK on purpose: audit rows must outlive
-- (and never block deletion of) the entities they describe.
CREATE TABLE IF NOT EXISTS audit_log
(
    id             BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    entity_type    VARCHAR(50)  NOT NULL,
    entity_id      VARCHAR(50)  NOT NULL,
    action         VARCHAR(50)  NOT NULL,
    actor          VARCHAR(100) NULL,
    correlation_id VARCHAR(64)  NULL,
    before_state   JSON         NULL,
    after_state    JSON         NULL,
    metadata       JSON         NULL,
    created_at     DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    KEY idx_audit_entity (entity_type, entity_id, id),
    KEY idx_audit_created_at (created_at)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- Transactional outbox: the event row is written in the SAME transaction as the
-- business change, and a worker delivers it. No lost or phantom notifications.
CREATE TABLE IF NOT EXISTS outbox_events
(
    id              BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    event_type      VARCHAR(50)  NOT NULL,
    aggregate_id    VARCHAR(50)  NOT NULL,
    payload         JSON         NOT NULL,
    correlation_id  VARCHAR(64)  NULL,
    status          ENUM('pending','processing','sent','dead') NOT NULL DEFAULT 'pending',
    attempts        INT UNSIGNED NOT NULL DEFAULT 0,
    last_error      VARCHAR(255) NULL,
    next_attempt_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    locked_until    DATETIME(3)  NULL,
    created_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    KEY idx_outbox_poll (status, next_attempt_at)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

-- One refund per order, enforced by the database. This UNIQUE is the idempotency
-- guarantee for POST /orders/:id/cancel: a second insert cannot succeed.
CREATE TABLE IF NOT EXISTS refunds
(
    id                 BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    order_id           INT           NOT NULL,
    provider_refund_id VARCHAR(100)  NOT NULL,
    amount             DECIMAL(10,2) NOT NULL,
    status             ENUM('succeeded','failed') NOT NULL DEFAULT 'succeeded',
    created_at         DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uq_refunds_order_id (order_id),
    CONSTRAINT fk_refunds_order FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE RESTRICT
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;