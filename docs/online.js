"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const knownErrors = {
    unauthorized:"Ключ доступа не принят.",
    invalid_token:"Ключ доступа не принят.",
    forbidden:"Доступ к серверу не разрешён.",
    rate_limit:"Достигнут лимит запросов. Попробуй позже.",
    quota_exceeded:"Достигнут лимит запросов к источнику.",
    provider_unavailable:"Источник дел сейчас недоступен.",
    not_configured:"На сервере не настроен источник дел."
  };
  const host=/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,2}workers\.dev$/u;
  const nPattern=/^[АA][0-9]{1,3}[ПP]?-[0-9]{1,10}\/[0-9]{4}$/iu;
  let conn=null, generation=0, searchAbort=null, statusAbort=null;
  let result=[], filter=null, page=1, pages=1;
  const bounded=(x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;
  const text=(x,max=150)=>typeof x==="string"?x.replace(/[\u0000-\u001f]/g," ").trim().slice(0,max):"";
  function endpoint(v){
    let u;
    try{u=new URL(String(v).trim());}catch{throw Error("Укажи HTTPS-адрес Worker на workers.dev.");}
    if(u.protocol!=="https:"||!host.test(u.hostname)||u.username||u.password||u.port||
       u.search||u.hash||u.pathname!=="/") throw Error("Укажи HTTPS-адрес Worker на workers.dev без пути и параметров.");
    return u.origin;
  }
  function cleanCase(record){
    if(!record || typeof record!=="object")return null;
    const n=text(record.number,32);
    if(!nPattern.test(n))return null;
    const normalized=n.toUpperCase().replace(/^A/u,"А").replace(/([0-9])P-/u,"$1П-");
    let url;
    try {
      // Shared validator emits safe canonical KAD URLs; it never fetches remotely.
      url=cardUrl(record.url,normalized);
    } catch { return null; }
    if(!url)return null;
    const categoryMap={A:"Административное",G:"Гражданское",B:"Банкротное","А":"Административное","Г":"Гражданское","Б":"Банкротное"};
    const cat=text(record.category,64);
    const d=text(record.registration_date,10);
    return {number:normalized,registration_date:/^\d{4}-\d{2}-\d{2}$/u.test(d)?d:"",region:text(record.region,96),
      region_code:text(record.region_code,12),category:categoryMap[cat]||cat,url};
  }
  function when(v){
    if(typeof v!=="string"||!v)return "—";
    const date=new Date(v);
    if(!Number.isFinite(date.valueOf()))return "—";
    return new Intl.DateTimeFormat("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"}).format(date)+" МСК";
  }
  async function request(configuration,path,method,signal,body){
    const target=new URL(path,configuration.base);
    if(target.origin!==configuration.base)throw Error("Некорректный адрес запроса.");
    const headers={Accept:"application/json",Authorization:"Bearer "+configuration.token};
    if(body)headers["Content-Type"]="application/json";
    let res;
    try{
      res=await fetch(target,{method,headers,credentials:"omit",redirect:"error",cache:"no-store",
        referrerPolicy:"no-referrer",signal,...(body?{body:JSON.stringify(body)}:{})});
    } catch(e) {
      if(e.name==="AbortError")throw e;
      throw Error("Нет связи с сервером. Проверь адрес и разрешённый домен сайта.");
    }
    let data;
    try{data=await res.json();}catch{throw Error("Сервер не вернул данные ожидаемого формата.");}
    if(!res.ok){
      const code=String(data?.code||"").toLowerCase();
      const reason=Object.hasOwn(knownErrors,code)?knownErrors[code]:null;
      throw Error(reason||({401:"Ключ доступа не принят.",403:"Доступ к серверу не разрешён.",
        429:"Достигнут лимит запросов. Попробуй позже.",400:"Сервер не принял условия поиска."}[res.status]||
        "Запрос не выполнен (HTTP "+res.status+")."));
    }
    return data;
  }
  function applyConnection(active){
    $("connection-badge").textContent=active?"Подключён":"Не подключён";
    $("disconnect").disabled=!active;
    $("monitor-refresh").disabled=!active;
  }
  function drawMonitor(data=null){
    const m=data?.monitor||{}, quota=data?.quota||{};
    const state=text(m.state,40).toLowerCase();
    const interval=bounded(m.interval_minutes,1,10080)?m.interval_minutes:null;
    const active=["active","scheduled","idle","running","ready","enabled","ok"].includes(state);
    const failures={partial_pages:"Проверка охватила не все страницы",monthly_limit:"Достигнут месячный лимит источника",
      source_credentials:"Источник не принял ключ сервера",source_limited:"Источник ограничил запросы",
      source_unreachable:"Источник недоступен",source_format:"Источник вернул неожиданные данные",
      source_scope:"Источник вернул дела вне фильтра",source_failure:"Ошибка источника",
      telegram_config:"Telegram не настроен",telegram_failure:"Уведомление Telegram не подтверждено",internal_error:"Внутренняя ошибка сервера"};
    const attempted=when(m.last_attempt), succeeded=when(m.last_success);
    $("monitor-state").textContent=!conn?"Сервер не подключён":!data?"Статус сервера пока не получен":
      data.configured===false||state==="not_configured"?"Мониторинг не настроен":Object.hasOwn(failures,state)?failures[state]:active&&interval?"Запланировано на сервере · каждые "+interval+" мин":
      state==="error"?"Последняя проверка завершилась ошибкой":state==="paused"?"Мониторинг приостановлен":
      ["disabled","off","inactive"].includes(state)?"Мониторинг выключен":"Состояние мониторинга не подтверждено";
    const court=text(m.court,100);
    $("monitor-scope").textContent=court?"Суд мониторинга: "+court+". Фильтры ручного поиска его не меняют.":
      "У мониторинга отдельные фильтры на сервере. Настройки поиска не меняют расписание.";
    $("monitor-attempt").textContent=attempted;$("monitor-success").textContent=succeeded;
    $("monitor-new").textContent=attempted!=="—"&&bounded(m.new_cases,0,10000000)?m.new_cases:"—";
    $("monitor-quota").textContent=bounded(quota.used,0,1e9)&&bounded(quota.limit,1,1e9)?quota.used+" / "+quota.limit:"—";
  }
  async function refresh(){
    if(!conn)return;
    const current=conn, stamp=generation;
    statusAbort?.abort();statusAbort=new AbortController();
    const controller=statusAbort;
    const timer=setTimeout(()=>controller.abort(),15000);
    $("monitor-refresh").disabled=true;
    try{
      const data=await request(current,"/api/status","GET",controller.signal);
      if(stamp===generation&&conn===current){drawMonitor(data);$("connect-status").textContent="Подключение активно.";}
    }catch(e){if(stamp===generation&&conn===current){drawMonitor();$("monitor-state").textContent=e.name==="AbortError"?"Сервер не ответил вовремя.":e.message;}}
    finally{clearTimeout(timer);if(stamp===generation&&conn===current)$("monitor-refresh").disabled=false;}
  }
  $("connect-form").addEventListener("submit",async e=>{
    e.preventDefault();
    let base,token;
    try{
      base=endpoint($("endpoint").value);
      token=$("access-token").value.trim();
      if(!token||!/^[!-~]{1,512}$/u.test(token))throw Error("Введи непустой ключ без пробелов.");
    }catch(err){$("connect-status").textContent=err.message;return;}
    const configuration={base,token};
    $("access-token").value="";
    const stamp=++generation;
    statusAbort?.abort();searchAbort?.abort();
    statusAbort=new AbortController();
    const controller=statusAbort;
    const timer=setTimeout(()=>controller.abort(),15000);
    conn=null;applyConnection(false);drawMonitor();resetResults();
    $("connect").disabled=true;$("online-submit").disabled=true;
    $("connect-status").textContent="Проверяю подключение…";
    try{
      const data=await request(configuration,"/api/status","GET",controller.signal);
      if(stamp!==generation)return;
      if(!data||typeof data!=="object"||!Object.hasOwn(data,"configured"))throw Error("Адрес доступен, но это не сервер ПарсКАД.");
      conn=configuration;applyConnection(true);drawMonitor(data);
      $("connect-status").textContent="Подключение активно. Ключ хранится только до обновления страницы.";
      $("online-status").textContent="Сервер подключён. Выбери условия и нажми «Поиск».";
    }catch(err){
      if(stamp!==generation)return;
      $("connect-status").textContent=err.name==="AbortError"?"Сервер не ответил вовремя.":err.message;
      $("online-status").textContent="Онлайн-поиск не подключён.";
    }finally{clearTimeout(timer);if(stamp===generation){$("connect").disabled=false;$("online-submit").disabled=false;}}
  });
  $("disconnect").addEventListener("click",()=>{
    ++generation;conn=null;statusAbort?.abort();searchAbort?.abort();
    applyConnection(false);drawMonitor();resetResults();
    $("online-submit").disabled=false;
    $("connect-status").textContent="Подключение сброшено. Ключ удалён из памяти страницы.";
    $("online-status").textContent="Онлайн-поиск не подключён.";
  });
  $("monitor-refresh").addEventListener("click",()=>void refresh());
  function resetResults(){
    result=[];filter=null;page=pages=1;
    $("online-results").hidden=true;$("online-rows").replaceChildren();
    $("online-csv").disabled=$("online-json").disabled=true;
  }
  function normalizeFilters(){
    const from=$("online-from").value;
    const to=$("online-to").value;
    const invalid=!!(from&&to&&from>to);
    $("online-from").setAttribute("aria-invalid",String(invalid));
    $("online-to").setAttribute("aria-invalid",String(invalid));
    if(invalid)throw Error("Дата «с» должна быть не позже даты «по».");
    const subject=$("online-subject").value.trim(),role=$("online-role").value;
    if(!subject&&role!=="Any")throw Error("Укажи участника или выбери любую роль.");
    return {court:$("online-court").value,category:$("online-category").value,date_from:from,date_to:to,
      subject,role};
  }
  function cell(tr,value,label){
    const td=document.createElement("td");
    td.textContent=value;td.dataset.label=label;tr.append(td);return td;
  }
  function showResults(data){
    if(!Array.isArray(data?.cases)||!bounded(data.page,1,100000)||!bounded(data.pages,0,100000)||
       data.page>Math.max(data.pages,1))throw Error("Сервер вернул неполные данные о выдаче.");
    result=data.cases.slice(0,2000).map(cleanCase).filter(Boolean);
    const unique=new Map(result.map(x=>[x.number,x]));result=[...unique.values()];
    page=data.page;
    pages=Math.max(data.pages,1);
    $("online-results").hidden=false;
    const stamp=when(data.checked_at);
    $("online-checked").textContent=(result.length?"На этой странице: "+result.length+".":"Нет дел по выбранным фильтрам.")+
      (stamp!=="—"?" Проверено "+stamp+".":"");
    $("online-table").hidden=!result.length;
    $("online-pagination").hidden=pages===1;
    $("online-page").textContent="Стр. "+page+" из "+pages;
    $("online-prev").disabled=page===1;$("online-next").disabled=page===pages;
    $("online-csv").disabled=$("online-json").disabled=!result.length;
    $("online-rows").replaceChildren(...result.map(x=>{
      const tr=document.createElement("tr");
      cell(tr,x.number,"Номер");cell(tr,x.registration_date?x.registration_date.split("-").reverse().join("."):"—","Дата");
      cell(tr,x.region||x.region_code||"—","Регион");cell(tr,x.category||"Не указана","Категория");
      const td=cell(tr,"","Карточка"),a=document.createElement("a");
      a.href=x.url;a.target="_blank";a.rel="noopener noreferrer";a.textContent="Открыть КАД";td.append(a);
      return tr;
    }));
  }
  async function search(target){
    if(!conn||!filter)return;
    const stamp=generation,connection=conn;
    searchAbort?.abort();searchAbort=new AbortController();
    const controller=searchAbort, timer=setTimeout(()=>controller.abort(),25000);
    $("online-submit").disabled=true;$("online-prev").disabled=$("online-next").disabled=true;
    $("online-status").textContent="Ищу дела…";
    try{
      const data=await request(connection,"/api/search","POST",controller.signal,{...filter,page:target});
      if(stamp!==generation||controller.signal.aborted)return;
      showResults(data);$("online-status").textContent="Поиск завершён.";
    }catch(e){if(stamp===generation)$("online-status").textContent=e.name==="AbortError"?"Сервер не ответил вовремя.":e.message;}
    finally{clearTimeout(timer);if(stamp===generation){$("online-submit").disabled=false;
      $("online-prev").disabled=page===1;$("online-next").disabled=page===pages;}}
  }
  $("search-form").addEventListener("submit",e=>{
    e.preventDefault();
    if(!conn){$("connection").open=true;$("endpoint").focus();$("online-status").textContent="Онлайн-поиск не подключён. Укажи адрес сервера и ключ доступа.";return;}
    let selected;
    try{selected=normalizeFilters();}catch(err){$("online-status").textContent=err.message;return;}
    resetResults();filter=selected;void search(1);
  });
  $("search-form").addEventListener("reset",()=>{
    searchAbort?.abort();resetResults();
    $("online-from").removeAttribute("aria-invalid");$("online-to").removeAttribute("aria-invalid");
    $("online-status").textContent=conn?"Фильтры сброшены.":"Онлайн-поиск не подключён.";
  });
  $("online-prev").addEventListener("click",()=>{if(page>1)void search(page-1);});
  $("online-next").addEventListener("click",()=>{if(page<pages)void search(page+1);});
  function download(ext){
    if(!result.length)return;
    const fields=["number","registration_date","region","region_code","category","url"];
    const safe=v=>/^[\s]*[=+@-]/u.test(v)?"'"+v:v;
    const enc=v=>'"'+safe(v).replaceAll('"','""')+'"';
    const value=ext==="csv"?"\ufeff"+[fields.join(";"),...result.map(x=>fields.map(k=>enc(x[k])).join(";"))].join("\r\n")+"\r\n":
      JSON.stringify({source:"online",page,pages,cases:result},null,2)+"\n";
    const blob=new Blob([value],{type:ext==="csv"?"text/csv;charset=utf-8":"application/json"});
    const url=URL.createObjectURL(blob), a=document.createElement("a");
    a.href=url;a.download="parskad-online-"+page+"."+ext;
    document.body.append(a);a.click();a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
  }
  $("online-csv").addEventListener("click",()=>download("csv"));
  $("online-json").addEventListener("click",()=>download("json"));
})();
