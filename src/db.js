const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  throw new Error("DATABASE_URL is not set. Add it to your environment before starting the backend.");
}

const pool = new Pool({
  connectionString,
  ssl: connectionString.includes("render.com")
    ? {
        rejectUnauthorized: false,
      }
    : false,
});

const seedPath = path.join(__dirname, "data", "store.json");

async function query(text, params) {
  return pool.query(text, params);
}

async function withTransaction(callback) {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function initDb() {
  await query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL
    );
  `);

  await query("ALTER TABLE users ALTER COLUMN id TYPE TEXT USING id::text");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS email TEXT");
  await query("ALTER TABLE users ADD COLUMN IF NOT EXISTS password TEXT");
  await query("ALTER TABLE users ALTER COLUMN name DROP NOT NULL");
  await query("ALTER TABLE users ALTER COLUMN email DROP NOT NULL");
  await query("ALTER TABLE users ALTER COLUMN password DROP NOT NULL");

  const userColumnsResult = await query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'users'
  `);
  const userColumns = new Set(userColumnsResult.rows.map((row) => row.column_name));

  if (userColumns.has("username")) {
    await query("UPDATE users SET name = username WHERE name IS NULL");
    await query("UPDATE users SET email = COALESCE(email, username || '@local.dev') WHERE email IS NULL");
  } else {
    await query("UPDATE users SET email = COALESCE(email, id || '@local.dev') WHERE email IS NULL");
  }
  await query("UPDATE users SET password = COALESCE(password, '123456') WHERE password IS NULL");

  await query(`
    CREATE TABLE IF NOT EXISTS budgets (
      year TEXT PRIMARY KEY,
      total_budget INTEGER NOT NULL,
      amount_given INTEGER NOT NULL DEFAULT 0
    );
  `);

  await query(`
    CREATE TABLE IF NOT EXISTS budget_people (
      id TEXT PRIMARY KEY,
      budget_year TEXT NOT NULL REFERENCES budgets(year) ON DELETE CASCADE,
      name TEXT NOT NULL,
      amount INTEGER NOT NULL DEFAULT 0
    );
  `);

  await query("ALTER TABLE budgets ALTER COLUMN year TYPE TEXT USING year::text");
  await query("ALTER TABLE budget_people ALTER COLUMN id TYPE TEXT USING id::text");
  await query("ALTER TABLE budget_people ALTER COLUMN budget_year TYPE TEXT USING budget_year::text");

  const seed = JSON.parse(fs.readFileSync(seedPath, "utf-8"));

  await withTransaction(async (client) => {
    for (const user of seed.users) {
      await client.query(
        `
          INSERT INTO users (id, name, email, password)
          VALUES ($1, $2, $3, $4)
          ON CONFLICT (email) DO UPDATE
          SET
            id = EXCLUDED.id,
            name = EXCLUDED.name,
            password = EXCLUDED.password
        `,
        [user.id, user.name, user.email, user.password]
      );
    }

    for (const budget of seed.budgets) {
      await client.query(
        `
          INSERT INTO budgets (year, total_budget, amount_given)
          VALUES ($1, $2, $3)
          ON CONFLICT (year) DO NOTHING
        `,
        [budget.year, Number(budget.totalBudget || 0), Number(budget.amountGiven || 0)]
      );

      for (const person of budget.people ?? []) {
        await client.query(
          `
            INSERT INTO budget_people (id, budget_year, name, amount)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (id) DO NOTHING
          `,
          [person.id, budget.year, String(person.name || "").trim(), Number(person.amount || 0)]
        );
      }
    }
  });
} 

module.exports = {
  initDb,
  pool,
  query,
  withTransaction,
};
