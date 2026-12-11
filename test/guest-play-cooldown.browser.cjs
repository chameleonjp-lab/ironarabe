'use strict';
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {resolve}=require('node:path');
const {chromium,webkit}=require(process.env.PLAYWRIGHT_PACKAGE||'playwright');
const engine=process.env.BROWSER_ENGINE==='webkit'?webkit:chromium;
const origin='https://chameleonjp-lab.github.io',home=origin+'/ironarabe/';
const fixedId='12345678-1234-4123-8123-123456789abc';
const acceptedId='22345678-1234-4123-8123-123456789abc';
const version='ironarabe-web-1.4.1-stagepack001-v2-sunset-r0';
const startTime=Date.parse('2026-12-11T14:59:59Z');
(async()=>{
 const browser=await engine.launch({executablePath:process.env.BROWSER_PATH,args:engine===chromium?['--no-sandbox']:[]});
 try{
  const ctx=await browser.newContext({serviceWorkers:'block'});
  const script=await readFile(resolve(__dirname,'../js/guest-plays.js'));
  await ctx.route('**/*',r=>{
   const u=new URL(r.request().url());
   if(u.origin===origin&&u.pathname==='/ironarabe/')return r.fulfill({contentType:'text/html',body:'<!doctype html><script src="guest-plays.js"></script>'});
   if(u.origin===origin&&u.pathname==='/ironarabe/guest-plays.js')return r.fulfill({contentType:'text/javascript',body:script});
   return r.abort();
  });
  const first=await ctx.newPage();
  await first.goto(home);
  const early=await first.evaluate(async ({startTime,fixedId,version})=>{
   const original=Storage.prototype.setItem;
   Storage.prototype.setItem=function(k,v){
    if(k==='ironarabe.guestPlay.retry.v1')throw new DOMException('fixture denies only cooldown writes','QuotaExceededError');
    return original.call(this,k,v);
   };
   const requests=[];
   const count=IronarabeGuests.createGuestPlayCounter({host:window,now:()=>startTime,randomUUID:()=>fixedId,
    send(payload){requests.push(payload);throw Object.assign(new Error('isolated HTTP 503'),{retryAfterMs:600000});}});
   count.record(version);await count.retry();
   count.dispose();
   return {requests,localMarker:localStorage.getItem('ironarabe.guestPlay.retry.v1')};
  },{startTime,fixedId,version});
  assert.equal(early.requests.length,1);
  assert.equal(early.localMarker,null);
  await first.close();
  const reopen=await ctx.newPage();
  await reopen.addInitScript(()=>{
   const backing=window.indexedDB;let up=false;
   Object.defineProperty(window,'indexedDB',{configurable:true,get(){
     if(!up)throw new DOMException('temporary indexedDB denial','SecurityError');
     return backing;
   }});
   window.restoreCooldownAccess=()=>{up=true;};
  });
  await reopen.goto(home);
  const outcome=await reopen.evaluate(async ({startTime,fixedId,acceptedId,version})=>{
   let time=startTime+120000;
   const requests=[];
   const host={navigator:{onLine:true},setTimeout(){return 1;},clearTimeout(){}};
   const count=IronarabeGuests.createGuestPlayCounter({host,now:()=>time,send(payload){
    requests.push(payload);return {accepted:true,start_id:fixedId,play_id:acceptedId,game_slug:'ironarabe',client_version:version};
   }});
   await count.retry({recover:true}); const afterOpen=requests.slice();
   window.restoreCooldownAccess();
   time=startTime+599999;await count.retry({recover:true});const beforeDue=requests.slice();
   time=startTime+600000;await count.retry({recover:true});
   count.dispose();
   return {afterOpen,beforeDue,result:requests};
  },{startTime,fixedId,acceptedId,version});
  assert.deepEqual(outcome.afterOpen,[],'reload must not ignore an unsaved LocalStorage cooldown');
  assert.deepEqual(outcome.beforeDue,[],'1 ms before the server deadline is still too early');
  assert.deepEqual(outcome.result,[{p_start_id:fixedId,p_game_slug:'ironarabe',p_client_version:version}]);
  console.log(engine.name()+': cooldown survives LocalStorage quota, tab close, reopen and exact 600s deadline');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
