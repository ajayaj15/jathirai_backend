require("dotenv").config();

const express = require("express");
const cors = require("cors");
const { initDb, query, withTransaction } = require("./db");

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

function normalizeBudgetRow(row) {
  return {
    year: row.year,
    totalBudget: Number(row.total_budget),
    amountGiven: Number(row.amount_given),
    people: row.people ?? [],
  };
}

function buildHomePayload(budget) {
  const listTotal = budget.people.reduce((sum, person) => sum + Number(person.amount || 0), 0);

  return {
    year: budget.year,
    totalBudget: budget.totalBudget,
    amountGiven: budget.amountGiven,
    balanceRemaining: budget.totalBudget - budget.amountGiven,
    listTotal,
    tallyDifference: budget.amountGiven - listTotal,
    people: budget.people,
  };
}

async function getBudgetsFromDb() {
  const result = await query(
    `
      SELECT
        b.year,
        b.total_budget,
        COALESCE(SUM(bp.amount), 0)::int AS amount_given,
        COALESCE(
          JSON_AGG(
            JSON_BUILD_OBJECT(
              'id', bp.id,
              'name', bp.name,
              'amount', bp.amount
            )
            ORDER BY bp.name, bp.id
          ) FILTER (WHERE bp.id IS NOT NULL),
          '[]'::json
        ) AS people
      FROM budgets b
      LEFT JOIN budget_people bp ON bp.budget_year = b.year
      GROUP BY b.year, b.total_budget
      ORDER BY b.year DESC;
    `
  );

  return result.rows.map(normalizeBudgetRow);
}

app.get("/api/health", (_req, res) => {
  res.json({ ok: true });
});

app.post("/api/auth/login", async (req, res) => {
  try {
    const { email, password } = req.body ?? {};
    const result = await query(
      ` 
        SELECT id, name, email
        FROM users
        WHERE LOWER(email) = LOWER($1) AND password = $2
        LIMIT 1
      `,
      [String(email || ""), String(password || "")]
    );

    const user = result.rows[0];

    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Invalid email or password",
      });
    }

    return res.json({
      success: true,
      token: "demo-jkk-token",
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to process login",
    });
  }
});
 
app.get("/api/home", async (req, res) => {
  try {
    const budgets = await getBudgetsFromDb();
    const year = req.query.year ? String(req.query.year) : budgets[0]?.year;
    const selectedBudget = budgets.find((budget) => budget.year === year) ?? budgets[0];

    if (!selectedBudget) {
      return res.status(404).json({
        success: false,
        message: "No budget data available",
      });
    }

    return res.json({
      years: budgets.map((budget) => budget.year),
      selectedYear: selectedBudget.year,
      data: buildHomePayload(selectedBudget),
    });
  } catch (error) {
    console.error("Home fetch error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load home data",
    });
  }
});

app.get("/api/budgets", async (_req, res) => {
  try {
    const budgets = await getBudgetsFromDb();

    return res.json({
      items: budgets.map((budget) => buildHomePayload(budget)),
    });
  } catch (error) {
    console.error("Budget list error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load budgets",
    });
  }
});

app.put("/api/budgets/:year", async (req, res) => {
  const requestedYear = decodeURIComponent(req.params.year);
  const { totalBudget, people } = req.body ?? {};

  try {
    const existingBudgetResult = await query(
      "SELECT year, total_budget, amount_given FROM budgets WHERE year = $1 LIMIT 1",
      [requestedYear]
    );

    const currentBudget = existingBudgetResult.rows[0];

    if (!currentBudget) {
      return res.status(404).json({
        success: false,
        message: "Budget year not found",
      });
    }

    const existingPeopleResult = await query(
      "SELECT id, name, amount FROM budget_people WHERE budget_year = $1 ORDER BY name, id",
      [requestedYear]
    );

    const updatedPeople = Array.isArray(people) ? people : existingPeopleResult.rows;
    const normalizedPeople = updatedPeople.map((person, index) => ({
      id: person.id || `p-${Date.now()}-${index}`,
      name: String(person.name || "").trim(),
      amount: Number(person.amount || 0),
    })).filter((person) => person.name.length > 0);

    const calculatedAmountGiven = normalizedPeople.reduce((sum, person) => sum + person.amount, 0);

    await withTransaction(async (client) => {
      await client.query(
        `
          UPDATE budgets
          SET total_budget = $2, amount_given = $3
          WHERE year = $1
        `,
        [
          requestedYear,
          Number(totalBudget ?? currentBudget.total_budget),
          calculatedAmountGiven,
        ]
      );

      await client.query("DELETE FROM budget_people WHERE budget_year = $1", [requestedYear]);

      for (const person of normalizedPeople) {
        await client.query(
          `
            INSERT INTO budget_people (id, budget_year, name, amount)
            VALUES ($1, $2, $3, $4)
            ON CONFLICT (id) DO UPDATE
            SET
              budget_year = EXCLUDED.budget_year,
              name = EXCLUDED.name,
              amount = EXCLUDED.amount
          `,
          [person.id, requestedYear, person.name, person.amount]
        );
      }
    });

    const budgets = await getBudgetsFromDb();
    const updatedBudget = budgets.find((budget) => budget.year === requestedYear);

    return res.json({
      success: true,
      message: "Budget updated successfully",
      data: buildHomePayload(updatedBudget),
    });
  } catch (error) {
    console.error("Budget update error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to update budget",
    });
  }
});

async function startServer() {
  try {
    await initDb();
    app.listen(PORT, () => {
      console.log(`JKK backend running on http://localhost:${PORT}`);
    });
  } catch (error) {
    console.error("Failed to start backend:", error);
    process.exit(1);
  }
}

startServer();
