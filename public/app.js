const tg = window.Telegram?.WebApp;
if (tg) { tg.ready(); tg.expand(); }
const initData = tg?.initData || "";
const $ = (id) => document.getElementById(id);
let balance = 10000;
let activeGame = "mines";
const gameInfo = {
  mines:["💣","Мины","Открывай клетки и избегай мин."],
  cases:["🎁","Кейсы","Каталог кейсов будет подключён следующим этапом."],
  upgrade:["⚡","Апгрейд","Механика улучшения будет подключена следующим этапом."],
  plinko:["🔮","Плинко","Демо-механика будет подключена следующим этапом."],
  blackjack:["🃏","Блэкджек","Карточная игра будет подключена следующим этапом."],
  dice:["🎲","Dice","Игра в кости будет подключена следующим этапом."]
};
function showBalance(value){ balance=value; $("balance").textContent=Number(value).toLocaleString("ru-RU"); }
async function api(url, body) {
  const response = await fetch(url,{method:body?"POST":"GET",headers:{"Content-Type":"application/json","X-KorGram-Init-Data":initData},body:body?JSON.stringify(body):undefined});
  const data=await response.json(); if(!response.ok) throw new Error(data.error||"Ошибка запроса"); return data;
}
async function loadProfile(){
  try { const me=await api("/api/me"); showBalance(me.balance); $("playerName").textContent=me.username; $("profileName").textContent=me.username; }
  catch { $("playerName").textContent="Демо-предпросмотр интерфейса"; }
}
function openGame(game){
  activeGame=game; const info=gameInfo[game]||gameInfo.mines;
  $("modalIcon").textContent=info[0]; $("modalTitle").textContent=info[1]; $("modalDescription").textContent=info[2];
  $("mineCount").parentElement.style.display=game==="mines"?"block":"none";
  $("stake").value=100; $("gameNotice").textContent=game==="mines"?"Выбери параметры и начни виртуальный раунд.":"Этот раздел появится в следующем обновлении.";
  $("startGame").disabled=game!=="mines"; $("startGame").textContent=game==="mines"?"Начать демо-раунд":"Скоро";
  $("modal").classList.add("open"); if(tg) tg.BackButton.show();
}
document.querySelectorAll("[data-game]").forEach(el=>el.addEventListener("click",()=>openGame(el.dataset.game)));
$("closeModal").addEventListener("click",()=>{$("modal").classList.remove("open");if(tg)tg.BackButton.hide();});
if(tg) tg.BackButton.onClick(()=>{$("modal").classList.remove("open");tg.BackButton.hide();});
$("profileBtn").addEventListener("click",()=>{$("gameNotice").textContent="Профиль: "+$("profileName").textContent+" · "+balance.toLocaleString("ru-RU")+" виртуальных монет";openGame("mines");});
$("navProfile").addEventListener("click",()=>$("profileName").scrollIntoView({behavior:"smooth",block:"center"}));
$("startGame").addEventListener("click",async()=>{
  const stake=Number($("stake").value), mineCount=Number($("mineCount").value);
  if(!Number.isInteger(stake)||stake<1||stake>1000){$("gameNotice").textContent="Ставка должна быть от 1 до 1000.";return;}
  if(stake>balance){$("gameNotice").textContent="Недостаточно виртуальных монет.";return;}
  $("startGame").disabled=true;
  try {
    const result=await api("/api/mines/start",{stake,mineCount});
    showBalance(result.balance);
    $("gameNotice").textContent="Раунд создан. Игровое поле и серверная логика открытия клеток — следующий этап. Ставка списана только в демо-режиме.";
  } catch(error) { $("gameNotice").textContent=error.message; }
  finally {$("startGame").disabled=false;}
});
loadProfile();
