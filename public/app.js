const tg = window.Telegram?.WebApp;
if (tg) { tg.ready(); tg.expand(); }
const initData = tg?.initData || "";
const $ = (id) => document.getElementById(id);
let balance = 10000, activeGame = "mines", activeRound = null, currentStake = 0;
const gameInfo = {
 mines:["💣","Мины","Открывай клетки и избегай мин."],
 cases:["🎁","Кейсы","Каталог кейсов будет подключён следующим этапом."],
 upgrade:["⚡","Апгрейд","Рискни виртуальными монетами: выбери множитель и попробуй улучшить ставку."],
 plinko:["🔮","Плинко","Демо-механика будет подключена следующим этапом."],
 blackjack:["🃏","Блэкджек","Карточная игра будет подключена следующим этапом."],
 dice:["🎲","Dice","Игра в кости будет подключена следующим этапом."]
};
function showBalance(v){balance=v;$("balance").textContent=Number(v).toLocaleString("ru-RU");}
async function api(url,body){
 const r=await fetch(url,{method:body?"POST":"GET",headers:{"Content-Type":"application/json","X-KorGram-Init-Data":initData},body:body?JSON.stringify(body):undefined});
 const d=await r.json();if(!r.ok)throw new Error(d.error||"Ошибка запроса");return d;
}
async function loadProfile(){try{const me=await api("/api/me");showBalance(me.balance);$("playerName").textContent=me.username;$("profileName").textContent=me.username;}catch{$("playerName").textContent="Открой через KorGram";}}
function resetBoard(){const board=$("minesBoard");board.innerHTML="";board.hidden=true;$("cashout").hidden=true;}
function renderBoard(opened=[],mine=null){
 const board=$("minesBoard");board.hidden=false;board.innerHTML="";
 for(let i=0;i<25;i++){
  const b=document.createElement("button");b.className="mine-cell";b.type="button";
  if(opened.includes(i)){b.classList.add("safe");b.textContent=mine===i?"💣":"💎";}
  else {b.textContent="";b.disabled=!activeRound;}
  b.addEventListener("click",()=>reveal(i));board.appendChild(b);
 }
}
function openGame(game){
 activeGame=game;const info=gameInfo[game]||gameInfo.mines;
 $("modalIcon").textContent=info[0];$("modalTitle").textContent=info[1];$("modalDescription").textContent=info[2];
 $("mineCount").parentElement.style.display=game==="mines"?"block":"none";
 $("upgradeTargetField").hidden=game!=="upgrade";$("upgradeHistory").hidden=game!=="upgrade";
 $("stake").disabled=false;$("mineCount").disabled=false;$("startGame").hidden=false;
 $("startGame").disabled=!(game==="mines"||game==="upgrade");
 $("startGame").textContent=game==="upgrade"?"Попробовать апгрейд":"Начать раунд";
 $("upgradeChance").textContent="Шанс успеха: "+(97/Number($("upgradeTarget").value)).toFixed(2)+"%";
 $("stake").value=100;$("gameNotice").textContent=game==="mines"?"Только виртуальные монеты.":"Этот раздел появится в следующем обновлении.";
 if(game==="upgrade")loadUpgradeHistory();
 resetBoard();$("modal").classList.add("open");if(tg)tg.BackButton.show();
}
document.querySelectorAll("[data-game]").forEach(el=>el.addEventListener("click",()=>openGame(el.dataset.game)));
$("closeModal").addEventListener("click",()=>{$("modal").classList.remove("open");if(tg)tg.BackButton.hide();});
if(tg)tg.BackButton.onClick(()=>{$("modal").classList.remove("open");tg.BackButton.hide();});
$("profileBtn").addEventListener("click",()=>{openGame("mines");$("gameNotice").textContent="Профиль: "+$("profileName").textContent+" · "+balance.toLocaleString("ru-RU")+" виртуальных монет";});
$("navProfile").addEventListener("click",()=>$("profileName").scrollIntoView({behavior:"smooth",block:"center"}));
$("upgradeTarget").addEventListener("change",()=>{$("upgradeChance").textContent="Шанс успеха: "+(97/Number($("upgradeTarget").value)).toFixed(2)+"%";});
async function loadUpgradeHistory(){
 try{const d=await api("/api/upgrade/history");$("upgradeHistory").innerHTML="<b>Последние попытки</b>"+(d.attempts.length?d.attempts.map(x=>'<div class="history-row"><span>Ставка '+x.stake+' · ×'+x.targetMultiplier.toFixed(2)+'</span><strong class="'+(x.success?"won":"lost")+'">'+(x.success?"+"+x.payout:"−"+x.stake)+'</strong></div>').join(""):'<p class="muted">Попыток пока нет.</p>');}
 catch(e){$("upgradeHistory").textContent=e.message;}
}
async function tryUpgrade(){
 const stake=Number($("stake").value),targetMultiplier=Number($("upgradeTarget").value);
 if(!Number.isInteger(stake)||stake<1||stake>1000){$("gameNotice").textContent="Ставка должна быть от 1 до 1000.";return;}
 if(stake>balance){$("gameNotice").textContent="Недостаточно виртуальных монет.";return;}
 $("startGame").disabled=true;
 try{
  const d=await api("/api/upgrade/try",{stake,targetMultiplier});showBalance(d.balance);
  $("gameNotice").textContent=d.success?"🎉 Успех! Выигрыш: "+d.payout+" монет.":"Неудача. Ставка "+d.stake+" монет потеряна.";
  await loadUpgradeHistory();
 }catch(e){$("gameNotice").textContent=e.message;}
 finally{$("startGame").disabled=false;}
}
$("startGame").addEventListener("click",async()=>{
 if(activeGame==="upgrade"){await tryUpgrade();return;}
 const stake=Number($("stake").value),mineCount=Number($("mineCount").value);
 if(!Number.isInteger(stake)||stake<1||stake>1000){$("gameNotice").textContent="Ставка должна быть от 1 до 1000.";return;}
 if(stake>balance){$("gameNotice").textContent="Недостаточно виртуальных монет.";return;}
 $("startGame").disabled=true;
 try{
  const d=await api("/api/mines/start",{stake,mineCount});activeRound=d.roundId;currentStake=stake;showBalance(d.balance);
  $("stake").disabled=true;$("mineCount").disabled=true;$("startGame").hidden=true;
  renderBoard();$("gameNotice").textContent="Раунд начат. Выбирай безопасные клетки.";
 }catch(e){$("gameNotice").textContent=e.message;$("startGame").disabled=false;}
});
async function reveal(cell){
 if(!activeRound)return;
 document.querySelectorAll(".mine-cell").forEach(b=>b.disabled=true);
 try{
  const d=await api("/api/mines/reveal",{roundId:activeRound,cell});
  renderBoard(d.opened,d.hitMine?cell:null);
  if(d.hitMine){activeRound=null;$("cashout").hidden=true;$("gameNotice").textContent="💥 Мина! Раунд завершён. Попробуй ещё раз." ;finishRound();}
  else{$("cashout").hidden=false;$("gameNotice").textContent="Безопасно! Множитель ×"+d.multiplier+" · Забрать: "+d.potentialPayout+" 🪙";document.querySelectorAll(".mine-cell").forEach((b,i)=>{if(!d.opened.includes(i))b.disabled=false;});}
 }catch(e){$("gameNotice").textContent=e.message;document.querySelectorAll(".mine-cell").forEach((b,i)=>{if(!document.querySelectorAll(".mine-cell")[i].classList.contains("safe"))b.disabled=false;});}
}
function finishRound(){ $("stake").disabled=false;$("mineCount").disabled=false;$("startGame").hidden=false;$("startGame").disabled=false; }
$("cashout").addEventListener("click",async()=>{
 if(!activeRound)return;$("cashout").disabled=true;
 try{const d=await api("/api/mines/cashout",{roundId:activeRound});showBalance(d.balance);$("gameNotice").textContent="Забрано "+d.payout+" виртуальных монет.";activeRound=null;finishRound();$("cashout").hidden=true;document.querySelectorAll(".mine-cell").forEach(b=>b.disabled=true);}
 catch(e){$("gameNotice").textContent=e.message;}
 finally{$("cashout").disabled=false;}
});
loadProfile();
