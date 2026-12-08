const express = require("express");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const path = require("node:path");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(__dirname, "public")));

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.DATABASE_URL.includes("localhost") ? false : { rejectUnauthorized: false } })
  : null;

async function initDb() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS players (
      platform_user_id TEXT PRIMARY KEY,
      username TEXT,
      balance BIGINT NOT NULL DEFAULT 10000,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS game_rounds (
      id BIGSERIAL PRIMARY KEY,
      platform_user_id TEXT NOT NULL REFERENCES players(platform_user_id),
      game TEXT NOT NULL,
      stake BIGINT NOT NULL,
      payout BIGINT NOT NULL,
      result JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

function verifyInitData(initData, botToken) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return null;
  params.delete("hash");
  const dataCheckString = [...params.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${k}=${v}`).join("\n");
  const secret = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
  const expected = crypto.createHmac("sha256", secret).update(dataCheckString).digest("hex");
  const a = Buffer.from(hash, "hex"), b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a,b)) return null;
  try {
    const user = JSON.parse(params.get("user") || "null");
    if (!user || user.id == null) return null;
    const authDate = Number(params.get("auth_date") || 0);
    if (!authDate || Date.now()/1000 - authDate > 86400) return null;
    return { id: String(user.id), username: user.username || user.first_name || "Player" };
  } catch { return null; }
}

async function getPlayer(req, res, next) {
  try {
    const initData = req.get("x-korgram-init-data") || "";
    const identity = verifyInitData(initData, process.env.BOT_TOKEN);
    if (identity) {
      if (pool) {
        await pool.query("INSERT INTO players(platform_user_id, username) VALUES($1,$2) ON CONFLICT(platform_user_id) DO UPDATE SET username=EXCLUDED.username", [identity.id, identity.username]);
        const { rows } = await pool.query("SELECT platform_user_id, username, balance FROM players WHERE platform_user_id=$1", [identity.id]);
        req.player = rows[0];
      } else {
        req.player = { platform_user_id: identity.id, username: identity.username, balance: 10000 };
      }
      return next();
    }
    if (process.env.NODE_ENV !== "production" && process.env.DEMO_MODE === "true") {
      req.player = { platform_user_id: "demo-user", username: "Demo Player", balance: 10000 };
      return next();
    }
    return res.status(401).json({ error: "Valid KorGram Mini App initData is required." });
  } catch (error) { next(error); }
}

app.get("/api/health", (_req,res) => res.json({ ok:true, database:!!pool }));
app.get("/api/me", getPlayer, (req,res) => res.json({ username:req.player.username, balance:Number(req.player.balance), currency:"🪙" }));

// Mines is a virtual-points-only demo. One round at a time; payout is calculated server-side.
app.post("/api/mines/start", getPlayer, async (req,res,next) => {
  try {
    const stake = Number(req.body.stake);
    const mineCount = Number(req.body.mineCount);
    if (!Number.isSafeInteger(stake) || stake < 1 || stake > 1000 || !Number.isInteger(mineCount) || mineCount < 1 || mineCount > 5)
      return res.status(400).json({ error:"Choose a stake of 1–1000 coins and 1–5 mines." });
    if (Number(req.player.balance) < stake) return res.status(400).json({ error:"Not enough virtual coins." });
    const grid = Array.from({length:25}, (_,i)=>i);
    for (let i=grid.length-1;i>0;i--) { const j=crypto.randomInt(i+1); [grid[i],grid[j]]=[grid[j],grid[i]]; }
    const mines = grid.slice(0,mineCount);
    const round = { mines, opened:[], stake, mineCount, ended:false };
    if (pool) {
      await pool.query("UPDATE players SET balance=balance-$1 WHERE platform_user_id=$2", [stake, req.player.platform_user_id]);
    }
    res.json({ roundId:crypto.randomUUID(), boardSize:25, balance:Number(req.player.balance)-stake, state:{ opened:[], mineCount, stake }, _serverRound:round });
  } catch(error) { next(error); }
});

// Prototype endpoint: each click is a new round to keep the first release stateless.
// Cashout and persistent round state are intentionally reserved for the next milestone.
app.post("/api/mines/practice-result", getPlayer, async (req,res,next) => {
  try {
    const safe = req.body.safe === true;
    const stake = Number(req.body.stake);
    if (!Number.isSafeInteger(stake) || stake < 1 || stake > 1000) return res.status(400).json({error:"Invalid virtual stake."});
    const payout = safe ? Math.floor(stake * 1.15) : 0;
    if (pool) {
      await pool.query("BEGIN");
      try {
        await pool.query("UPDATE players SET balance=balance+$1 WHERE platform_user_id=$2", [payout, req.player.platform_user_id]);
        await pool.query("INSERT INTO game_rounds(platform_user_id,game,stake,payout,result) VALUES($1,'mines-practice',$2,$3,$4)", [req.player.platform_user_id,stake,payout,JSON.stringify({safe})]);
        await pool.query("COMMIT");
      } catch(e) { await pool.query("ROLLBACK"); throw e; }
    }
    res.json({payout, balance:Number(req.player.balance)+payout});
  } catch(error) { next(error); }
});

app.use((err,_req,res,_next) => {
  console.error(err);
  res.status(500).json({error:"Internal server error"});
});

const port = Number(process.env.PORT || 3000);
initDb().then(() => app.listen(port, "0.0.0.0", () => console.log(`KorGram Casino listening on ${port}`)))
  .catch(error => { console.error("Database initialization failed", error); process.exit(1); });
