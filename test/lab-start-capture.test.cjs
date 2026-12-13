'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {runInNewContext}=require('node:vm');
const source=readFileSync(join(__dirname,'../index.html'),'utf8');
const code=source.slice(source.indexOf('  let playCounter;'),source.indexOf('  function startCountdown('))
 .replace('import(/* @vite-ignore */ url)','loadFixture(url)');
const start=Date.parse('2026-12-09T14:59:59Z');
const id='11111111-1111-4111-8111-111111111111';
const same='chameleonjp-lab:play-start:v1:'+id;
const tick=()=>new Promise(r=>setImmediate(r));
function harness({storage,loadFixture,origin='https://chameleonjp-lab.github.io',online=true,playerName='',guestId='unchanged-guest',timers=null}){
 const listen=new Map(),ctx={Date:{now:()=>start},location:{origin},navigator:{onLine:online},
  window:{
   addEventListener:(k,f)=>listen.set(k,f),
   ...(timers&&{setTimeout(fn,ms){const id=Symbol();timers.set(id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id)}),
  },document:{addEventListener(){},visibilityState:'visible'},
  crypto:{randomUUID:()=>id},localStorage:storage,loadFixture,performance:{now:()=>10},renderBoard(){},
  setPhase(){},sound:{},tick(){},requestAnimationFrame:f=>{if(f!==ctx.tick)f();return 1;},
  state:{playId:7,playerName},el:{retireBtn:{}},guestCounter:{record:()=>{ctx.guestCalls++;return guestId;}},
  currentClientVersion:()=>1,guestCalls:0};
 runInNewContext(code+'\nthis.begin=beginPlaying;',ctx);
 return {ctx,listen};
}
function memory(){
 const rows=new Map();
 return {rows,get length(){return rows.size;},key:i=>[...rows.keys()][i]??null,
  getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,v)};
}
function supported(write){
 Object.defineProperty(write,'batchOnlyProtocol',{value:1});
 return {recordPlayStart:write};
}
test('a first failed module import never loses the asynchronously relayed start',async()=>{
 const disk=memory(),calls=[];let failed=true;
 const h=harness({storage:disk,loadFixture:async()=>{
  if(failed){failed=false;throw Error('offline asset');}
  return supported((slug,{id,startedAt,legacyOwned})=>{calls.push([slug,id,startedAt,legacyOwned]);return true;});
 }});
 h.ctx.begin(7);
 assert.deepEqual(JSON.parse(disk.getItem(same)),{id,slug:'ironarabe',time:start});
 await tick();
 assert.equal(calls.length,0);
 h.listen.get('pageshow')({persisted:true});
 await tick();
 assert.deepEqual(calls,[['ironarabe',id,start,true]]);
 assert.equal(h.ctx.guestCalls,1);
});
test('a cold reopen loads the old shared journal even without a new play',async()=>{
 const disk=memory();
 const writer=harness({storage:disk,online:false,loadFixture:async()=>assert.fail('offline')});
 writer.ctx.begin(7);
 assert.deepEqual(JSON.parse(disk.getItem(same)),{id,slug:'ironarabe',time:start});
 const reads=[];
 harness({storage:disk,loadFixture:async()=>{reads.push(JSON.parse(disk.getItem(same)));return supported(()=>assert.fail('no new start'))}});
 await tick();
 assert.deepEqual(reads,[{id,slug:'ironarabe',time:start}]);
});
test('an old API cannot mint a different duplicate ID; named play does not use guest writer',async()=>{
 const disk=memory();let oldCalls=0;
 const h=harness({storage:disk,playerName:'Fixture',loadFixture:async()=>({recordPlayStart:()=>{oldCalls++;}})});
 h.ctx.begin(7);await tick();
 assert.equal(oldCalls,0);
 assert.equal(h.ctx.guestCalls,0);
 assert.deepEqual(JSON.parse(disk.getItem(same)),{id,slug:'ironarabe',time:start});
});
test('when localStorage fails, pass the exact same receipt to the durable module handoff',async()=>{
 const disk=memory();disk.setItem=()=>{throw Error('denied');};
 const calls=[];
 const client=supported(()=>assert.fail('must use durable handoff'));
 Object.defineProperty(client.recordPlayStart,'durable',{value:async(slug,{id,startedAt,legacyOwned})=>{
  calls.push([slug,id,startedAt,legacyOwned]);return true;
 }});
 const h=harness({storage:disk,loadFixture:async()=>client});
 h.ctx.begin(7);await tick();
 assert.deepEqual(calls,[['ironarabe',id,start,true]]);
});

test('a stale tab does not recreate a start already transferred by another tab',async()=>{
 const disk=memory();
 let release, entered, called=0;
 const ready=new Promise(r=>entered=r), hold=new Promise(r=>release=r);
 const h=harness({storage:disk,loadFixture:async()=>{entered();await hold;return supported(()=>{called++;return true;});}});
 h.ctx.begin(7);
 await ready;
 assert.ok(disk.getItem(same));
 disk.rows.delete(same);
 release();await tick();
 assert.equal(called,0);
 assert.equal(disk.getItem(same),null);
});
test('an altered local receipt never overwrites a different time in the same key',async()=>{
 const disk=memory(), calls=[];
 let release, entered;
 const ready=new Promise(r=>entered=r),hold=new Promise(r=>release=r);
 const h=harness({storage:disk,loadFixture:async()=>{entered();await hold;return supported((...args)=>calls.push(args));}});
 h.ctx.begin(7);
 await ready;
 const alternate=JSON.stringify({id,slug:'ironarabe',time:start+1});
 disk.setItem(same,alternate);
 release();await tick();
 assert.deepEqual(calls,[]);
 assert.equal(disk.getItem(same),alternate);
});

test('one anonymous start carries the same UUID into both existing receipt paths',async()=>{
 const guestId='22222222-2222-4222-8222-222222222222';
 const disk=memory(),seen=[];
 const h=harness({storage:disk,guestId,loadFixture:async()=>supported((slug,row)=>{seen.push([slug,row.id]);return true;})});
 h.ctx.begin(7); await tick();
 assert.equal(h.ctx.state.guestStartId,guestId);
 assert.equal(h.ctx.guestCalls,1);
 assert.equal(disk.getItem(same),null);
 assert.deepEqual(JSON.parse(disk.getItem('chameleonjp-lab:play-start:v1:'+guestId)),{id:guestId,slug:'ironarabe',time:start});
 assert.deepEqual(seen,[['ironarabe',guestId]]);
});
test('a named game still uses the existing common receipt path only',async()=>{
 const disk=memory(),seen=[];
 const h=harness({storage:disk,playerName:'Fixture',loadFixture:async()=>supported((slug,row)=>{seen.push([slug,row.id]);return true;})});
 h.ctx.state.guestStartId='22222222-2222-4222-8222-222222222222';
 h.ctx.begin(7); await tick();
 assert.equal(h.ctx.guestCalls,0);
 assert.deepEqual(seen,[['ironarabe',id]]);
});

test('offline recovery keeps the original day and refuses to alter a same-ID row from another game',async()=>{
 for(const other of [false,true]){
  const disk=memory(), timers=new Map(), originalSet=disk.setItem;
  disk.setItem=()=>{throw Error('storage temporarily denied');};
  const h=harness({storage:disk,online:false,timers,loadFixture:async()=>assert.fail('must remain offline')});
  h.ctx.begin(7);
  await tick();
  assert.equal(disk.getItem(same),null);
  assert.equal(timers.size,1);
  disk.setItem=originalSet;
  const existing=JSON.stringify({id,slug:'iroate',time:start+60_000});
  if(other)disk.setItem(same,existing);
  h.ctx.Date.now=()=>start+30_000;
  const [[handle,timer]]=[...timers];
  assert.equal(timer.ms,1000);
  timers.delete(handle);timer.fn();
  assert.equal(disk.getItem(same),other?existing:JSON.stringify({id,slug:'ironarabe',time:start}));
  assert.equal(timers.size,0);
 }
});

test('new named rounds share only the current score UUID and never re-key old receipts',async()=>{
 const disk=memory(),seen=[],name='Fixture',version='ironarabe-web-1.4.1-stagepack001-v2-ocean-r0';
 const oldId='22222222-2222-4222-8222-222222222222';
 const first='33333333-3333-4333-8333-333333333333',second='44444444-4444-4444-8444-444444444444';
 const ids=[first,second], sent=[];
 const {createScoreQueue}=require('../js/score-queue.js');
 const queue=createScoreQueue({gameSlug:'ironarabe',storage:disk,uuid:()=>ids.shift(),
   send:async p=>{sent.push(p);throw Error('offline');}});
 const h=harness({storage:disk,playerName:name,loadFixture:async()=>supported((slug,row)=>{
   seen.push([slug,row.id,row.startedAt,row.legacyOwned]);return true;
 })});
 const old=JSON.stringify({id:oldId,slug:'ironarabe',time:start-86400000});
 disk.setItem('chameleonjp-lab:play-start:v1:'+oldId,old);
 h.ctx.currentClientVersion=()=>version;
 h.ctx.state.scorePlay=queue.capture(name,version);
 h.ctx.begin(6);await tick();
 assert.equal(disk.rows.size,1,'an obsolete countdown must not record a start');
 h.ctx.begin(7);await tick();
 queue.enqueue(h.ctx.state.scorePlay,2000);await queue.drain();
 assert.equal(sent[0].p_submission_id,first);
 assert.equal(sent[0].p_client_version,version);
 assert.equal(queue.get(first).state,'pending');
 h.ctx.state.playId=8;h.ctx.state.scorePlay=queue.capture(name,version);
 h.ctx.Date.now=()=>start+2000;
 h.ctx.begin(8);await tick();
 assert.deepEqual(seen,[['ironarabe',first,start,true],['ironarabe',second,start+2000,true]]);
 assert.equal(h.ctx.guestCalls,0);
 assert.equal(disk.getItem(same),null);
 assert.equal(disk.getItem('chameleonjp-lab:play-start:v1:'+oldId),old);
 assert.deepEqual(queue.get(first).payload,sent[0]);
});

test('a mismatched score capture cannot bind a different player or stage',async()=>{
 for(const [name,clientVersion] of [['other',1],['Fixture',2]]){
  const disk=memory(),h=harness({storage:disk,playerName:'Fixture',online:false});
  h.ctx.state.scorePlay={id:'22222222-2222-4222-8222-222222222222',name,clientVersion};
  h.ctx.begin(7);await tick();
  assert.deepEqual(JSON.parse(disk.getItem(same)),{id,slug:'ironarabe',time:start});
  assert.equal(disk.rows.size,1);
 }
});
