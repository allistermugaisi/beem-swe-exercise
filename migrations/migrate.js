/* Minimal forward-only migration runner: `npm run migrate`.
 * - Applies migrations/*.sql in filename order, each exactly once (schema_migrations).
 * - Baselines 001/002 if the legacy schema already exists, so 003+ can run on an
 *   existing database without re-creating tables. */
require("dotenv").config();
const fs = require("fs");
const path = require("path");
const mysql = require("mysql2/promise");

const dir = path.join(__dirname, "..", "migrations");

(async () => {
  const dbName = process.env.DB_NAME || "order_delivery";
  if (!/^[A-Za-z0-9_]+$/.test(dbName)) throw new Error("Unsafe DB_NAME");

  const conn = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    multipleStatements: true,
  });
  try {
    await conn.query(
      `CREATE DATABASE IF NOT EXISTS \`${dbName}\` CHARACTER SET utf8mb4`,
    );
    await conn.query(`USE \`${dbName}\``);
    await conn.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
            name VARCHAR(255) PRIMARY KEY, applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3))`);

    const files = fs
      .readdirSync(dir)
      .filter((f) => /^\d+.*\.sql$/.test(f) && !f.endsWith(".down.sql"))
      .sort();
    const [applied] = await conn.query("SELECT name FROM schema_migrations");
    const done = new Set(applied.map((r) => r.name));

    if (done.size === 0) {
      const [t] = await conn.query("SHOW TABLES LIKE 'orders'");
      if (t.length) {
        for (const f of files.filter((n) => n < "003")) {
          await conn.query("INSERT INTO schema_migrations (name) VALUES (?)", [
            f,
          ]);
          done.add(f);
          console.log(`baselined ${f}`);
        }
      }
    }

    for (const f of files) {
      if (done.has(f)) continue;
      console.log(`applying ${f} ...`);
      await conn.query(fs.readFileSync(path.join(dir, f), "utf8"));
      await conn.query("INSERT INTO schema_migrations (name) VALUES (?)", [f]);
    }
    console.log("migrations up to date");
  } finally {
    await conn.end();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
