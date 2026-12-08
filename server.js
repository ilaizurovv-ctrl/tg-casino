const express = require("express");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const path = require("node:path");

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
// Telegram-only mode: no public website or Mini App is served.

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
    CREATE TABLE IF NOT EXISTS mines_rounds (
      id UUID PRIMARY KEY,
      platform_user_id TEXT NOT NULL REFERENCES players(platform_user_id),
      stake BIGINT NOT NULL CHECK (stake > 0),
      mine_count INTEGER NOT NULL CHECK (mine_count BETWEEN 1 AND 5),
      mines JSONB NOT NULL,
      opened JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL CHECK (status IN ('active','lost','cashed_out')),
      payout BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      finished_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS one_active_mines_round_per_player
      ON mines_rounds(platform_user_id) WHERE status = 'active';
    CREATE TABLE IF NOT EXISTS upgrade_attempts (
      id UUID PRIMARY KEY,
      platform_user_id TEXT NOT NULL REFERENCES players(platform_user_id),
      stake BIGINT NOT NULL CHECK (stake > 0),
      target_multiplier NUMERIC(5,2) NOT NULL,
      win_chance NUMERIC(7,4) NOT NULL,
      success BOOLEAN NOT NULL,
      payout BIGINT NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);
}

// Telegram Bot API long polling. All player interaction happens in chat.
async function telegramCall(method, body = {}) {
  const token = process.env.BOT_TOKEN;
  if (!token) throw new Error("BOT_TOKEN is not configured");
  const response = await fetch(\`https://api.telegram.org/bot\${token}/\${method}\`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!result.ok) throw new Error(\`Telegram \${method}: \${result.description || response.status}\`);
  return result.result;
}
const mainKeyboard = {
  inline_keyboard: [
    [{text:"💰 Баланс",callback_data:"menu:balance"},{text:"🎮 Играть",callback_data:"menu:games"}],
    [{text:"👤 Профиль",callback_data:"menu:profile"}],
    [{text:"💣 Мины",callback_data:"game:mines"},{text:"⚡ Апгрейд",callback_data:"game:upgrade"}]
  ]
};
async function botPlayer(user) {
  const id=String(user.id), username=user.username || user.first_name || "Player";
  await pool.query("INSERT INTO players(platform_user_id,username) VALUES($1,$2) ON CONFLICT(platform_user_id) DO UPDATE SET username=EXCLUDED.username",[id,username]);
  const {rows}=await pool.query("SELECT platform_user_id,username,balance FROM players WHERE platform_user_id=$1",[id]);
  return rows[0];
}
async function botSend(chatId,text,reply_markup=mainKeyboard) {
  return telegramCall("sendMessage",{chat_id:chatId,text,reply_markup});
}
async function botEdit(chatId,messageId,text,reply_markup) {
  return telegramCall("editMessageText",{chat_id:chatId,message_id:messageId,text,reply_markup});
}
async function showMines(chatId,messageId,roundId,opened=[],mineCell=null,canCashout=false) {
  const rows=[];
  for(let y=0;y<5;y++){
    const row=[];
    for(let x=0;x<5;x++){
      const i=y*5+x, isOpen=opened.includes(i);
      row.push({text:isOpen?(mineCell===i?"💣":"💎"):"▫️",callback_data:isOpen?"noop":\`mine:\${roundId}:\${i}\`});
    }
    rows.push(row);
  }
  if(canCashout) rows.push([{text:"💰 Забрать выигрыш",callback_data:\`cash:\${roundId}\`}]);
  rows.push([{text:"↩️ В меню",callback_data:"menu:main"}]);
  await botEdit(chatId,messageId,"💣 МИНЫ\\nВыбирай безопасные клетки. Ставка списана с виртуального баланса.",{inline_keyboard:rows});
}
async function handleBotCallback(q) {
  const data=q.data||"", chatId=q.message?.chat?.id, messageId=q.message?.message_id;
  if(!chatId) return;
  await telegramCall("answerCallbackQuery",{callback_query_id:q.id});
  const player=await botPlayer(q.from);
  if(data==="noop") return;
  if(data==="menu:main") return botEdit(chatId,messageId,"🎰 KorGram Casino\\nВыбирай действие:",mainKeyboard);
  if(data==="menu:balance") return botEdit(chatId,messageId,\`💰 Твой баланс: \${Number(player.balance).toLocaleString("ru-RU")} 🪙\\nТолько виртуальные монеты.\`,mainKeyboard);
  if(data==="menu:profile") return botEdit(chatId,messageId,\`👤 Профиль\\nИгрок: \${player.username}\\nID: \${player.platform_user_id}\\nБаланс: \${Number(player.balance).toLocaleString("ru-RU")} 🪙\`,mainKeyboard);
  if(data==="menu:games") return botEdit(chatId,messageId,"🎮 Выбери игру:",{inline_keyboard:[[{text:"💣 Мины",callback_data:"game:mines"},{text:"⚡ Апгрейд",callback_data:"game:upgrade"}],[{text:"↩️ Назад",callback_data:"menu:main"}]]});
  if(data==="game:mines") return botEdit(chatId,messageId,"💣 МИНЫ\\nВыбери ставку (виртуальные монеты):",{inline_keyboard:[[100,250,500,1000].map(n=>({text:\`\${n} 🪙\`,callback_data:\`mines:start:\${n}:3\`})) ,[{text:"↩️ Назад",callback_data:"menu:games"}]]});
  if(data.startsWith("mines:start:")){
    const [, , stakeText,mineText]=data.split(":"), stake=Number(stakeText), mineCount=Number(mineText), client=await pool.connect();
    try{
      await client.query("BEGIN");
      const p=await client.query("SELECT balance FROM players WHERE platform_user_id=$1 FOR UPDATE",[player.platform_user_id]);
      const active=await client.query("SELECT id FROM mines_rounds WHERE platform_user_id=$1 AND status='active'",[player.platform_user_id]);
      if(Number(p.rows[0].balance)<stake) throw new Error("Недостаточно монет.");
      if(active.rowCount) throw new Error("Сначала заверши предыдущий раунд.");
      const cells=Array.from({length:25},(_,i)=>i);
      for(let i=24;i>0;i--){const j=crypto.randomInt(i+1);[cells[i],cells[j]]=[cells[j],cells[i]];}
      const id=crypto.randomUUID();
      await client.query("UPDATE players SET balance=balance-$1 WHERE platform_user_id=$2",[stake,player.platform_user_id]);
      await client.query("INSERT INTO mines_rounds(id,platform_user_id,stake,mine_count,mines,status) VALUES($1,$2,$3,$4,$5,'active')",[id,player.platform_user_id,stake,mineCount,JSON.stringify(cells.slice(0,mineCount))]);
      await client.query("COMMIT");
      return showMines(chatId,messageId,id,[],null,false);
    }catch(e){await client.query("ROLLBACK").catch(()=>{});return botEdit(chatId,messageId,"⚠️ "+e.message,mainKeyboard);}
    finally{client.release();}
  }
  if(data.startsWith("mine:")){
    const [,roundId,cellText]=data.split(":"),cell=Number(cellText),client=await pool.connect();
    try{
      await client.query("BEGIN");
      const found=await client.query("SELECT * FROM mines_rounds WHERE id=$1 AND platform_user_id=$2 FOR UPDATE",[roundId,player.platform_user_id]);
      if(!found.rowCount||found.rows[0].status!=="active") throw new Error("Раунд уже завершён.");
      const r=found.rows[0],opened=r.opened;
      if(opened.includes(cell)) throw new Error("Клетка уже открыта.");
      if(r.mines.includes(cell)){
        await client.query("UPDATE mines_rounds SET status='lost',finished_at=NOW() WHERE id=$1",[roundId]);
        await client.query("COMMIT");
        return botEdit(chatId,messageId,"💥 Попалась мина! Раунд завершён. Баланс можно проверить в меню.",mainKeyboard);
      }
      const next=[...opened,cell],factor=multiplier(r.mine_count,next.length);
      await client.query("UPDATE mines_rounds SET opened=$1 WHERE id=$2",[JSON.stringify(next),roundId]);
      await client.query("COMMIT");
      return showMines(chatId,messageId,roundId,next,null,true);
    }catch(e){await client.query("ROLLBACK").catch(()=>{});return botEdit(chatId,messageId,"⚠️ "+e.message,mainKeyboard);}
    finally{client.release();}
  }
  if(data.startsWith("cash:")){
    const roundId=data.slice(5),client=await pool.connect();
    try{
      await client.query("BEGIN");
      const found=await client.query("SELECT * FROM mines_rounds WHERE id=$1 AND platform_user_id=$2 FOR UPDATE",[roundId,player.platform_user_id]);
      if(!found.rowCount||found.rows[0].status!=="active"||!found.rows[0].opened.length) throw new Error("Нельзя забрать выигрыш.");
      const r=found.rows[0],payout=Math.floor(Number(r.stake)*multiplier(r.mine_count,r.opened.length));
      await client.query("UPDATE mines_rounds SET status='cashed_out',payout=$1,finished_at=NOW() WHERE id=$2",[payout,roundId]);
      const updated=await client.query("UPDATE players SET balance=balance+$1 WHERE platform_user_id=$2 RETURNING balance",[payout,player.platform_user_id]);
      await client.query("COMMIT");
      return botEdit(chatId,messageId,\`🎉 Забрано \${payout} 🪙\\nБаланс: \${Number(updated.rows[0].balance).toLocaleString("ru-RU")} 🪙\`,mainKeyboard);
    }catch(e){await client.query("ROLLBACK").catch(()=>{});return botEdit(chatId,messageId,"⚠️ "+e.message,mainKeyboard);}
    finally{client.release();}
  }
  if(data==="game:upgrade") return botEdit(chatId,messageId,"⚡ АПГРЕЙД\\nВыбери ставку и множитель:",{inline_keyboard:[[100,250,500].map(n=>({text:\`\${n} 🪙\`,callback_data:\`upgrade:stake:\${n}\`})) ,[{text:"↩️ Назад",callback_data:"menu:games"}]]});
  if(data.startsWith("upgrade:stake:")){
    const stake=Number(data.split(":")[2]);
    return botEdit(chatId,messageId,\`⚡ Апгрейд: ставка \${stake} 🪙\\nВыбери множитель:\`,{inline_keyboard:[[1.2,1.5,2,3,5,10].map(n=>({text:\`×\${n}\`,callback_data:\`upgrade:try:\${stake}:\${n}\`})) ,[{text:"↩️ Назад",callback_data:"game:upgrade"}]]});
  }
  if(data.startsWith("upgrade:try:")){
    const [, ,stakeText,targetText]=data.split(":"),stake=Number(stakeText),target=Number(targetText),client=await pool.connect();
    try{
      await client.query("BEGIN");
      const p=await client.query("SELECT balance FROM players WHERE platform_user_id=$1 FOR UPDATE",[player.platform_user_id]);
      if(Number(p.rows[0].balance)<stake) throw new Error("Недостаточно монет.");
      const chance=Math.min(.95,.97/target),success=crypto.randomInt(0,1000000)<Math.floor(chance*1000000),payout=success?Math.floor(stake*target):0;
      await client.query("UPDATE players SET balance=balance-$1+$2 WHERE platform_user_id=$3",[stake,payout,player.platform_user_id]);
      await client.query("INSERT INTO upgrade_attempts(id,platform_user_id,stake,target_multiplier,win_chance,success,payout) VALUES($1,$2,$3,$4,$5,$6,$7)",[crypto.randomUUID(),player.platform_user_id,stake,target,chance,success,payout]);
      const updated=await client.query("SELECT balance FROM players WHERE platform_user_id=$1",[player.platform_user_id]);
      await client.query("COMMIT");
      return botEdit(chatId,messageId,\`\${success?"🎉 Успех!":"🙁 Не повезло."}\\n\${success?"Выигрыш: "+payout:"Ставка потеряна: "+stake} 🪙\\nБаланс: \${Number(updated.rows[0].balance).toLocaleString("ru-RU")} 🪙\`,mainKeyboard);
    }catch(e){await client.query("ROLLBACK").catch(()=>{});return botEdit(chatId,messageId,"⚠️ "+e.message,mainKeyboard);}
    finally{client.release();}
  }
  return botEdit(chatId,messageId,"Используй меню KorGram Casino.",mainKeyboard);
}
async function startTelegramBot() {
  if (!process.env.BOT_TOKEN) { console.error("BOT_TOKEN is missing"); return; }
  try {
    await telegramCall("deleteWebhook",{drop_pending_updates:false});
    console.log("Telegram Bot API polling started (chat-only mode)");
  } catch(e) { console.error("Telegram bot setup failed:",e.message); return; }
  let offset=0;
  while(true){
    try{
      const updates=await telegramCall("getUpdates",{offset,timeout:25,allowed_updates:["message","callback_query"]});
      for(const u of updates){
        offset=u.update_id+1;
        if(u.callback_query){try{await handleBotCallback(u.callback_query);}catch(e){console.error("Callback error:",e.message);}continue;}
        const m=u.message;if(!m?.chat?.id)continue;
        if(m.text==="/start"||m.text==="/help") await botSend(m.chat.id,"🎰 Добро пожаловать в KorGram Casino!\\nИграй за виртуальные монеты. Реальные деньги не принимаются и не выводятся.");
        else await botSend(m.chat.id,"Нажми кнопку в меню, чтобы выбрать действие.");
      }
    }catch(e){console.error("Telegram polling error:",e.message);await new Promise(r=>setTimeout(r,3000));}
  }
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
    if (!authDate || Date.now()/1000 - authDate > 86400 || authDate > Date.now()/1000 + 60) return null;
    return { id: String(user.id), username: user.username || user.first_name || "Player" };
  } catch { return null; }
}

async function getPlayer(req, res, next) {
  try {
    const identity = verifyInitData(req.get("x-korgram-init-data") || "", process.env.BOT_TOKEN);
    if (!identity) {
      if (process.env.NODE_ENV !== "production" && process.env.DEMO_MODE === "true") {
        req.player = { platform_user_id: "demo-user", username: "Demo Player", balance: 10000 };
        return next();
      }
      return res.status(401).json({ error: "Открой приложение через KorGram Mini App." });
    }
    if (!pool) return res.status(503).json({ error: "База данных пока не подключена." });
    await pool.query(
      "INSERT INTO players(platform_user_id, username) VALUES($1,$2) ON CONFLICT(platform_user_id) DO UPDATE SET username=EXCLUDED.username",
      [identity.id, identity.username]
    );
    const { rows } = await pool.query("SELECT platform_user_id, username, balance FROM players WHERE platform_user_id=$1", [identity.id]);
    req.player = rows[0];
    return next();
  } catch (error) { next(error); }
}

function multiplier(mineCount, safePicks) {
  let value = 1;
  for (let i=0;i<safePicks;i++) value *= (25-i)/(25-mineCount-i);
  return Math.floor(value * 0.97 * 100) / 100;
}

app.get("/api/health", (_req,res) => res.json({ ok:true, database:!!pool }));
app.get("/api/me", getPlayer, (req,res) => res.json({ username:req.player.username, balance:Number(req.player.balance), currency:"🪙" }));

app.post("/api/mines/start", getPlayer, async (req,res,next) => {
  const client = await pool.connect();
  try {
    const stake = Number(req.body.stake);
    const mineCount = Number(req.body.mineCount);
    if (!Number.isSafeInteger(stake) || stake < 1 || stake > 1000 || !Number.isInteger(mineCount) || mineCount < 1 || mineCount > 5)
      return res.status(400).json({ error:"Ставка: 1–1000 монет, количество мин: 1–5." });
    await client.query("BEGIN");
    const player = await client.query("SELECT balance FROM players WHERE platform_user_id=$1 FOR UPDATE", [req.player.platform_user_id]);
    if (Number(player.rows[0].balance) < stake) {
      await client.query("ROLLBACK");
      return res.status(400).json({ error:"Недостаточно виртуальных монет." });
    }
    const active = await client.query("SELECT id FROM mines_rounds WHERE platform_user_id=$1 AND status='active'", [req.player.platform_user_id]);
    if (active.rowCount) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error:"Сначала заверши текущий раунд." });
    }
    const cells = Array.from({length:25},(_,i)=>i);
    for(let i=cells.length-1;i>0;i--){const j=crypto.randomInt(i+1);[cells[i],cells[j]]=[cells[j],cells[i]];}
    const roundId = crypto.randomUUID();
    await client.query("UPDATE players SET balance=balance-$1 WHERE platform_user_id=$2",[stake,req.player.platform_user_id]);
    await client.query(
      "INSERT INTO mines_rounds(id,platform_user_id,stake,mine_count,mines,status) VALUES($1,$2,$3,$4,$5,'active')",
      [roundId,req.player.platform_user_id,stake,mineCount,JSON.stringify(cells.slice(0,mineCount))]
    );
    const updated = await client.query("SELECT balance FROM players WHERE platform_user_id=$1",[req.player.platform_user_id]);
    await client.query("COMMIT");
    res.json({roundId,balance:Number(updated.rows[0].balance),state:{opened:[],mineCount,stake,multiplier:1}});
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    if (error.code === "23505") return res.status(409).json({error:"У тебя уже есть активный раунд."});
    next(error);
  } finally { client.release(); }
});

app.post("/api/mines/reveal", getPlayer, async (req,res,next) => {
  const client = await pool.connect();
  try {
    const { roundId } = req.body;
    const cell = Number(req.body.cell);
    if (typeof roundId !== "string" || !Number.isInteger(cell) || cell < 0 || cell > 24)
      return res.status(400).json({error:"Некорректная клетка."});
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT * FROM mines_rounds WHERE id=$1 AND platform_user_id=$2 FOR UPDATE",
      [roundId,req.player.platform_user_id]
    );
    if (!found.rowCount || found.rows[0].status !== "active") {
      await client.query("ROLLBACK");
      return res.status(404).json({error:"Активный раунд не найден."});
    }
    const round = found.rows[0], opened = round.opened;
    if (opened.includes(cell)) {
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Эта клетка уже открыта."});
    }
    if (round.mines.includes(cell)) {
      await client.query("UPDATE mines_rounds SET status='lost',finished_at=NOW() WHERE id=$1",[roundId]);
      await client.query("COMMIT");
      return res.json({hitMine:true,opened:[...opened,cell],status:"lost",payout:0,balance:Number(req.player.balance)});
    }
    const nextOpened = [...opened,cell];
    const factor = multiplier(round.mine_count,nextOpened.length);
    await client.query("UPDATE mines_rounds SET opened=$1 WHERE id=$2",[JSON.stringify(nextOpened),roundId]);
    await client.query("COMMIT");
    res.json({hitMine:false,opened:nextOpened,status:"active",multiplier:factor,potentialPayout:Math.floor(Number(round.stake)*factor)});
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    next(error);
  } finally { client.release(); }
});

app.post("/api/mines/cashout", getPlayer, async (req,res,next) => {
  const client = await pool.connect();
  try {
    const {roundId} = req.body;
    if (typeof roundId !== "string") return res.status(400).json({error:"Некорректный раунд."});
    await client.query("BEGIN");
    const found = await client.query(
      "SELECT * FROM mines_rounds WHERE id=$1 AND platform_user_id=$2 FOR UPDATE",
      [roundId,req.player.platform_user_id]
    );
    if (!found.rowCount || found.rows[0].status !== "active" || !found.rows[0].opened.length) {
      await client.query("ROLLBACK");
      return res.status(409).json({error:"Нельзя забрать выигрыш в этом раунде."});
    }
    const round = found.rows[0];
    const payout = Math.floor(Number(round.stake)*multiplier(round.mine_count,round.opened.length));
    await client.query("UPDATE mines_rounds SET status='cashed_out',payout=$1,finished_at=NOW() WHERE id=$2",[payout,roundId]);
    const updated = await client.query("UPDATE players SET balance=balance+$1 WHERE platform_user_id=$2 RETURNING balance",[payout,req.player.platform_user_id]);
    await client.query("COMMIT");
    res.json({payout,balance:Number(updated.rows[0].balance),status:"cashed_out"});
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    next(error);
  } finally { client.release(); }
});


app.post("/api/upgrade/try", getPlayer, async (req,res,next) => {
  const stake = Number(req.body.stake);
  const target = Number(req.body.targetMultiplier);
  if (!Number.isSafeInteger(stake) || stake < 1 || stake > 1000 ||
      !Number.isFinite(target) || target < 1.2 || target > 10 || Math.round(target*100)!==target*100) {
    return res.status(400).json({error:"Ставка: 1–1000 монет. Множитель: от 1.20 до 10.00."});
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const player = await client.query("SELECT balance FROM players WHERE platform_user_id=$1 FOR UPDATE",[req.player.platform_user_id]);
    if (!player.rowCount || Number(player.rows[0].balance) < stake) {
      await client.query("ROLLBACK");
      return res.status(400).json({error:"Недостаточно виртуальных монет."});
    }
    const chance = Math.min(0.95,0.97/target);
    const success = crypto.randomInt(0,1000000) < Math.floor(chance*1000000);
    const payout = success ? Math.floor(stake*target) : 0;
    await client.query("UPDATE players SET balance=balance-$1+$2 WHERE platform_user_id=$3",
      [stake,payout,req.player.platform_user_id]);
    const id=crypto.randomUUID();
    await client.query(
      "INSERT INTO upgrade_attempts(id,platform_user_id,stake,target_multiplier,win_chance,success,payout) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [id,req.player.platform_user_id,stake,target,chance,success,payout]
    );
    const updated=await client.query("SELECT balance FROM players WHERE platform_user_id=$1",[req.player.platform_user_id]);
    await client.query("COMMIT");
    res.json({attemptId:id,success,stake,targetMultiplier:target,winChance:Number((chance*100).toFixed(2)),payout,balance:Number(updated.rows[0].balance)});
  } catch(error) {
    await client.query("ROLLBACK").catch(()=>{});
    next(error);
  } finally { client.release(); }
});

app.get("/api/upgrade/history", getPlayer, async (req,res,next) => {
  try {
    const {rows}=await pool.query(
      "SELECT stake,target_multiplier,win_chance,success,payout,created_at FROM upgrade_attempts WHERE platform_user_id=$1 ORDER BY created_at DESC LIMIT 10",
      [req.player.platform_user_id]
    );
    res.json({attempts:rows.map(r=>({...r,targetMultiplier:Number(r.target_multiplier),winChance:Number(r.win_chance)*100,payout:Number(r.payout),stake:Number(r.stake)}))});
  } catch(error) { next(error); }
});

app.use((err,_req,res,_next) => {
  console.error(err);
  res.status(500).json({error:"Внутренняя ошибка сервера."});
});

app.get("/",(_req,res)=>res.status(200).send("KorGram Casino Telegram bot is running."));
const port = Number(process.env.PORT || 3000);
initDb().then(() => app.listen(port,"0.0.0.0",()=>{ console.log(`KorGram Casino listening on ${port}`); startTelegramBot(); }))
  .catch(error=>{console.error("Database initialization failed",error);process.exit(1);});
