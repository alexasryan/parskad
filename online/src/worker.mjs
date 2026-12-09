// Fixed, documented public court-data provider; never calls KAD's internal search.
const SEARCH_API = "https://parser-api.com/parser/arbitr_api/search";
const KAD = "https://kad.arbitr.ru";
const TZ = "Europe/Moscow";
const TAGS = {
  "АС города Москвы": ["А40", "Москва"],
  "АС Московской области": ["А41", "Московская область"],
  "АС Санкт-Петербурга и Ленинградской области": ["А56", "Санкт-Петербург и Ленинградская область"],
  "АС Свердловской области": ["А60", "Свердловская область"],
  "АС Краснодарского края": ["А32", "Краснодарский край"],
  "АС Республики Татарстан": ["А65", "Татарстан"],
  "АС Новосибирской области": ["А45", "Новосибирская область"],
  "АС Ростовской области": ["А53", "Ростовская область"],
  "АС Самарской области": ["А55", "Самарская область"],
  "АС Нижегородской области": ["А43", "Нижегородская область"],
};
const CASE_KINDS = { A:"Административное", B:"Банкротное", G:"Гражданское", А:"Административное", Б:"Банкротное", Г:"Гражданское" };
const MOSCOW = "АС города Москвы";
const OWNER_MIN_LENGTH = 32;
const INTERVAL = 15;
const FETCH_TIMEOUT = 10000;
const encoder = new TextEncoder();
const dayFmt = new Intl.DateTimeFormat("sv-SE",{timeZone:TZ,year:"numeric",month:"2-digit",day:"2-digit"});
class Fault extends Error {
  constructor(status,code,message) { super(message); this.status=status;this.code=code; }
}
const fault = (status,code,message)=>new Fault(status,code,message);
const own = (o,k)=>Object.hasOwn(o,k);
const utcDay = (t=Date.now())=>dayFmt.format(new Date(t));
const validIso = d => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().slice(0,10)===d;
function parseNum(v) {
  const match=String(v??"").normalize("NFKC").trim().match(/^[AА](\d{2,3})\s*[-–—]\s*(\d{1,10})\s*\/\s*(\d{4})$/iu);
  return match? "А"+match[1]+"-"+match[2]+"/"+match[3]:null;
}
function makeCase(x,params) {
  const n=parseNum(x?.CaseNumber);
  const d=String(x?.StartDate??"").slice(0,10);
  const prefix=n?.split("-",1)[0];
  const [expected,region]=TAGS[params.court];
  if(!n||!validIso(d)||d<params.date_from||d>params.date_to||prefix!==expected) return null;
  let category=CASE_KINDS[String(x?.CaseType??"").toUpperCase()]||"Не указана";
  return {number:n,registration_date:d,region,region_code:prefix,category,
    url:KAD+"/Card?number="+encodeURIComponent(n)};
}
function filter(v,now=Date.now()) {
  if(!v || typeof v!=="object" || Array.isArray(v)) throw fault(400,"bad_query","Ожидались параметры поиска.");
  const clean=k=>typeof v[k]==="string"?v[k].normalize("NFKC").trim():"";
  const court=clean("court")||MOSCOW, category=clean("category");
  if(!own(TAGS,court)) throw fault(400,"bad_court","Выбери суд из списка.");
  if(!["","A","B","G"].includes(category)) throw fault(400,"bad_category","Неизвестная категория дела.");
  const date_to=clean("date_to")||utcDay(now);
  if(!validIso(date_to)||date_to>utcDay(now)) throw fault(400,"bad_dates","Дата окончания не может быть позже сегодня.");
  const date_from=clean("date_from")||new Date(Date.parse(date_to)-6*86400000).toISOString().slice(0,10);
  if(!validIso(date_from)||date_from>date_to||Date.parse(date_to)-Date.parse(date_from)>30*86400000) {
    throw fault(400,"bad_dates","Укажи диапазон не более 31 дня; начало не позже конца.");
  }
  const subject=clean("subject"), role=clean("role")||"Any";
  if(subject.length>120||/[\u0000-\u001f\u007f]/u.test(subject)) throw fault(400,"bad_subject","Введи название или ИНН участника (до 120 символов).");
  if(!["Any","Plaintiff","Respondent","Third","Other"].includes(role)) throw fault(400,"bad_role","Неизвестная роль участника.");
  if(role!=="Any"&&!subject) throw fault(400,"missing_subject","Введи название или ИНН участника для поиска по роли.");
  const page=v.page===undefined?1:v.page;
  if(!Number.isInteger(page)||page<1||page>10000) throw fault(400,"bad_page","Неверный номер страницы.");
  return {court,category,date_from,date_to,subject,role,page};
}
function envLimit(env) {
  const n=Number(env.KAD_MONTHLY_REQUEST_LIMIT);
  return Number.isInteger(n)&&n>=1&&n<=250000? n:0;
}
const isConfigured=env=>Boolean(env.DB && envLimit(env) && String(env.PARSER_API_KEY||"").trim() && String(env.OWNER_TOKEN||"").length>=OWNER_MIN_LENGTH);
const monitoring=env=>env.MONITOR_ENABLED==="1";
function requireSource(env) {
  if(!isConfigured(env)) throw fault(503,"not_configured","Сервер пока не подключён к источнику дел.");
}
async function auth(req,env) {
  if(typeof env.OWNER_TOKEN!=="string"||env.OWNER_TOKEN.length<OWNER_MIN_LENGTH) throw fault(503,"not_configured","Для онлайн-поиска не настроен доступ.");
  const cand=req.headers.get("Authorization");
  if(!cand?.startsWith("Bearer ")||cand.length>260) throw fault(401,"not_authorized","Нужен код доступа к ПарсКАД.");
  const [a,b]=await Promise.all([cand.slice(7),env.OWNER_TOKEN].map(s=>crypto.subtle.digest("SHA-256",encoder.encode(s)).then(r=>new Uint8Array(r))));
  let diff=0; for(let i=0;i<a.length;i++)diff|=a[i]^b[i];
  if(diff)throw fault(401,"not_authorized","Код доступа к ПарсКАД не подходит.");
}
function json(data,status=200,origin) {
  const headers=new Headers({"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","Vary":"Origin","X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer"});
  if(origin)headers.set("Access-Control-Allow-Origin",origin);
  return new Response(JSON.stringify(data),{status,headers});
}
async function body(req) {
  const len=Number(req.headers.get("content-length")||"0");
  if(len>4096||!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")||!req.body)
    throw fault(400,"bad_body","Запрос должен содержать JSON не более 4 КБ.");
  const reader=req.body.getReader(), chunks=[];
  let size=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.length;
      if(size>4096){await reader.cancel();throw fault(400,"bad_body","Запрос не должен превышать 4 КБ.");}
      chunks.push(value);
    }
    const buf=new Uint8Array(size);let offset=0;
    for(const chunk of chunks){buf.set(chunk,offset);offset+=chunk.length;}
    return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(buf));
  }catch(e){if(e instanceof Fault)throw e;throw fault(400,"bad_body","Не удалось прочитать параметры поиска.");}
}
async function reserve(env, now) {
  const month=utcDay(now).slice(0,7);
  const limit=envLimit(env);
  const r=await env.DB.prepare("INSERT INTO quotas(month,used) VALUES (?,1) ON CONFLICT(month) DO UPDATE SET used=used+1 WHERE used<? RETURNING used").bind(month,limit).first();
  if(!r)throw fault(429,"monthly_limit","Достигнут заданный месячный лимит запросов.");
}
async function provider(env,params,now=Date.now(),fetcher=fetch) {
  requireSource(env);await reserve(env,now);
  const u=new URL(SEARCH_API);
  const q={key:env.PARSER_API_KEY,Court:params.court,DateFrom:params.date_from,DateTo:params.date_to,page:String(params.page)};
  if(params.category)q.CaseType=params.category;
  if(params.subject){q.Inn=params.subject;q.InnType=params.role;}
  u.search=new URLSearchParams(q);
  let response;
  try {response=await fetcher(u,{headers:{Accept:"application/json"},redirect:"error",signal:AbortSignal.timeout(FETCH_TIMEOUT)});}
  catch{throw fault(502,"source_unreachable","Источник дел не ответил.");}
  if(!response.ok) {
    if([401,403].includes(response.status))throw fault(502,"source_credentials","Источник отклонил подключение. Проверь его ключ или тариф.");
    if(response.status===429)throw fault(503,"source_limited","Источник ограничил запросы. Проверь его тариф.");
    throw fault(502,"source_failure","Источник дел вернул ошибку.");
  }
  let result;
  try{result=await response.json();}catch{throw fault(502,"source_format","Источник вернул неожиданный формат.");}
  const pageCount=Number(result?.PagesCount);
  if(!result||Number(result.Success)!==1||!Array.isArray(result.Cases)||!Number.isInteger(pageCount)||pageCount<0||pageCount>10000) {
    throw fault(502,"source_format","Источник не подтвердил выдачу. Проверь ключ или доступ.");
  }
  const cases=[...new Map(result.Cases.map(c=>makeCase(c,params)).filter(Boolean).map(c=>[c.number,c])).values()];
  if(result.Cases.length&&!cases.length)throw fault(502,"source_scope","Источник вернул строки вне выбранного суда или периода.");
  return {cases,page:params.page,pages:Math.max(1,pageCount),checked_at:new Date().toISOString()};
}
const bounded=(n,min,max,fallback)=>Number.isInteger(n)&&n>=min&&n<=max?n:fallback;
function tgConfig(env) {
  const token=String(env.TELEGRAM_BOT_TOKEN||"");
  const chat=String(env.TELEGRAM_CHAT_ID||"");
  if(!token&&!chat)return null;
  if(!/^\d{5,20}:[A-Za-z0-9_-]{20,100}$/.test(token)||!/^\d{5,18}$/.test(chat))
    throw fault(503,"telegram_config","Для Telegram нужны токен и ID подтверждённого личного чата.");
  return {token,chat};
}
async function sendPending(env,court,t,fetcher) {
  if(!t)return;
  const {results}=await env.DB.prepare("SELECT number,registration_date,url FROM seen WHERE court=? AND delivered=0 ORDER BY registration_date,number LIMIT 12").bind(court).all();
  if(!results.length)return;
  const text="Новые дела: "+court+"\n\n"+results.map(x=>x.number+" · "+x.registration_date+"\n"+x.url).join("\n\n");
  try{
    const response=await fetcher("https://api.telegram.org/bot"+t.token+"/sendMessage",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({chat_id:t.chat,text,link_preview_options:{is_disabled:true}}),redirect:"error",signal:AbortSignal.timeout(FETCH_TIMEOUT)});
    const data=await response.json();
    if(!response.ok||data.ok!==true||String(data.result?.chat?.id)!==t.chat||data.result?.chat?.type!=="private")throw Error();
  }catch{throw fault(502,"telegram_failure","Telegram не подтвердил уведомление.");}
  await env.DB.batch(results.map(x=>env.DB.prepare("UPDATE seen SET delivered=1 WHERE court=? AND number=?").bind(court,x.number)));
}
async function monitor(env,now=Date.now(),fetcher=fetch) {
  if(!monitoring(env)||!isConfigured(env))return;
  const court=String(env.MONITOR_COURT||MOSCOW);
  if(!own(TAGS,court))return;
  const attempt=new Date(now).toISOString(), lease=crypto.randomUUID();
  const claimed=await env.DB.prepare("UPDATE monitor SET lease=?, lease_expires=?, last_attempt=?, state='running' WHERE id=1 AND lease_expires<? RETURNING last_success,court,start_day").bind(lease,now+14*60*1000,attempt,now).first();
  if(!claimed)return;
  const today=utcDay(now), yesterday=utcDay(now-86400000);
  const from=claimed.start_day&&claimed.court===court&&claimed.start_day<today?yesterday:today;
  const params=filter({court,date_from:from,date_to:today},now);
  const cap=bounded(Number(env.MONITOR_MAX_PAGES),1,24,18);
  let outcome="ok", newCount=0, success=null;
  try{
    const toggle=tgConfig(env);
    const first=await provider(env,params,now,fetcher);
    if(first.pages>cap)throw fault(503,"partial_pages","Лимита страниц недостаточно для полной выдачи. Порог не сдвинут.");
    const seen=new Map(first.cases.map(x=>[x.number,x]));
    for(let i=2;i<=first.pages;i++){
      const data=await provider(env,{...params,page:i},now,fetcher);
      if(!data.cases.length || data.pages!==first.pages)throw fault(503,"partial_pages","Выдача изменилась во время считывания. Порог не сдвинут.");
      for(const row of data.cases)seen.set(row.number,row);
    }
    const baseline=!claimed.last_success||claimed.court!==court;
    const cases=Array.from(seen.values());
    const delivered=baseline||!toggle?1:0;
    for(let i=0;i<cases.length;i+=75){
      const params=JSON.stringify(cases.slice(i,i+75));
      const created=await env.DB.prepare("INSERT OR IGNORE INTO seen(court,number,registration_date,category,url,delivered) SELECT ?,json_extract(value,'$.number'),json_extract(value,'$.registration_date'),json_extract(value,'$.category'),json_extract(value,'$.url'),? FROM json_each(?)").bind(court,delivered,params).run();
      newCount+=baseline?0:(created.meta?.changes||0);
    }
    success=attempt;
    // Keep minimal metadata for recent cases, not participant data or full documents.
    await env.DB.prepare("DELETE FROM seen WHERE registration_date<? AND delivered=1").bind(utcDay(now-7*86400000)).run();
    await sendPending(env,court,toggle,fetcher);
  }catch(e){outcome=e instanceof Fault?e.code:"internal_error";}
  finally {
    await env.DB.prepare("UPDATE monitor SET lease=NULL,lease_expires=0,state=?,new_cases=?,last_success=COALESCE(?,last_success),court=CASE WHEN ? IS NULL THEN court ELSE ? END,start_day=CASE WHEN ? IS NULL THEN start_day ELSE ? END WHERE id=1 AND lease=?").bind(outcome,newCount,success,success,court,success,today,lease).run();
  }
}
async function status(env,now=Date.now()) {
  const configured=isConfigured(env), due=monitoring(env);
  const s=env.DB?await env.DB.prepare("SELECT state,last_attempt,last_success,new_cases,court FROM monitor WHERE id=1").first():null;
  const q=env.DB?await env.DB.prepare("SELECT used FROM quotas WHERE month=?").bind(utcDay(now).slice(0,7)).first():null;
  return {configured,monitor:{state:!configured?"not_configured":!due?"disabled":s?.state||"idle",
    last_attempt:s?.last_attempt||null,last_success:s?.last_success||null,new_cases:s?.new_cases||0,
    court:s?.court||env.MONITOR_COURT||MOSCOW,interval_minutes:INTERVAL},quota:{used:q?.used||0,limit:envLimit(env)}};
}
async function handler(request,env) {
  const allow=env.CORS_ORIGIN||"https://alexasryan.github.io";
  const origin=request.headers.get("Origin");
  if(origin&&origin!==allow)return json({error:"Домен не разрешён.",code:"origin_denied"},403);
  if(request.method==="OPTIONS")return new Response(null,{status:204,headers:{
    "Access-Control-Allow-Origin":allow,"Access-Control-Allow-Methods":"GET,POST,OPTIONS",
    "Access-Control-Allow-Headers":"Authorization,Content-Type",Vary:"Origin",
    "Access-Control-Max-Age":"600","Cache-Control":"no-store"}});
  const route=new URL(request.url).pathname;
  try{
    if(!["/api/status","/api/search"].includes(route))return json({error:"Страница не найдена.",code:"not_found"},404,origin);
    await auth(request,env);
    if(route==="/api/status"&&request.method==="GET")return json(await status(env),200,origin);
    if(route==="/api/search"&&request.method==="POST")return json(await provider(env,filter(await body(request))),200,origin);
    return json({error:"Метод не поддерживается.",code:"method_not_allowed"},405,origin);
  }catch(e){
    return e instanceof Fault?json({error:e.message,code:e.code},e.status,origin):
      json({error:"Не удалось выполнить запрос. Попробуй позже.",code:"internal_error"},500,origin);
  }
}
export { filter, makeCase, provider, monitor, status, utcDay };
export default {
  fetch:handler,
  scheduled(_event,env,ctx){ctx.waitUntil(monitor(env,Date.now()));}
};
