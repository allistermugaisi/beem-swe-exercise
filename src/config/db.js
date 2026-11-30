const mysql = require("mysql2/promise");
const logger = require("../util/logger");

let pool;

// One pool per process
function getPool() {
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.DB_HOST,
      port: Number(process.env.DB_PORT) || 3306,
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      charset: "utf8mb4",
      timezone: "Z",
      waitForConnections: true,
      connectionLimit: Number(process.env.DB_POOL_SIZE) || 10,
      // Bounded queue: under overload we fail fast instead of buffering forever.
      queueLimit: Number(process.env.DB_QUEUE_LIMIT) || 100,
      connectTimeout: 5000,
      enableKeepAlive: true,
    });
  }
  return pool;
}

/**
 * Runs fn(conn) inside a transaction on a dedicated pooled connection.
 * Commits on success, rolls back on any throw, always releases the connection.
 */
async function withTransaction(fn) {
  const conn = await getPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (rollbackErr) {
      logger.error("rollback failed", { error: rollbackErr.message });
    }
    throw err;
  } finally {
    conn.release();
  }
}

async function ping(timeoutMs = 2000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("db ping timeout")), timeoutMs);
  });
  try {
    await Promise.race([getPool().query("SELECT 1"), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function closePool() {
  if (pool) {
    const p = pool;
    pool = undefined;
    await p.end();
  }
}

module.exports = { getPool, withTransaction, ping, closePool };
