"use strict";
const origin = "https://kad.arbitr.ru";
const real = {number:"А40-404707/2026",registration_date:"2026-11-16",prefix:"А40",category:"Не указана",url:origin+"/Card?number=%D0%9040-404707%2F2026",plaintiff:"",defendant:""};
const regionNames = {
  "А01":"Адыгея","А02":"Алтай","А03":"Алтайский край","А04":"Амурская область","А05":"Архангельская область","А06":"Астраханская область","А07":"Башкортостан","А08":"Белгородская область","А09":"Брянская область","А10":"Бурятия","А11":"Владимирская область","А12":"Волгоградская область","А13":"Вологодская область","А14":"Воронежская область","А15":"Дагестан","А16":"Еврейская АО","А17":"Ивановская область","А18":"Ингушетия","А19":"Иркутская область","А20":"Кабардино-Балкария","А21":"Калининградская область","А22":"Калмыкия","А23":"Калужская область","А24":"Камчатский край","А25":"Карачаево-Черкесия","А26":"Карелия","А27":"Кемеровская область","А28":"Кировская область","А29":"Коми","А31":"Костромская область","А32":"Краснодарский край","А33":"Красноярский край","А34":"Курганская область","А35":"Курская область","А36":"Липецкая область","А37":"Магаданская область","А38":"Марий Эл","А39":"Мордовия","А40":"Москва","А41":"Московская область","А42":"Мурманская область","А43":"Нижегородская область","А44":"Новгородская область","А45":"Новосибирская область","А46":"Омская область","А47":"Оренбургская область","А48":"Орловская область","А49":"Пензенская область","А50":"Пермский край","А50П":"Пермский край (судебное присутствие)","А51":"Приморский край","А52":"Псковская область","А53":"Ростовская область","А54":"Рязанская область","А55":"Самарская область","А56":"Санкт-Петербург и Ленинградская область","А57":"Саратовская область","А58":"Саха (Якутия)","А59":"Сахалинская область","А60":"Свердловская область","А61":"Северная Осетия — Алания","А62":"Смоленская область","А63":"Ставропольский край","А64":"Тамбовская область","А65":"Татарстан","А66":"Тверская область","А67":"Томская область","А68":"Тульская область","А69":"Тыва","А70":"Тюменская область","А71":"Удмуртия","А72":"Ульяновская область","А73":"Хабаровский край","А74":"Хакасия","А75":"Ханты-Мансийский АО — Югра","А76":"Челябинская область","А77":"Чечня","А78":"Забайкальский край","А79":"Чувашия","А80":"Чукотский АО","А81":"Ямало-Ненецкий АО","А82":"Ярославская область","А83":"Республика Крым","А84":"Севастополь"
};
// Судебные индексы: приложение № 1 к Инструкции по делопроизводству в арбитражных судах.
// Неизвестные индексы отображаются по коду без догадок о регионе.
const $ = id => document.getElementById(id);
const state = {cases:[], current:[], duplicates:0, seen:0, sources:0, warnings:[], example:false, run:0};
const clean = v => String(v ?? "").normalize("NFKC").replace(/\s+/gu," ").trim();
const number = v => {
  const match=clean(v).match(/^[АA](\d{1,3}[ПP]?)\s*[-–—]\s*(\d{1,10})\s*\/\s*(\d{4})$/iu);
  return match ? "А"+match[1].toUpperCase().replace(/P/u,"П")+"-"+match[2]+"/"+match[3] : null;
};
function cardUrl(href,n){
  try{
    const u=new URL(href,origin+"/");
    if (u.hostname!=="kad.arbitr.ru" || !["http:","https:"].includes(u.protocol) || u.port || u.username || u.password) return null;
    const guid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
    const idOK=x=>guid.test(x)&&x!=="00000000-0000-0000-0000-000000000000";
    const path=u.pathname.split("/").filter(Boolean);
    if(path[0]?.toLowerCase()!=="card")return null;
    if(path.length===2&&idOK(path[1]))return origin+"/Card/"+path[1].toLowerCase();
    if(path.length!==1)return null;
    const args=Array.from(u.searchParams.entries());
    const ns=args.filter(a=>a[0].toLowerCase()==="number").map(a=>a[1]);
    const ids=args.filter(a=>a[0].toLowerCase()==="caseid").map(a=>a[1]);
    if(ns.length===1 && !ids.length && number(ns[0])===n && n)return origin+"/Card?number="+encodeURIComponent(n);
    if(ids.length===1 && !ns.length && idOK(ids[0]))return origin+"/Card/"+ids[0].toLowerCase();
  } catch{}
  return null;
}
function dates(t){
  const found=new Set();
  for(const [,d,m,y,y2,m2,d2] of clean(t).matchAll(/(?<!\d)(?:(\d{2})\.(\d{2})\.(\d{4})|(\d{4})-(\d{2})-(\d{2}))(?!\d)/gu)){
    const iso=[y||y2,m||m2,d||d2].join("-");
    const valid=new Date(iso+"T00:00:00Z");
    if(!Number.isNaN(+valid) && valid.toISOString().slice(0,10)===iso) found.add(iso);
  }
  return found.size===1?[...found][0]:null;
}
function category(row){
  const text=Array.from(row.querySelectorAll("[title],[aria-label],[alt]")).map(e=>[e.getAttribute("title"),e.getAttribute("aria-label"),e.getAttribute("alt")].join(" ")).join(" ");
  const categories=[["Административное",/административн(?:ое|ые)/iu],["Гражданское",/гражданск(?:ое|ие)/iu],["Банкротное",/банкротн(?:ое|ые)|банкротство/iu]].filter(([,re])=>re.test(text));
  return categories.length===1?categories[0][0]:"Не указана";
}
function participants(row,kind){
  const selectors=kind==="plaintiff"?".plaintiff,.plaintiffs,.b-case-plaintiff,.b-case-plaintiffs,[data-role=plaintiff]":
    ".respondent,.respondents,.defendant,.defendants,.b-case-respondent,.b-case-respondents,[data-role=defendant],[data-role=respondent]";
  const explicit=row.querySelector(selectors);
  const cells=Array.from(row.cells);
  const headers=Array.from(row.closest("table")?.querySelectorAll("th")||[]);
  const i=headers.findIndex(x=>kind==="plaintiff"?/истец|истцы|заявител/iu.test(x.textContent):/ответчик/iu.test(x.textContent));
  const cell=explicit||(i>=0?cells[i]:cells.length===5?cells[kind==="plaintiff"?3:4]:null);
  if(!cell)return "";
  const visible=clean(cell.textContent);
  const inAttrs=Array.from(cell.querySelectorAll("[title],[data-inn],[data-ogrn]")).map(e=>[
    e.getAttribute("title"),e.getAttribute("data-inn"),e.getAttribute("data-ogrn")].filter(Boolean).join(" ")).join(" ");
  return clean(visible+" "+inAttrs).slice(0,24000).toLocaleLowerCase("ru");
}
function parseHtml(html){
  // Template content lives in an inert document. It is never attached to the live page.
  const element=document.createElement("template");
  element.innerHTML=html;
  const root=element.content;
  root.querySelectorAll("script,style,svg,noscript,template,object,iframe,embed,link,meta").forEach(e=>e.remove());
  if(root.querySelector("[id='captcha-form'],.captcha-container,#cf-challenge-running") ||
     /подтвердите,? что вы не робот|verify (?:that )?you are human|access denied/iu.test((root.textContent||"").slice(0,4000))){
    throw Error("вместо выдачи сохранена страница проверки доступа");
  }
  const results=[];
  let seen=0, skipped=0;
  for(const row of root.querySelectorAll("tr")){
    for(const a of row.querySelectorAll("a[href]")){
      const n=number(a.textContent);
      if(!n)continue;
      seen++;
      const url=cardUrl(a.getAttribute("href"),n);
      const date=dates(a.closest("td")?.textContent)||dates(row.querySelector(".b-case-date,.case-date,.b-case-num-date")?.textContent)||dates(row.textContent);
      if(!url || !date){skipped++;continue;}
      results.push({number:n,registration_date:date,prefix:n.split("-")[0],url,category:category(row),
        plaintiff:participants(row,"plaintiff"),defendant:participants(row,"defendant")});
    }
  }
  const zero=root.querySelector("#documentsTotalCount")?.getAttribute("value")==="0";
  if(!seen && !zero)throw Error("не найдена таблица дел; сохрани страницу после поиска");
  return {results,seen,skipped};
}
const regionLabel=v=>regionNames[v]||"Код "+v;
function formatDate(iso){return iso.split("-").reverse().join(".");}
function resetFilters(){ for(const id of ["region","category","from","to","subject","role","query"])$(id).value=""; }
function fillRegions(){
  const previous=$("region").value;
  $("region").replaceChildren(new Option("Все загруженные",""));
  const regions=[...new Set(state.cases.map(c=>c.prefix))].sort((a,b)=>regionLabel(a).localeCompare(regionLabel(b),"ru",{numeric:true}));
  for(const code of regions)$("region").append(new Option(regionNames[code]?regionLabel(code)+" · "+code:regionLabel(code),code));
  if(regions.includes(previous))$("region").value=previous;
}
async function ingest(files){
  const run=++state.run;
  if(files.length>60){$("file-status").textContent="Слишком много файлов. За один раз можно выбрать до 60.";return;}
  if(!files.length)return;
  $("file-status").textContent="Читаю файлы…";
  const loaded=new Map(), conflict=new Set(), warnings=[];
  let seen=0, duplicates=0, sources=0;
  for(const file of files){
    try{
      if(!/\.html?$/iu.test(file.name))throw Error("нужен HTML, а не MHTML или PDF");
      if(file.size>16777216)throw Error("файл больше 16 МиБ");
      const bytes=await file.arrayBuffer();
      const chunk=new TextDecoder().decode(bytes.slice(0,8192));
      const declared=chunk.match(/charset\s*=\s*['"]?([a-z0-9_-]+)/iu)?.[1];
      let html;
      const signature=new Uint8Array(bytes,0,Math.min(2,bytes.byteLength));
      const bom=signature[0]===255 && signature[1]===254?"utf-16le":signature[0]===254 && signature[1]===255?"utf-16be":null;
      try{html=new TextDecoder(bom||declared||"utf-8",{fatal:true}).decode(bytes);}
      catch(e){if(bom||declared)throw e; html=new TextDecoder("windows-1251").decode(bytes);}
      if(run!==state.run)return;
      const r=parseHtml(html); seen+=r.seen;sources++;
      if(r.skipped)warnings.push(file.name+": строк с неполной датой или ссылкой: "+r.skipped+".");
      for(const c of r.results){
        if(conflict.has(c.number)){duplicates++;continue;}
        const old=loaded.get(c.number);
        if(!old){loaded.set(c.number,c);continue;}
        duplicates++;
        // The same case may appear as a verified by-number URL and a canonical UUID.
        const byNumber=x=>x.url.includes("?number=");
        if(old.registration_date!==c.registration_date || (old.url!==c.url && !byNumber(old) && !byNumber(c))){
          loaded.delete(c.number);conflict.add(c.number);
          warnings.push(c.number+": в файлах разные даты или карточки. Строка исключена.");
          continue;
        }
        loaded.set(c.number,{...old,url:byNumber(old)?c.url:old.url,
          category:old.category==="Не указана"?c.category:old.category,
          plaintiff:clean(old.plaintiff+" "+c.plaintiff).slice(0,24000),
          defendant:clean(old.defendant+" "+c.defendant).slice(0,24000)});
      }
    } catch(e){warnings.push(file.name+": "+(e.message||"ошибка чтения")+".");}
  }
  if(run!==state.run)return;
  Object.assign(state,{cases:[...loaded.values()],seen,duplicates,sources,warnings,example:false});
  $("file-status").textContent="Файлов обработано: "+sources+" из "+files.length+".";
  fillRegions();render();
}
function rowText(tr,text,label){
  const td=document.createElement("td");
  td.textContent=text;
  td.dataset.label=label;
  tr.append(td);return td;
}
function render(){
  const f=$("from").value,t=$("to").value,region=$("region").value,cat=$("category").value,role=$("role").value;
  const q=clean($("query").value).toUpperCase().replace(/^A/u,"А");
  const who=clean($("subject").value).toLocaleLowerCase("ru");
  const invalid=!!(f&&t&&f>t);
  state.current=invalid?[]:state.cases.filter(c=>(!f||c.registration_date>=f)&&(!t||c.registration_date<=t)&&
     (!region||c.prefix===region)&&(!cat||c.category===cat)&&(!q||c.number.includes(q))&&
     (!who||(role!=="defendant"&&c.plaintiff.includes(who))||(role!=="plaintiff"&&c.defendant.includes(who)))).sort((a,b)=>
       b.registration_date.localeCompare(a.registration_date)||b.number.localeCompare(a.number,"ru",{numeric:true}));
  $("total").textContent=state.seen;$("unique").textContent=state.cases.length;
  $("visible").textContent=state.current.length;$("duplicates").textContent=state.duplicates;
  $("notice").textContent=invalid?"Дата «с» должна быть не позже даты «по».":
      state.example?"Одна контрольная строка с настоящей карточкой КАД, не полная выгрузка. Дата в примере — по Rusprofile.":
      state.sources?(state.current.length?"Показаны данные только из загруженных файлов. Полнота выдачи не проверяется.":
      "Нет дел по выбранным фильтрам."):
      state.warnings.length?"Не удалось обработать выбранные файлы.":
      "Загрузи выдачу или открой пример. Внутри примера одно реальное дело.";
  $("warnings").replaceChildren(...state.warnings.slice(0,40).map(x=>{
    const li=document.createElement("li");li.textContent=x;return li;
  }));
  $("warnings").hidden=!state.warnings.length;
  $("from").setAttribute("aria-invalid",String(invalid));$("to").setAttribute("aria-invalid",String(invalid));
  const frag=document.createDocumentFragment();
  for(const c of state.current.slice(0,2000)){
    const tr=document.createElement("tr");
    rowText(tr,c.number,"Номер");rowText(tr,formatDate(c.registration_date),"Дата");rowText(tr,regionLabel(c.prefix),"Регион");rowText(tr,c.category,"Категория");
    const cell=rowText(tr,"","Карточка");
    const a=document.createElement("a");
    a.href=c.url;a.target="_blank";a.rel="noopener noreferrer";a.textContent="Открыть КАД";
    a.setAttribute("aria-label","Открыть дело "+c.number+" в КАД (новая вкладка)");
    cell.append(a);frag.append(tr);
  }
  $("rows").replaceChildren(frag);
  if(state.current.length>2000)$("notice").textContent+=" В таблице первые 2000 строк; в выгрузке — все совпадения.";
  $("table-wrap").hidden=!state.current.length;
  $("csv").disabled=$("json").disabled=!state.current.length;
}
function download(format){
  if(!state.current.length)return;
  const data=state.current.map(c=>({number:c.number,registration_date:c.registration_date,
    region:regionLabel(c.prefix),region_code:c.prefix,category:c.category,url:c.url}));
  const keys=Object.keys(data[0]);
  const enc=x=>'"'+String(x??"").replaceAll('"','""')+'"';
  const csv="\ufeff"+[keys.join(";"),...data.map(row=>keys.map(k=>enc(row[k])).join(";"))].join("\r\n")+"\r\n";
  const body=format==="csv"?csv:JSON.stringify({scope:state.example?"Контрольный пример":"Переданные файлы",cases:data},null,2)+"\n";
  const url=URL.createObjectURL(new Blob([body],{type:format==="csv"?"text/csv;charset=utf-8":"application/json"}));
  const a=document.createElement("a");
  a.href=url;a.download="parskad-"+(state.example?"example":"results")+"."+format;
  document.body.append(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),2000);
}
$("files").addEventListener("change",e=>{const files=Array.from(e.target.files);e.target.value="";void ingest(files);});
for(const evt of ["dragover","dragleave","drop"])$("drop").addEventListener(evt,e=>{
  e.preventDefault();$("drop").classList.toggle("dragging",evt==="dragover");
  if(evt==="drop")void ingest(Array.from(e.dataTransfer?.files||[]));
});
for(const id of ["region","category","from","to","subject","role","query"]){
  $(id).addEventListener("input",render);$(id).addEventListener("change",render);
}
$("sample").addEventListener("click",()=>{
  resetFilters();Object.assign(state,{cases:[real],seen:1,duplicates:0,warnings:[],sources:0,example:true,run:state.run+1});
  fillRegions();render();$("file-status").textContent="Открыт пример: одно реальное дело А40.";
});
$("reset").addEventListener("click",()=>{
  resetFilters();Object.assign(state,{cases:[],seen:0,duplicates:0,warnings:[],sources:0,example:false,run:state.run+1});
  fillRegions();render();$("file-status").textContent="Файлы не выбраны";
});
$("csv").addEventListener("click",()=>download("csv"));$("json").addEventListener("click",()=>download("json"));
render();
