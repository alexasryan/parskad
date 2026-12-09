import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker,{filter,makeCase,provider,monitor,status,utcDay} from '../src/worker.mjs';

const NOW=Date.parse('2026-12-09T15:00:00Z');
const ORIGIN='https://alexasryan.github.io';
const COURT='АС города Москвы';
const TOKEN='test-access-0123456789-abcdefghijk90321';
function connect(){
  const raw=new DatabaseSync(':memory:');
  raw.exec(readFileSync(new URL('../schema.sql',import.meta.url), 'utf8'));
  const prepare=(sql)=>{
    const statement=raw.prepare(sql);
    const bind=(...args)=>({
      async first(){return statement.get(...args)??null;},
      async run(){return {meta:{changes:Number(statement.run(...args).changes)}};},
      async all(){return {results:statement.all(...args)};}
    });
    return {bind, ...bind()};
  };
  return {raw,prepare,async batch(queries){return Promise.all(queries.map(x=>x.run()));}};
}
const env=(extra={})=>({DB:connect(),PARSER_API_KEY:'test-source-key',OWNER_TOKEN:TOKEN,
    KAD_MONTHLY_REQUEST_LIMIT:'100',CORS_ORIGIN:ORIGIN,MONITOR_ENABLED:'1',...extra});
const row=(n,date='2026-12-09',kind='Г')=>({CaseNumber:'А40-'+n+'/2026',Court:COURT,StartDate:date,CaseType:kind,Plaintiffs:[{Name:'Не выводить',INN:'00000000'}]});
const response=(rows,pages=1)=>Response.json({Success:1,Cases:rows,PagesCount:pages});
function req(path,options={}){return new Request('https://unit-test.workers.dev'+path,options);}
const headers={Origin:ORIGIN,Authorization:'Bearer '+TOKEN,'Content-Type':'application/json'};

test('Московское время и валидация всех фильтров',()=>{
  assert.equal(utcDay(Date.parse('2026-12-09T21:15:00Z')),'2026-12-10');
  const q=filter({},NOW);assert.equal(q.date_from,'2026-12-03');assert.equal(q.date_to,'2026-12-09');
  assert.throws(()=>filter({date_from:'2026-11-30',date_to:'2026-11-01'},NOW),/диапазон/);
  assert.throws(()=>filter({date_to:'2026-12-10'},NOW),/позже/);
  assert.throws(()=>filter({date_to:'2026-11-31'},NOW));
  assert.throws(()=>filter({role:'Respondent'},NOW),/участника/);
  assert.throws(()=>filter({court:'https://example.test/secret'},NOW),/суд/);
  assert.throws(()=>filter({page:'1'},NOW),/номер страницы/);
});
test('Документированные параметры источника, фильтр суда и отсутствие данных сторон в ответе',async()=>{
  const E=env(), q=filter({court:COURT,category:'G',date_from:'2026-12-09',date_to:'2026-12-09',subject:'Тест & ИНН',role:'Respondent',page:2},NOW);
  const a=await provider(E,q,NOW,async (u,o)=>{
    assert.equal(u.origin,'https://parser-api.com');assert.equal(u.pathname,'/parser/arbitr_api/search');
    assert.equal(o.redirect,'error');
    assert.equal(u.searchParams.get('Court'),COURT);
    assert.equal(u.searchParams.get('Inn'),'Тест & ИНН');
    assert.equal(u.searchParams.get('InnType'),'Respondent');
    assert.equal(u.searchParams.get('CaseType'),'G');
    assert.equal(u.searchParams.get('page'),'2');
    return response([row(10),{...row(110),CaseNumber:'А41-110/2026'},row(11,'2026-12-01')],4);
  });
  assert.equal(a.pages,4);assert.equal(a.page,2);assert.equal(a.cases.length,1);
  assert.equal(a.cases[0].number,'А40-10/2026');
  assert.equal(a.cases[0].url,'https://kad.arbitr.ru/Card?number=%D0%9040-10%2F2026');
  assert.doesNotMatch(JSON.stringify(a),/Не выводить|00000000|test-source-key/);
  assert.equal((await status(E,NOW)).quota.used,1);
});
test('Лимит расходуется на запрос, второй запрос не уходит при исчерпании',async()=>{
  const E=env({KAD_MONTHLY_REQUEST_LIMIT:'1'}),q=filter({},NOW);let calls=0;
  const f=async()=>{calls++;return response([]);};
  await provider(E,q,NOW,f);
  await assert.rejects(provider(E,q,NOW,f),e=>e.code==='monthly_limit');
  assert.equal(calls,1);
});
test('HTTP: приватный код, CORS и нечитаемый формат',async()=>{
  const E=env();
  const pre=await worker.fetch(req('/api/search',{method:'OPTIONS',headers:{Origin:ORIGIN}}),E);
  assert.equal(pre.status,204);assert.equal(pre.headers.get('Access-Control-Allow-Origin'),ORIGIN);
  const alien=await worker.fetch(req('/api/status',{headers:{...headers,Origin:'https://somewhere.invalid'}}),E);
  assert.equal(alien.status,403);assert.equal(alien.headers.get('Access-Control-Allow-Origin'),null);
  const unauth=await worker.fetch(req('/api/status',{headers:{Origin:ORIGIN}}),E);
  assert.equal(unauth.status,401);
  const ok=await worker.fetch(req('/api/status',{headers}),E);
  assert.equal(ok.status,200);assert.equal(ok.headers.get('Cache-Control'),'no-store');
  assert.equal((await ok.json()).monitor.interval_minutes,15);
  const invalid=await worker.fetch(req('/api/search',{method:'POST',headers,body:'{'}),E);
  assert.equal(invalid.status,400);
});
test('Монитор: первая выборка без рассылки; далее новые дела и отсутствие дублей',async()=>{
  const E=env({TELEGRAM_BOT_TOKEN:'123456789:mock-token-abcdefgh0123456789',TELEGRAM_CHAT_ID:'123456789'});
  let rows=[row(10)], msgs=[];
  const f=async(u,o)=>{const a=new URL(u);
    if(a.host==='parser-api.com') return response(rows);
    assert.equal(a.host,'api.telegram.org');
    const sent=JSON.parse(o.body); assert.equal(sent.chat_id,'123456789'); msgs.push(sent.text);
    return Response.json({ok:true,result:{chat:{id:123456789,type:'private'}}});
  };
  await monitor(E,NOW,f);assert.equal(msgs.length,0);
  assert.equal((await status(E,NOW)).monitor.state,'ok');
  rows=[row(10),row(11)];
  await monitor(E,NOW+900000,f);assert.equal(msgs.length,1);assert.match(msgs[0],/А40-11\/2026/);assert.doesNotMatch(msgs[0],/А40-10/);
  const stat=await status(E,NOW+900000);assert.equal(stat.monitor.new_cases,1);
  await monitor(E,NOW+1800000,f);assert.equal(msgs.length,1);
});
test('Монитор не помечает неполную выборку обработанной',async()=>{
  const E=env({MONITOR_MAX_PAGES:'1'});
  await monitor(E,NOW,async()=>response([row(10)],2));
  const result=await status(E,NOW);
  assert.equal(result.monitor.state,'partial_pages');
  assert.equal(result.monitor.last_success,null);
  assert.equal(E.DB.raw.prepare('SELECT count(*) n FROM seen').get().n,0);
});
test('Нет ключа: поиск не показывает поддельную выдачу, таймер не расходует запросы',async()=>{
  const E=env({PARSER_API_KEY:''});
  let calls=0;
  await monitor(E,NOW,async()=>{calls++;return response([]);});
  assert.equal(calls,0);
  const ans=await worker.fetch(req('/api/search',{method:'POST',headers,body:'{}'}),E);
  assert.equal(ans.status,503);assert.equal((await ans.json()).code,'not_configured');
  assert.equal((await status(E,NOW)).configured,false);
});

test('HTTP POST /api/search использует API и возвращает подтверждённую страницу',async()=>{
  const E=env(), old=globalThis.fetch;
  globalThis.fetch=async (u,o)=>{
    assert.equal(new URL(u).searchParams.get('Court'),COURT);
    assert.equal(new URL(u).searchParams.get('CaseType'),'G');
    assert.equal(o.redirect,'error');
    return response([row(22,'2025-11-14')],3);
  };
  try {
    const ans=await worker.fetch(req('/api/search',{method:'POST',headers,
      body:JSON.stringify({court:COURT,date_from:'2025-11-14',date_to:'2025-11-14',category:'G',page:2})}),E);
    assert.equal(ans.status,200);
    const d=await ans.json();assert.equal(d.page,2);assert.equal(d.pages,3);
    assert.equal(d.cases[0].number,'А40-22/2026');
    assert.equal(ans.headers.get('Access-Control-Allow-Origin'),ORIGIN);
  } finally {globalThis.fetch=old;}
});
