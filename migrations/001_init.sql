-- =========================================================
-- DELIBERATE FLAWS (candidate should identify):
--   1. No FOREIGN KEY constraints (referential integrity lost)
--   2. No indexes on foreign keys / status / created_at
--   3. Money stored as FLOAT (precision loss)
--   4. user_id / product_id as VARCHAR (should be BIGINT UNSIGNED)
--   5. status as VARCHAR with no CHECK / ENUM
--   6. No created_at / updated_at / deleted_at
--   7. No unique constraints where needed (idempotency)
--   8. Missing columns: driver_name, driver_phone, current_lat/lng
--   9. No transactions around Order + Delivery creation
--  10. utf8 (not utf8mb4) - emoji issues
-- =========================================================

CREATE
DATABASE IF NOT EXISTS order_delivery
  CHARACTER SET utf8;

USE
order_delivery;

CREATE TABLE orders
(
    id              INT AUTO_INCREMENT PRIMARY KEY,
    user_id         VARCHAR(50) NOT NULL,          -- ❌ should be BIGINT + FK
    status          VARCHAR(30) DEFAULT 'pending', -- ❌ no enum
    total_amount    FLOAT,                         -- ❌ precision risk
    payment_method  VARCHAR(30),
    payment_status  VARCHAR(30),
    address_street  VARCHAR(255),
    address_city    VARCHAR(100),
    address_state   VARCHAR(50),
    address_zip     VARCHAR(20),
    address_country VARCHAR(50),
    instructions    TEXT
    -- ❌ missing created_at, updated_at, deleted_at
    -- ❌ missing index on user_id, status
);

CREATE TABLE order_items
(
    id           INT AUTO_INCREMENT PRIMARY KEY,
    order_id     INT         NOT NULL, -- ❌ FK not declared
    product_id   VARCHAR(50) NOT NULL, -- ❌ should be BIGINT + FK
    product_name VARCHAR(255),         -- ❌ denormalized
    quantity     INT,
    unit_price   FLOAT,                -- ❌ precision
    subtotal     FLOAT                 -- ❌ derived, can drift
    -- ❌ no index on order_id
    -- ❌ no FK to products
);

CREATE TABLE deliveries
(
    id               INT AUTO_INCREMENT PRIMARY KEY,
    order_id         INT NOT NULL,                   -- ❌ FK not declared
    delivery_partner VARCHAR(100),
    tracking_number  VARCHAR(100),
    status           VARCHAR(30) DEFAULT 'assigned', -- ❌ no enum
    assigned_at      DATETIME,
    completed_at     DATETIME
    -- ❌ missing: driver_name, driver_phone, current_lat, current_lng
    -- ❌ missing: delivery_attempts, failure_reason
    -- ❌ no unique(order_id) - allows multiple deliveries per order
);

CREATE TABLE drivers
(
    id     INT AUTO_INCREMENT PRIMARY KEY,
    name   VARCHAR(100),
    phone  VARCHAR(20),
    status VARCHAR(20) -- ❌ no index, no enum
    -- ❌ missing: current_lat/lng, vehicle info, ratings
);

-- ❌ No audit_log table
-- ❌ No outbox / event table (for reliable notifications)
-- ❌ No idempotency_keys table