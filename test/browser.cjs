'use strict';
// Local-only full-game acceptance: every Supabase request is intercepted.
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');const http=require('node:http');
const {chromium,webkit}=require('playwright');
const root=path.resolve(__dirname,'..');
const server=http.createServer((req,res)=>{
 const target=path.resolve(root,'.'+new URL(req.url,'http://local').pathname.replace(/\/$/,'/index.html'));
 if(!target.startsWith(root+path.sep)){res.writeHead(403).end();return;}
 try{res.setHeader('Content-Type',target.endsWith('.js')?'text/javascript':'text/html');res.end(fs.readFileSync(target));}catch{res.writeHead(404).end();}
});
const languages=['ja','en','es','pt-BR','zh-Hans','fr','de','ko','ru','it','zh-Hant','id','tr','vi','th'];
const boardFixture=[0,29,42,3,15,49,6,50,22,33,41,13,55,43,16,36,57,17,37,14,47,20,54,1,31,24,35,46,28,61,4,25,45,18,34,9,53,10,38,40,27,7,51,2,5,8,23,12,32,26,48,21,60,30,11,52,56,39,44,59,58,19,62];
const gameUrl='https://chameleonjp-lab.github.io/ironarabe/';
async function safeContext(browser,options){
 const context=await browser.newContext({...options,serviceWorkers:'block'});let unknown=0,sockets=0;
 await context.routeWebSocket('**/*',socket=>{sockets++;socket.close();});
 const assets=new Set(['/','/index.html','/assets/social-preview.png',...['language-options','translations','i18n','sound-effects','stage-pack','guest-plays','score-queue'].map(n=>'/js/'+n+'.js')]);
 await context.route('**/*',route=>{const r=route.request(),u=new URL(r.url());if(u.origin===`http://127.0.0.1:${server.address().port}`&&assets.has(u.pathname)&&['GET','HEAD'].includes(r.method())){const file=path.join(root,u.pathname==='/'?'index.html':u.pathname.slice(1));return route.fulfill({contentType:u.pathname.endsWith('.js')?'text/javascript':u.pathname.endsWith('.png')?'image/png':'text/html; charset=utf-8',body:r.method()==='HEAD'?Buffer.alloc(0):fs.readFileSync(file)});}unknown++;return route.abort();});
 const close=context.close.bind(context);context.close=async()=>{try{assert.equal(unknown,0,'unknown HTTP attempts');assert.equal(sockets,0,'WebSocket attempts');}finally{await close();}};return context;
}
async function mockXComposer(context){await context.route('https://twitter.com/intent/tweet**',route=>{assert.equal(route.request().method(),'GET');assert.equal(route.request().headers().referer,undefined);return route.fulfill({contentType:'text/html',body:'<title>X composer fixture</title>'});});}
function shareLinkText(href){assert.ok(href,'share action links to the X composer');const url=new URL(href);assert.equal(url.origin+url.pathname,'https://twitter.com/intent/tweet');assert.deepEqual([...url.searchParams.keys()],['text']);return url.searchParams.get('text');}
async function openXDraft(page,selector){await page.clock.runFor(501);const link=page.locator(selector),text=shareLinkText(await link.getAttribute('data-share-url'));const popupPromise=page.context().waitForEvent('page');await link.tap();const popup=await popupPromise;try{await popup.waitForURL('https://twitter.com/intent/tweet**');assert.equal(shareLinkText(popup.url()),text);}finally{await popup.close();}return text;}
async function finishArtwork(page) {
 await page.clock.runFor(4100);
 await page.click('#viewScoreBtn');
}
async function rememberPlayedCards(page) {
  await page.evaluate(() => {
    window.playedCards = Array.from(document.querySelector('#board').children, node => ({
      node, rect:node.getBoundingClientRect().toJSON()
    }));
  });
}

async function verifyPainting(page, stage = 'completed board') {
  const problems = await page.evaluate(() => {
    const canvas = document.querySelector('#finishedPainting');
    if (getComputedStyle(canvas).opacity !== '1') return ['painting not visible'];
    const {width,height} = canvas;
    const pixels = canvas.getContext('2d').getImageData(0,0,width,height).data;
    const index = (x,y) => 4*(Math.floor(y)*width+Math.floor(x));
    const close = (a,b,tolerance) => pixels[a+3] === 255 && pixels[b+3] === 255 &&
      [0,1,2].every(c=>Math.abs(pixels[a+c]-pixels[b+c])<=tolerance);
    const errors = [];
    for (const [pos,{node,rect}] of window.playedCards.entries()) {
      const r = node.getBoundingClientRect();
      const center = index((pos%7+.5)*width/7,(Math.floor(pos/7)+.5)*height/9);
      const color = node.style.backgroundColor.match(/\d+/g).map(Number);
      if (node.parentElement.id !== 'completionArtwork' || Math.abs(rect.width-r.width)>.04 ||
          Math.abs(rect.height-r.height)>.04 || !color.every((v,c)=>Math.abs(v-pixels[center+c])<=2)) {
        errors.push({pos, before:[rect.width,rect.height], after:[r.width,r.height], color, painted:Array.from(pixels.slice(center,center+3))});
      }
    }
    for (let col=1; col<7; col++) {
      const x = Math.round(col*width/7);
      for (let y=0; y<height; y++) {
        if (!close(index(x-1,y),index(x,y),4)) { errors.push('vertical seam '+col+' at '+y); break; }
      }
    }
    for (let row=1; row<9; row++) {
      const y = Math.round(row*height/9);
      for (let x=0; x<width; x++) {
        if (!close(index(x,y-1),index(x,y),4)) { errors.push('horizontal seam '+row+' at '+x); break; }
      }
    }
    return errors;
  });
  assert.deepEqual(problems,[],stage+' must preserve the played cards and paint continuous joins');
}

async function bounds(page){
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no horizontal page overflow');
 const bad=await page.locator('.screen.active button,.screen.active .x-share,.screen.active input,.screen.active select,.screen.active .record-line,.screen.active .hud,.screen.active .result-head,.screen.active .countdown-value').evaluateAll(nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+2).map(n=>n.id||n.className));
 assert.deepEqual(bad,[],'no clipped controls/text');
}
async function switchLanguage(page,language){
 await page.locator('#languageSelect').evaluate((node,value)=>{node.value=value;node.dispatchEvent(new Event('change',{bubbles:true}));},language);
 assert.equal(await page.locator('html').getAttribute('lang'),language);
 await bounds(page);
}
async function acceptance(engine,viewport,failAudio=false){
 const browser=await engine.launch({headless:true});
 const context=await safeContext(browser,{viewport,deviceScaleFactor:1,isMobile:true,hasTouch:true,reducedMotion:'reduce',locale:'en-US'});
 const page=await context.newPage();const errors=[];const calls=[];let releaseSubmit;
 page.on('pageerror',e=>errors.push(e.message));await mockXComposer(context);
 await page.addInitScript(({failAudio})=>{
  window.__sounds=[];window.__notes=[];
  Object.defineProperty(navigator,'share',{value:async()=>{throw Error('Native sharing must not replace X sharing')},configurable:true});
  if(failAudio){window.AudioContext=function(){throw Error('audio unavailable')};window.webkitAudioContext=window.AudioContext;}
  else{const NativeContext=window.AudioContext||window.webkitAudioContext;if(NativeContext)window.AudioContext=function(){const ctx=new NativeContext();const create=ctx.createOscillator.bind(ctx);ctx.createOscillator=function(){const osc=create(),start=osc.start.bind(osc);osc.start=function(when){window.__notes.push(when);return start(when);};return osc;};return ctx;};}
 },{failAudio});
 await page.route('**/js/sound-effects.js',async route=>{
  const source=fs.readFileSync(path.join(root,'js/sound-effects.js'),'utf8');
  await route.fulfill({contentType:'text/javascript',body:source+`\nconst originalSoundFactory=IronarabeSound.createSoundEffects;IronarabeSound.createSoundEffects=(options)=>{const api=originalSoundFactory(options);return {...api,play(kind,...args){window.__sounds.push(kind);return api.play(kind,...args);}};};`});
 });
 await page.route('https://*.supabase.co/**',async route=>{
  const request=route.request();const payload=request.postDataJSON();const method=new URL(request.url()).pathname.split('/').pop();calls.push({method,payload});
  if(method==='submit_score_once_shared_v1'){
   await new Promise(resolve=>{releaseSubmit=resolve;});
   await route.fulfill({json:[{accepted:true,was_duplicate:false,result_normalized_name:payload.p_display_name,result_display_name:'Alice 日本語',result_first_score:12345,result_best_score:Math.min(3456,payload.p_score),result_play_count:8,is_first_play:false,is_new_best:true}]});
  }else if(method==='get_best_score_ranking')await route.fulfill({json:[{rank_no:1,display_name:'<保持名>',best_score:3456},{rank_no:1,display_name:'Tie',best_score:3456}]});
  else throw Error('Unexpected RPC '+method);
 });
 try{
  await page.clock.install();await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await page.locator('#languageSelect option').count(),15);
  assert.equal(calls.length,0,'home does not fetch rankings');
  await page.click('#howToBtn');
  for(const language of languages){await page.selectOption('#languageSelect',language);await bounds(page);}
  await page.click('#howToBtn');
  await page.selectOption('#languageSelect','en');
  await page.tap('#homeSoundBtn');assert.equal(await page.locator('#homeSoundBtn').getAttribute('aria-pressed'),'false');
  await page.tap('#homeSoundBtn');assert.equal(await page.locator('#homeSoundBtn').getAttribute('aria-pressed'),'true');
  await page.fill('#playerNameInput','x'.repeat(21));await page.tap('#startBtn');assert.ok((await page.locator('#nameError').innerText()).length);
  await switchLanguage(page,'de');assert.match(await page.locator('#nameError').innerText(),/Spieler/);
  await page.fill('#playerNameInput','Alice 日本語');await page.tap('#startBtn');
  await page.clock.runFor(3150);assert.equal(await page.locator('body').getAttribute('data-phase'),'playing');
  assert.equal(await page.locator('.tile').count(),63);assert.equal(await page.locator('.tile.fixed').count(),8);
  await page.tap('.tile[data-pos="0"]');assert.equal(await page.locator('.selected').count(),0);
  await page.tap('.tile[data-pos="1"]');await page.tap('.tile[data-pos="1"]');
  assert.deepEqual(await page.evaluate(()=>__sounds),['select','cancel']);
  for(const language of languages){await switchLanguage(page,language);}
  await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));
  await rememberPlayedCards(page);
  const board=boardFixture.slice();let moves=0;
  for(let i=0;i<board.length;i++)if(board[i]!==i){const j=board.indexOf(i);await page.click(`.tile[data-pos="${i}"]`);await page.click(`.tile[data-pos="${j}"]`);[board[i],board[j]]=[board[j],board[i]];moves++;}
  assert.equal(await page.locator('#completionDialog').isVisible(),true);
  const frozen=await page.locator('#timeDisplay').innerText();
  assert.equal(await page.locator('#viewScoreBtn').isVisible(), false);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#completionDialog').evaluate(dialog=>dialog.matches(':modal')), true);
  await page.clock.runFor(750);
  const positions = page.locator('#completionArtwork > .tile');
  assert.deepEqual(await positions.evaluateAll(tiles=>tiles.map(t=>(t.style.gridRowStart-1)*7+Number(t.style.gridColumnStart)-1)), [0,1,2,3,4,5,6,13,20,27,34]);
  assert.equal(await page.evaluate(()=>__sounds.includes('complete')),false);
  await page.clock.runFor(6000);
  assert.equal(await page.locator('body').getAttribute('data-phase'),'playing');
  assert.equal(await page.locator('#timeDisplay').innerText(),frozen);
  const spiral = [0,1,2,3,4,5,6,13,20,27,34,41,48,55,62,61,60,59,58,57,56,49,42,35,28,21,14,7,
                  8,9,10,11,12,19,26,33,40,47,54,53,52,51,50,43,36,29,22,15,16,17,18,25,32,39,46,45,44,37,30,23,24,31,38];
  const artwork = await positions.evaluateAll(tiles=>tiles.map(t=>({pos:(t.style.gridRowStart-1)*7+Number(t.style.gridColumnStart)-1,color:t.style.backgroundColor})));
  assert.deepEqual(artwork.map(t=>t.pos),spiral);
  const boardColors = await page.locator('.tile').evaluateAll(tiles=>tiles.sort((a,b)=>a.dataset.pos-b.dataset.pos).map(t=>t.style.backgroundColor));
  assert.deepEqual(artwork.map(t=>t.color),spiral.map(pos=>boardColors[pos]));
  assert.deepEqual(await page.evaluate(()=>__sounds.slice(-64)),[...Array(63).fill('placement'),'complete']);
  const layout = await page.evaluate(()=>{
    const art=document.querySelector('#completionArtwork').getBoundingClientRect(), btn=document.querySelector('#viewScoreBtn').getBoundingClientRect();
    const tiles=Array.from(document.querySelector('#completionArtwork').children);
    const byPos=tiles.sort((a,b)=>(a.style.gridRowStart-b.style.gridRowStart)*7+(a.style.gridColumnStart-b.style.gridColumnStart)).map(t=>t.getBoundingClientRect());
    return {touching:byPos.every((r,i)=>(i%7===0||Math.abs(r.left-byPos[i-1].right)<0.05)&&(i<7||Math.abs(r.top-byPos[i-7].bottom)<0.05)),
      fits:art.width>0&&art.height>0&&art.top>=0&&art.bottom<=btn.top&&btn.right<=innerWidth&&innerWidth-btn.right<50&&btn.bottom<=innerHeight&&innerHeight-btn.bottom<50};
  });
  assert.deepEqual(layout,{touching:true,fits:true});
  await verifyPainting(page);
  await page.tap('#viewScoreBtn');
  assert.equal(await page.locator('body').getAttribute('data-phase'),'result');
  assert.equal(calls.filter(c=>c.method==='submit_score_once_shared_v1').length,1);
  const sent=calls.find(c=>c.method==='submit_score_once_shared_v1').payload;
  assert.equal(sent.p_game_slug,'ironarabe');assert.equal(sent.p_display_name,'Alice 日本語');assert.ok(Number.isInteger(sent.p_score)&&sent.p_score>0);
  assert.match(sent.p_client_version,/^ironarabe-web-1\.4\.1-stagepack001-v2-(sunset|aurora|ocean|leaf|amber|wisteria|coral|nebula|breeze|autumn)-r[0-3]$/);
  assert.equal(await page.evaluate(()=>__sounds.filter(s=>s==='complete').length),1);
  assert.equal(await page.evaluate(()=>__sounds.filter(s=>s==='swap').length),moves);
  releaseSubmit();await page.waitForFunction(()=>document.querySelector('#namePlayCountDisplay').textContent.includes('8'));
  for(const language of languages){await switchLanguage(page,language);await bounds(page);assert.equal(await page.locator('#recordNameDisplay').innerText(),'Alice 日本語');assert.equal(await page.locator('.ranking-name').first().innerText(),'<保持名>');}
  await switchLanguage(page,'de');const expectedBest=new Intl.NumberFormat('de',{minimumFractionDigits:2,maximumFractionDigits:2}).format(Math.min(3456,sent.p_score)/100);assert.ok((await page.locator('#bestScoreDisplay').innerText()).includes(expectedBest));
  fs.mkdirSync(path.join(root,'test-artifacts'),{recursive:true});await page.screenshot({path:path.join(root,'test-artifacts',`${engine.name()}-${viewport.width}x${viewport.height}-result.png`),fullPage:true});
  const shared=await openXDraft(page,'#resultXShare');assert.ok(shared.includes(gameUrl));assert.ok(!shared.includes('codeberg'));
  await page.tap('#resultSoundBtn');assert.equal(await page.locator('#resultSoundBtn').getAttribute('aria-pressed'),'false');
  assert.equal(await page.evaluate(()=>localStorage.getItem('ironarabe.sound.v1')),'false');await page.tap('#resultSoundBtn');
  assert.equal(await page.locator('#resultSoundBtn').getAttribute('aria-pressed'),'true');
  if(!failAudio)assert.ok(await page.evaluate(()=>__notes.length>0),'gesture-enabled native Web Audio schedules tones');
  await page.evaluate(()=>{localStorage.setItem('ironarabe.old.cache','stale');sessionStorage.setItem('ironarabe.old.cache','stale')});
  await page.click('#againBtn');assert.equal(await page.inputValue('#playerNameInput'),'Alice 日本語');
  assert.equal(await page.evaluate(()=>localStorage.getItem('ironarabe.language.v1')),'de');assert.equal(await page.evaluate(()=>localStorage.getItem('ironarabe.sound.v1')),'true');
  assert.equal(await page.evaluate(()=>localStorage.getItem('ironarabe.old.cache')),'stale');assert.equal(await page.evaluate(()=>sessionStorage.getItem('ironarabe.old.cache')),'stale');
  const before=calls.length;await page.reload();assert.equal(await page.locator('html').getAttribute('lang'),'de');assert.equal(await page.locator('#homeSoundBtn').getAttribute('aria-pressed'),'true');assert.equal(calls.length,before);
  assert.ok((await openXDraft(page,'#homeXShare')).includes(gameUrl));
  if(failAudio){await page.evaluate(()=>{Object.defineProperty(window,'sessionStorage',{get(){throw new DOMException('blocked','SecurityError')},configurable:true});document.querySelector('#againBtn').click();});assert.equal(await page.locator('body').getAttribute('data-phase'),'home','replay survives storage denial');}
  assert.deepEqual(errors,[]);console.log(`PASS ${engine.name()} ${viewport.width}x${viewport.height} audioFailure=${failAudio}: 15 locales, full game, timing, ranking, replay, shares`);
 }finally{if(releaseSubmit)releaseSubmit();await context.close();await browser.close();}
}
async function failureAcceptance(engine){
 const browser=await engine.launch({headless:true}),context=await safeContext(browser,{viewport:{width:402,height:874},isMobile:true,hasTouch:true,reducedMotion:'reduce',locale:'en-US'}),page=await context.newPage();
 const errors=[],calls=[];let round=1,releaseSubmit,releaseRanking,releaseAll=false;page.on('pageerror',e=>errors.push(e.message));
 let markSubmitArrived,markRankingArrived;
 const submitArrived=new Promise(resolve=>{markSubmitArrived=resolve;});
 const rankingArrived=new Promise(resolve=>{markRankingArrived=resolve;});
 await page.route('https://*.supabase.co/**',async route=>{
  const method=new URL(route.request().url()).pathname.split('/').pop(),payload=route.request().postDataJSON();calls.push(method);
  if(round===1){await route.fulfill({status:503,json:{message:'offline'}});return;}
  if(method==='submit_score_once_shared_v1'){if(!releaseAll)await new Promise(resolve=>{releaseSubmit=()=>{releaseAll=true;resolve();};markSubmitArrived();});await route.fulfill({json:[{accepted:true,was_duplicate:false,result_normalized_name:'Alice',result_display_name:'Alice',result_first_score:12345,result_best_score:Math.min(3456,payload.p_score),result_play_count:9,is_first_play:false,is_new_best:true}]});}
  else{await new Promise(resolve=>{releaseRanking=resolve;markRankingArrived();});await route.fulfill({json:[{rank_no:1,display_name:'Late stale name',first_score:12345,best_score:3456,play_count:9,updated_at:'2026-10-31T00:00:00Z'}]});}
 });
 async function solve(){
  await page.fill('#playerNameInput','Alice');await page.tap('#startBtn');await page.clock.runFor(3200);await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));
  const board=boardFixture.slice();for(let i=0;i<board.length;i++)if(board[i]!==i){const j=board.indexOf(i);await page.locator(`.tile[data-pos="${i}"]`).dispatchEvent('click');await page.locator(`.tile[data-pos="${j}"]`).dispatchEvent('click');[board[i],board[j]]=[board[j],board[i]];}
  await finishArtwork(page);
 }
 try{
  await page.clock.install();await page.goto(`http://127.0.0.1:${server.address().port}/`);await solve();
  await page.waitForFunction(()=>document.querySelector('#rankNote').classList.contains('err')&&document.querySelector('#resultRankingStatus').classList.contains('err'));
  const catalog=require('../js/translations.js');for(const language of languages){await switchLanguage(page,language);assert.equal(await page.locator('#rankNote').innerText(),catalog[language]['ランキング送信に失敗しました']);assert.equal(await page.locator('#nameRecordStatus').innerText(),catalog[language]['登録名の記録を取得できませんでした。']);assert.equal(await page.locator('#resultRankingStatus').innerText(),catalog[language]['ランキングを読み込めませんでした。']);}
  assert.equal(calls.filter(method=>method==='submit_score_once_shared_v1').length,1);await page.tap('#againBtn');round=2;await solve();
  assert.equal(await page.locator('body').getAttribute('data-phase'),'result');await page.waitForFunction(()=>document.querySelector('#resultRankingStatus').getAttribute('data-i18n')==='ランキングを読み込み中…');
  let arrivalTimeout;
  try{await Promise.race([Promise.all([submitArrived,rankingArrived]),new Promise((_,reject)=>{arrivalTimeout=setTimeout(()=>reject(new Error('Mock RPC arrival timed out: submit='+Boolean(releaseSubmit)+', ranking='+Boolean(releaseRanking))),20000);})]);}
  finally{clearTimeout(arrivalTimeout);}
  assert.ok(releaseSubmit&&releaseRanking);await page.tap('#againBtn');const readCount=calls.filter(method=>method==='get_best_score_ranking').length;releaseSubmit();releaseRanking();
  await page.waitForTimeout(100);assert.equal(await page.locator('body').getAttribute('data-phase'),'home');assert.equal(await page.locator('#recordNameDisplay').innerText(),'--');assert.equal(await page.locator('#resultRankingList').innerText(),'');assert.equal(calls.filter(method=>method==='get_best_score_ranking').length,readCount,'stale submit does not start another ranking request');assert.equal(await page.inputValue('#playerNameInput'),'Alice');assert.deepEqual(errors,[]);
  console.log(`PASS ${engine.name()} communication failure: 15 locales, retry-free submit, stale async response isolation`);
 }finally{releaseSubmit?.();releaseRanking?.();await context.close();await browser.close();}
}
async function guestAcceptance(engine,viewport){
 const browser=await engine.launch({headless:true}),context=await safeContext(browser,{viewport,isMobile:true,hasTouch:true,reducedMotion:'reduce',locale:'en-US'}),page=await context.newPage();const calls=[],errors=[];let releaseGuest;
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('https://*.supabase.co/**',async route=>{
  const method=new URL(route.request().url()).pathname.split('/').pop(),payload=route.request().postDataJSON();calls.push({method,payload});
  if(method==='start_ironarabe_guest_play_v1'){
   await new Promise(resolve=>{releaseGuest=resolve});await route.fulfill({json:{accepted:true,duplicate:false,start_id:payload.p_start_id,play_id:'00000000-0000-4000-8000-000000000001',game_slug:'ironarabe',client_version:payload.p_client_version}});
  }else if(method==='get_best_score_ranking'){assert.equal(payload.p_limit,30);await route.fulfill({json:Array.from({length:30},(_,i)=>({rank_no:i===1?1:i+1,display_name:`Existing ${i+1} <&>`,best_score:i===1?1000:1000+i*100}))});}
  else throw Error('Guest attempted unexpected RPC '+method);
 });
 try{
  await page.clock.install();await page.goto(`http://127.0.0.1:${server.address().port}/`);assert.equal(await page.locator('#guestStartBtn').count(),0,'one start entrance with an optional name');
  const details='https://chameleonjp-lab.github.io/chameleonjp_lab/ranking.html?game=ironarabe';assert.equal(await page.locator('#homeLabLink').getAttribute('href'),details);
  assert.equal(await page.inputValue('#playerNameInput'),'');await page.tap('#startBtn');await page.clock.runFor(3150);assert.equal(await page.locator('body').getAttribute('data-phase'),'playing','empty name starts normally');
  assert.equal(calls.filter(c=>c.method==='start_ironarabe_guest_play_v1').length,1);const first=calls[0].payload;assert.equal(first.p_game_slug,'ironarabe');assert.ok(!('p_display_name' in first)&&!('p_score' in first));
  await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));const board=boardFixture.slice();for(let i=0;i<board.length;i++)if(board[i]!==i){const j=board.indexOf(i);await page.locator(`.tile[data-pos="${i}"]`).dispatchEvent('click');await page.locator(`.tile[data-pos="${j}"]`).dispatchEvent('click');[board[i],board[j]]=[board[j],board[i]];}
  await finishArtwork(page);assert.equal(await page.locator('body').getAttribute('data-phase'),'result','guest count response never blocks results');await page.locator('.ranking-row').nth(29).waitFor();assert.equal(await page.locator('.ranking-row').count(),30);
  assert.equal(calls.filter(c=>c.method==='submit_score_once_shared_v1').length,0);assert.equal(await page.locator('#firstScoreDisplay').isVisible(),false);assert.equal(await page.locator('#bestScoreDisplay').isVisible(),false);assert.equal(await page.locator('#namePlayCountDisplay').isVisible(),false);
  const catalog=require('../js/translations.js');for(const language of languages){await switchLanguage(page,language);assert.equal(await page.locator('#recordNameDisplay').innerText(),catalog[language]['名前なし（ランキング対象外）']);assert.equal(await page.locator('#rankNote').innerText(),catalog[language]['プレイ回数を送信中…']);}
  assert.equal(await page.locator('#resultLabLink').getAttribute('href'),details);await page.locator('.ranking-row').nth(29).scrollIntoViewIfNeeded();assert.equal(await page.locator('.ranking-name').nth(29).innerText(),'Existing 30 <&>');
  const scroll=await page.locator('#resultRankingScroll').evaluate(n=>({scroll:n.scrollTop,max:n.scrollHeight-n.clientHeight}));assert.ok(scroll.scroll>0&&scroll.max>0,'all 30 entries are reachable inside the ranking scroll');
  await page.evaluate(()=>localStorage.setItem('ironarabe.v2.playerName','Saved Alice'));await page.tap('#againBtn');assert.equal(await page.inputValue('#playerNameInput'),'Saved Alice');assert.ok(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('ironarabe.guestPlay.v1.'))),'replay retains the unacknowledged count');
  releaseGuest();await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('ironarabe.guestPlay.v1.')));assert.equal(await page.locator('body').getAttribute('data-phase'),'home');
  await page.fill('#playerNameInput','');await page.tap('#startBtn');await page.clock.runFor(3200);await page.waitForFunction(()=>document.body.dataset.phase==='playing');assert.equal(calls.filter(c=>c.method==='start_ironarabe_guest_play_v1').length,2);assert.notEqual(calls.at(-1).payload.p_start_id,first.p_start_id);assert.equal(await page.evaluate(()=>localStorage.getItem('ironarabe.v2.playerName')),'','explicitly clearing the optional name is persisted by the canonical start');releaseGuest();await page.tap('#retireBtn');
  assert.equal(calls.filter(c=>c.method==='submit_score_once_shared_v1').length,0);assert.deepEqual(errors,[]);console.log(`PASS ${engine.name()} guest ${viewport.width}x${viewport.height}: optional name, count once/start, no score, 30 ranks, saved name and pending replay`);
 }finally{releaseGuest?.();await context.close();await browser.close();}
}
async function guestRecoveryAcceptance(engine){
 const browser=await engine.launch({headless:true}),context=await safeContext(browser,{viewport:{width:402,height:874},isMobile:true,hasTouch:true,reducedMotion:'reduce'}),page=await context.newPage();let mode='hold',releaseFirst;const calls=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://*.supabase.co/**',async route=>{
  assert.ok(route.request().url().endsWith('/start_ironarabe_guest_play_v1'),'guest recovery sends count-only RPCs');const payload=route.request().postDataJSON();calls.push(payload);
  if(mode==='hold'){await new Promise(resolve=>{releaseFirst=resolve});await route.fulfill({status:503,headers:{'Retry-After':'600','Access-Control-Expose-Headers':'Retry-After'},contentType:'text/html',body:'<html>busy</html>'});}
  else if(mode==='fail')await route.fulfill({status:503,json:{message:'offline'}});
  else await route.fulfill({json:{accepted:true,duplicate:true,start_id:payload.p_start_id,play_id:'00000000-0000-4000-8000-000000000001',game_slug:'ironarabe',client_version:payload.p_client_version}});
 });
 async function start(){await page.tap('#startBtn');await page.clock.runFor(3200);assert.equal(await page.locator('body').getAttribute('data-phase'),'playing');}
 const deadline=()=>page.evaluate(()=>Number(JSON.parse(localStorage.getItem('ironarabe.guestPlay.retry.v1'))?.until??0)-Date.now());
 const waitForBackoff=()=>page.waitForFunction(()=>JSON.parse(localStorage.getItem('ironarabe.guestPlay.retry.v1'))?.until>Date.now());
 try{
  await page.clock.install();await page.goto(`http://127.0.0.1:${server.address().port}/`);await start();assert.equal(calls.length,1);assert.ok(releaseFirst);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));mode='ack';releaseFirst();await waitForBackoff();assert.ok(await deadline()>590000);await page.clock.fastForward(300000);assert.equal(calls.length,1,'Retry-After must prevent an immediate request');await page.clock.fastForward((await deadline())+100);await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('ironarabe.guestPlay.v1.')));
  assert.equal(calls.length,2);assert.deepEqual(calls[1],calls[0],'online race retries the original immutable ID/version');await page.tap('#retireBtn');
  mode='fail';const rejected=page.waitForResponse(r=>r.url().endsWith('/start_ironarabe_guest_play_v1')&&r.status()===503);await start();await rejected;assert.equal(calls.length,3);const pending=calls[2];
  assert.ok(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('ironarabe.guestPlay.v1.'))));await waitForBackoff();mode='ack';await page.reload();assert.equal(calls.length,3,'reopen must not jump persisted cooldown');await page.clock.fastForward((await deadline())+100);await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('ironarabe.guestPlay.v1.')));assert.equal(calls.length,4);assert.deepEqual(calls[3],pending,'reload retries the previous start without inventing another play');assert.equal(await page.locator('body').getAttribute('data-phase'),'home');assert.deepEqual(errors,[]);
  console.log(`PASS ${engine.name()} guest recovery: online during failed request and reload preserve exact start IDs`);
 }finally{releaseFirst?.();await context.close();await browser.close();}
}
async function stagePackAcceptance(engine,viewport){
 const {loadGameStages}=require('../tools/game-stage-contract.cjs'),game=loadGameStages(),catalog=require('../js/translations.js');
 const browser=await engine.launch({headless:true}),context=await safeContext(browser,{viewport,isMobile:true,hasTouch:true,reducedMotion:'reduce',locale:'en-US'}),page=await context.newPage();
 const calls=[],errors=[],seen=new Set();page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>localStorage.setItem('ironarabe.sound.v1','false'));
 await page.route('https://*.supabase.co/**',async route=>{
  const request=route.request(),method=new URL(request.url()).pathname.split('/').pop(),payload=request.postDataJSON();calls.push({method,payload});
  if(method==='submit_score_once_shared_v1')await route.fulfill({json:[{accepted:true,was_duplicate:false,result_normalized_name:payload.p_display_name,result_display_name:'Stage Audit',result_first_score:100,result_best_score:Math.min(100,payload.p_score),result_play_count:calls.filter(c=>c.method==='submit_score_once_shared_v1').length,is_first_play:false,is_new_best:false}]});
  else if(method==='get_best_score_ranking'){assert.equal(payload.p_limit,30);await route.fulfill({json:[{rank_no:1,display_name:'Existing record',best_score:100}]});}
  else throw Error('Unexpected stage audit RPC '+method);
 });
 try{
  await page.clock.install();await page.goto(`http://127.0.0.1:${server.address().port}/`);await page.fill('#playerNameInput','Stage Audit');
  for(let play=0;play<40;play++){
   const language=languages[play%languages.length];await switchLanguage(page,language);
   await page.locator('#startBtn').dispatchEvent('click');await page.clock.runFor(4200);await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));
   assert.equal(await page.locator('body').getAttribute('data-phase'),'playing');assert.equal(await page.locator('.tile').count(),63);assert.equal(await page.locator('.tile.fixed').count(),8);
   await bounds(page);
   await rememberPlayedCards(page);
   const response=page.waitForResponse(r=>r.url().endsWith('/submit_score_once_shared_v1'));
   const moves=await page.evaluate(board=>{
    let moves=0;for(let i=0;i<board.length;i++)if(board[i]!==i){const j=board.indexOf(i);document.querySelector(`.tile[data-pos="${i}"]`).click();document.querySelector(`.tile[data-pos="${j}"]`).click();[board[i],board[j]]=[board[j],board[i]];moves++;}return moves;
   },boardFixture.slice());
   assert.equal(moves,49);assert.equal(await page.locator('#completionDialog').isVisible(),true);await response;
   const submitted=calls.filter(c=>c.method==='submit_score_once_shared_v1');assert.equal(submitted.length,play+1,'one score submission per clear');
   const payload=submitted.at(-1).payload;assert.equal(payload.p_game_slug,'ironarabe');assert.equal(payload.p_display_name,'Stage Audit');assert.ok(Number.isInteger(payload.p_score)&&payload.p_score>0);
   const stage=game.STAGES.find(s=>game.CLIENT_VERSION+'-'+s.id===payload.p_client_version);assert.ok(stage,'a real stage ID is sent using the unchanged version prefix');assert.ok(!seen.has(stage.id),'no repeated problem in the forty-stage bag');seen.add(stage.id);
   const colors=await page.locator('.tile').evaluateAll(tiles=>tiles.sort((a,b)=>a.dataset.pos-b.dataset.pos).map(tile=>tile.style.background.replace(/\s/g,'')));
   assert.deepEqual(colors,Array.from(game.buildTiles(stage.challenge),tile=>tile.color.replace(/\s/g,'')),stage.id+' actual browser colors match the complete board');
   const nf=new Intl.NumberFormat(language);assert.equal(await page.locator('#stageDisplay').innerText(),nf.format(stage.number)+' / '+nf.format(40));assert.equal(await page.locator('#stageDisplay').getAttribute('title'),catalog[language][stage.paletteName]+' '+nf.format(stage.rotation*90)+'°');
   await page.clock.runFor(4100);
   await verifyPainting(page,stage.id);
   await page.click('#viewScoreBtn');assert.equal(await page.locator('body').getAttribute('data-phase'),'result');await page.locator('.ranking-row').waitFor();await bounds(page);
   assert.equal(await page.locator('#resultStage').innerText(),catalog[language][stage.paletteName]+' '+nf.format(stage.rotation*90)+'° ('+nf.format(stage.number)+' / '+nf.format(40)+')');
   if(play<39){await page.locator('#againBtn').dispatchEvent('click');assert.equal(await page.inputValue('#playerNameInput'),'Stage Audit');assert.equal(await page.evaluate(()=>localStorage.getItem('ironarabe.sound.v1')),'false');}
  }
  assert.equal(seen.size,40);assert.deepEqual(errors,[]);console.log(`PASS ${engine.name()} ${viewport.width}x${viewport.height} all 40 stages: original cards, dimensions, center colors, horizontal and vertical joins, translated names, results, compatible mock scores`);
 }finally{await context.close();await browser.close();}
}
async function homeStartAcceptance(engine){
 const browser=await engine.launch({headless:true}),context=await safeContext(browser,{viewport:{width:402,height:874},isMobile:true,hasTouch:true,reducedMotion:'reduce',locale:'en-US'}),page=await context.newPage();
 const calls=[],errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.addInitScript(()=>{localStorage.setItem('ironarabe.v2.playerName','Saved Alice');localStorage.setItem('ironarabe.sound.v1','false');});
 await page.route('https://*.supabase.co/**',async route=>{
  const request=route.request(),method=new URL(request.url()).pathname.split('/').pop(),payload=request.postDataJSON();assert.equal(method,'start_ironarabe_guest_play_v1','starting or retiring never submits a named score');calls.push(payload);
  await route.fulfill({json:{accepted:true,duplicate:false,start_id:payload.p_start_id,play_id:'00000000-0000-4000-8000-000000000001',game_slug:'ironarabe',client_version:payload.p_client_version}});
 });
 try{
  await page.clock.install();await page.goto(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await page.locator('#guestStartBtn').count(),0);assert.equal(await page.locator('#startBtn').count(),1);assert.equal(await page.locator('#playerNameInput').isVisible(),true,'the optional name is editable on the initial home screen');assert.equal(await page.inputValue('#playerNameInput'),'Saved Alice');
  assert.notEqual(await page.evaluate(()=>document.activeElement.id),'playerNameInput','home does not open the keyboard automatically');
  for(const viewport of [{width:402,height:874},{width:874,height:402}]){
   await page.setViewportSize(viewport);
   for(const language of languages){await switchLanguage(page,language);await page.evaluate(()=>scrollTo(0,0));const box=await page.locator('#startBtn').boundingBox();assert.ok(box.y>=0&&box.y+box.height<=viewport.height,`${language}: start is on the initial ${viewport.width}x${viewport.height} viewport`);}
   await switchLanguage(page,'ja');fs.mkdirSync(path.join(root,'test-artifacts'),{recursive:true});await page.screenshot({path:path.join(root,'test-artifacts',`${engine.name()}-${viewport.width}x${viewport.height}-home-name.png`),fullPage:true});
  }
  await page.fill('#playerNameInput','x'.repeat(21));await page.tap('#startBtn');assert.equal(await page.locator('body').getAttribute('data-phase'),'home');assert.ok((await page.locator('#nameError').innerText()).length);assert.equal(calls.length,0);
  await page.fill('#playerNameInput','  Alice 日本語  ');await page.locator('#playerNameInput').dispatchEvent('keydown',{key:'Enter',isComposing:true});assert.equal(await page.locator('body').getAttribute('data-phase'),'home','IME confirmation does not start a game');
  await page.locator('#playerNameInput').dispatchEvent('keydown',{key:'Enter',keyCode:229,isComposing:false});assert.equal(await page.locator('body').getAttribute('data-phase'),'home','Safari IME confirmation with keyCode 229 does not start a game');
  await page.locator('#playerNameInput').dispatchEvent('keydown',{key:'Enter',isComposing:false});assert.equal(await page.locator('body').getAttribute('data-phase'),'countdown','Enter starts directly from home');await page.locator('#startBtn').dispatchEvent('click');
  assert.notEqual(await page.evaluate(()=>document.activeElement.id),'playerNameInput','starting closes the input keyboard');await page.clock.runFor(3200);assert.equal(await page.locator('body').getAttribute('data-phase'),'playing');assert.equal(calls.length,0);assert.equal(await page.evaluate(()=>localStorage.getItem('ironarabe.v2.playerName')),'Alice 日本語');
  await page.tap('#retireBtn');assert.equal(await page.locator('body').getAttribute('data-phase'),'home');assert.equal(await page.inputValue('#playerNameInput'),'Alice 日本語');
  await page.fill('#playerNameInput','');await page.tap('#startBtn');assert.equal(await page.locator('body').getAttribute('data-phase'),'countdown','one start tap with an empty name enters countdown');await page.locator('#startBtn').dispatchEvent('click');await page.locator('#startBtn').dispatchEvent('click');assert.equal(calls.length,0,'counting waits for actual play');
  await page.clock.runFor(3200);assert.equal(calls.length,1,'repeated start controls count one actual play');assert.equal(calls[0].p_game_slug,'ironarabe');assert.ok(!('p_score' in calls[0])&&!('p_display_name' in calls[0]));await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('ironarabe.guestPlay.v1.')));await page.tap('#retireBtn');assert.equal(await page.inputValue('#playerNameInput'),'');
  await page.fill('#playerNameInput','');await page.tap('#startBtn');assert.equal(await page.locator('body').getAttribute('data-phase'),'countdown','empty optional name uses the same single start button for an anonymous play');await page.clock.runFor(3200);assert.equal(calls.length,2);assert.notEqual(calls[0].p_start_id,calls[1].p_start_id);await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.startsWith('ironarabe.guestPlay.v1.')));await page.tap('#retireBtn');assert.equal(await page.evaluate(()=>localStorage.getItem('ironarabe.v2.playerName')),'');
  assert.deepEqual(errors,[]);console.log(`PASS ${engine.name()} home name: direct start, optional/saved names, validation, IME, repeat taps, 15 languages and portrait/landscape`);
 }finally{await context.close();await browser.close();}
}
let visibilityDiagnosticSequence=0;
class ShareVisibilityFault extends Error{
 constructor(selector,reason){super(selector+' '+reason);this.selector=selector;this.reason=reason;}
}
async function requireShareVisibilityFault(check,selector,reason){
 try{await check();}
 catch(error){
  if(error instanceof ShareVisibilityFault&&error.selector===selector&&error.reason===reason)return;
  throw error;
 }
 assert.fail(selector+' did not report '+reason);
}
async function visibleShareAction(page,selector){
 const e=page.locator(selector);
 if(!await e.isVisible())throw new ShareVisibilityFault(selector,'not-visible');
 await e.scrollIntoViewIfNeeded();
 const a=await e.evaluate(el=>{
  const r=el.getBoundingClientRect(),epsilon=1;let opacity=1,unclipped=true;const ancestors=[];
  for(let n=el;n;n=n.parentElement){
   const style=getComputedStyle(n);opacity*=Number(style.opacity);
   if(n===el)continue;const p=n.getBoundingClientRect(),left=n===document.scrollingElement?0:p.left+n.clientLeft,top=n===document.scrollingElement?0:p.top+n.clientTop;ancestors.push({tag:n.tagName,id:n.id,overflowX:style.overflowX,overflowY:style.overflowY,left,top,w:n.clientWidth,h:n.clientHeight,scrollTop:n.scrollTop,scrolling:n===document.scrollingElement});
   if(/hidden|clip|scroll|auto/.test(style.overflowX))unclipped=unclipped&&r.left>=left-epsilon&&r.right<=left+n.clientWidth+epsilon;
   if(/hidden|clip|scroll|auto/.test(style.overflowY))unclipped=unclipped&&r.top>=top-epsilon&&r.bottom<=top+n.clientHeight+epsilon;
  }
  const hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
  return{rect:{x:r.x,y:r.y,w:r.width,h:r.height},ancestors,w:r.width,h:r.height,opacity,unclipped,viewport:r.left>=-epsilon&&r.top>=-epsilon&&r.right<=innerWidth+epsilon&&r.bottom<=innerHeight+epsilon,hit:hit===el||el.contains(hit),pointer:getComputedStyle(el).pointerEvents};
 });
 if(!a.unclipped||!a.viewport){console.error('VISIBILITY_DIAGNOSTIC',JSON.stringify({selector,metrics:a}));fs.mkdirSync(path.join(root,'test-artifacts'),{recursive:true});await page.screenshot({path:path.join(root,'test-artifacts',`visibility-failure-${page.context().browser().browserType().name()}-${await page.locator('body').getAttribute('data-phase')}-${++visibilityDiagnosticSequence}.png`),fullPage:true});}
 assert.ok(a.w>=44&&a.h>=44,selector+' target');if(!(a.opacity>0))throw new ShareVisibilityFault(selector,'zero-effective-opacity');assert.ok(a.viewport,selector+' full rect inside viewport');assert.ok(a.unclipped,selector+' full rect inside overflow ancestors');assert.notEqual(a.pointer,'none');assert.equal(a.hit,true);
}
async function adversarialShareVisibility(page,phase,engine){
 const selector=phase==='home'?'#homeXShare':'#resultXShare',ranking=phase==='home'?'#homeLabLink':'#resultLabLink',action=page.locator(selector);
 const probeError=Error('unrelated browser/scroll exception');
 await assert.rejects(()=>requireShareVisibilityFault(async()=>{throw probeError;},selector,'zero-effective-opacity'),error=>error===probeError);
 // Synthetic environmental faults show the limit of a clean CI, not the user's cause.
 const style=await page.addStyleTag({content:selector+' {display:none !important;}'});
 assert.equal(await action.count(),1);await assert.rejects(()=>visibleShareAction(page,selector));await visibleShareAction(page,ranking);
 fs.mkdirSync(path.join(root,'test-artifacts'),{recursive:true});await page.screenshot({path:path.join(root,'test-artifacts',`${engine.name()}-${phase}-synthetic-action-hidden.png`),fullPage:true});await style.evaluate(e=>e.remove());await visibleShareAction(page,selector);
 for(const [property,value] of [['display','none'],['opacity','0']])for(let repetition=0;repetition<2;repetition++){
  const readFault=()=>action.evaluate((e,p)=>{
   const parent=e.parentElement,style=getComputedStyle(parent);
   return {applied:parent.style.getPropertyValue(p),computed:style.getPropertyValue(p),parent:parent.className,
     transition:style.transitionProperty,animation:style.animationName,phase:document.body.dataset.phase};
  },property);
  const original=await action.evaluate((e,[p,v])=>{
   const parent=e.parentElement,style=parent.style, prior=parent.getAttribute('style');
   style.setProperty('transition','none','important');
   style.setProperty('animation','none','important');
   style.setProperty(p,v,'important');
   return prior;
  },[property,value]);
  const label=[engine.name(),phase,'ancestor-'+property,'try-'+(repetition+1)].join('/');
  try{
   // Prove the injected condition really affects the live element before using it as evidence.
   await page.waitForFunction(({selector,property,value})=>{
    const parent=document.querySelector(selector)?.parentElement;
    return parent&&getComputedStyle(parent).getPropertyValue(property)===value;
   },{selector,property,value},{polling:20,timeout:3000});
   const before=await readFault();
   try{
    assert.equal(before.computed,value,label+' fault active');
    const reason=property==='display'?'not-visible':'zero-effective-opacity';
    await requireShareVisibilityFault(()=>visibleShareAction(page,selector),selector,reason);
    assert.equal((await readFault()).computed,value,label+' fault survives sample');
   }catch(error){console.error('SHARE_FAULT_PROBE',JSON.stringify({label,before,after:await readFault()}));throw error;}
  } finally {
   await action.evaluate((e,prior)=>{if(prior===null)e.parentElement.removeAttribute('style');else e.parentElement.setAttribute('style',prior);},original);
  }
  await visibleShareAction(page,selector);
 }
 await action.evaluate(e=>{const wrap=document.createElement('div');wrap.style.cssText='overflow:hidden;height:'+(e.getBoundingClientRect().height-8)+'px';e.before(wrap);wrap.append(e);});await assert.rejects(()=>visibleShareAction(page,selector));await action.evaluate(e=>e.parentElement.replaceWith(e));
 await action.evaluate(e=>{e.dataset.originalStyle=e.getAttribute('style')||'';e.style.cssText='position:fixed;top:-8px;left:20px;width:180px;z-index:9999;margin:0';});assert.equal(await action.evaluate(e=>e.getBoundingClientRect().top),-8,'fault control actually crosses viewport edge');await assert.rejects(()=>visibleShareAction(page,selector));await action.evaluate(e=>{e.setAttribute('style',e.dataset.originalStyle);delete e.dataset.originalStyle});await visibleShareAction(page,selector);
 for(const viewport of [{width:393,height:852},{width:852,height:393}]){await page.setViewportSize(viewport);await visibleShareAction(page,selector);const enlarged=await page.addStyleTag({content:selector+' {font-size:200%;line-height:1.5;overflow-wrap:anywhere;}'});await visibleShareAction(page,selector);await visibleShareAction(page,ranking);await enlarged.evaluate(e=>e.remove());}
 console.log(JSON.stringify({adversarial:phase,engine:engine.name(),faultsDetected:['action-specific-hide','ancestor-display','ancestor-opacity','partial-clip','partial-offscreen'],viewports:['393x852','852x393'],enlargedText:'200%',userCause:'unconfirmed'}));
}
async function captureShareLayout(page,phase,language,engine){
 for(const viewport of [{width:402,height:874},{width:874,height:402}]){
  await page.setViewportSize(viewport);await visibleShareAction(page,phase==='home'?'#homeXShare':'#resultXShare');await visibleShareAction(page,phase==='home'?'#homeLabLink':'#resultLabLink');await bounds(page);
  fs.mkdirSync(path.join(root,'test-artifacts'),{recursive:true});await page.screenshot({path:path.join(root,'test-artifacts',`${engine.name()}-${phase}-${language}-${viewport.width}x${viewport.height}.png`),fullPage:true});
  const selector=phase==='home'?'#homeXShare':'#resultXShare';await openXDraft(page,selector);await blockedShareFallback(page,selector);
  if(phase==='result'){await resultActionsBeforeRanking(page);await visibleShareAction(page,'#againBtn');}
 }
}
async function blockedShareFallback(page,selector){
 await page.clock.runFor(501);
 assert.equal(await page.locator('#homeCopyBtn,#resultCopyBtn').count(),0);
 const text=shareLinkText(await page.locator(selector).getAttribute('data-share-url')),phase=await page.locator('body').getAttribute('data-phase'),score=await page.locator('#resultTime').textContent();
 await page.evaluate(()=>{window.__originalOpen=window.open;window.open=()=>null;});
 const waiting=page.waitForEvent('dialog'),tap=page.locator(selector).tap(),dialog=await waiting;
 assert.equal(dialog.type(),'prompt');assert.equal(dialog.defaultValue(),text);await dialog.dismiss();await tap;
 await page.evaluate(()=>{window.open=window.__originalOpen;delete window.__originalOpen;});
 assert.equal(await page.locator('body').getAttribute('data-phase'),phase);assert.equal(await page.locator('#resultTime').textContent(),score);
}
async function rebuiltInputAcceptance(page,selector){
 const button=page.locator(selector);
 assert.equal(await button.evaluate(e=>e.tagName),'BUTTON');assert.equal(await button.getAttribute('type'),'button');assert.equal(await button.getAttribute('href'),null);
 for(const key of ['Enter','Space']){
  await page.clock.runFor(501);await button.focus();const expected=shareLinkText(await button.getAttribute('data-share-url')),waiting=page.context().waitForEvent('page');await page.keyboard.press(key);const popup=await waiting;
  try{await popup.waitForURL('https://twitter.com/intent/tweet**');assert.equal(shareLinkText(popup.url()),expected);}finally{await popup.close();}
 }
 await page.clock.runFor(501);
 const evidence=await button.evaluate(e=>{
  const savedOpen=window.open,savedPrompt=window.prompt;let opens=0,prompts=0;
  window.open=()=>{opens++;return null};window.prompt=()=>{prompts++;return null};
  try{e.click();e.click();e.click();return{opens,prompts};}finally{window.open=savedOpen;window.prompt=savedPrompt;}
 });assert.deepEqual(evidence,{opens:1,prompts:1},'rapid repeated native activations create only one fallback');
}
async function resultActionsBeforeRanking(page){
 // Layout-only stress: actual network-state behavior remains covered by the
 // existing RPC suites. Keep original ranking nodes/handlers intact.
 for(const state of ['empty','loading','long']){
  await page.evaluate(state=>{
   const card=document.querySelector('.ranking-card');card.dataset.testState=state;
   for(const id of ['resultRankingStatus','resultRankingScroll','reloadRanking']){const el=document.getElementById(id);el.dataset.originalHidden=String(el.hidden);el.hidden=true;}
   const fixture=document.createElement('div');fixture.id='ranking-layout-fixture';
   fixture.textContent=state==='loading'?'Loading…':state==='long'?'長い名前 '.repeat(300):'';
   card.append(fixture);
  },state);
  await visibleShareAction(page,'#againBtn');await visibleShareAction(page,'#resultXShare');
  assert.equal(await page.evaluate(()=>{
   const ranking=document.querySelector('.ranking-card').getBoundingClientRect(),score=document.querySelector('#resultTime').getBoundingClientRect();
   return ['againBtn','resultXShare'].every(id=>{const r=document.getElementById(id).getBoundingClientRect();return r.top>=score.bottom&&r.bottom<=ranking.top;});
  }),true,'score → replay/X → ranking for '+state);
  await page.evaluate(()=>{document.getElementById('ranking-layout-fixture').remove();delete document.querySelector('.ranking-card').dataset.testState;for(const id of ['resultRankingStatus','resultRankingScroll','reloadRanking']){const el=document.getElementById(id);el.hidden=el.dataset.originalHidden==='true';delete el.dataset.originalHidden;}});
 }
}
async function xShareAcceptance(engine){
 const browser=await engine.launch({headless:true}),context=await safeContext(browser,{viewport:{width:402,height:874},isMobile:true,hasTouch:true,reducedMotion:'reduce',locale:'ja-JP',serviceWorkers:'block'}),page=await context.newPage(),calls=[],errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 // Fail closed for all external traffic before installing the explicit mock composer/RPC routes.
 await mockXComposer(context);
 await page.addInitScript(()=>{localStorage.setItem('ironarabe.language.v1','ja');localStorage.setItem('ironarabe.sound.v1','false');Object.defineProperty(navigator,'share',{value:async()=>{throw Error('Native sharing must not replace X sharing')},configurable:true});});
 await page.route('https://*.supabase.co/**',async route=>{const method=new URL(route.request().url()).pathname.split('/').pop(),payload=route.request().postDataJSON();calls.push({method,payload});if(method==='submit_score_once_shared_v1')await route.fulfill({json:[{accepted:true,was_duplicate:false,result_normalized_name:payload.p_display_name,result_display_name:'X Audit',result_first_score:9000,result_best_score:Math.min(100,payload.p_score),result_play_count:3,is_first_play:false,is_new_best:false}]});else if(method==='get_best_score_ranking')await route.fulfill({json:[{rank_no:1,display_name:'Existing name',best_score:100}]});else throw Error('Unexpected share-test RPC '+method);});
 async function blackButton(selector){assert.equal(await page.locator(selector).innerText(),'Xでシェア');assert.deepEqual(await page.locator(selector).evaluate(node=>({background:getComputedStyle(node).backgroundColor,color:getComputedStyle(node).color})),{background:'rgb(0, 0, 0)',color:'rgb(255, 255, 255)'});}
 try{
  await page.clock.install();await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await adversarialShareVisibility(page,'home',engine);await rebuiltInputAcceptance(page,'#homeXShare');
  const homeText='イロナラベ\n色の流れを見ながら、7×9のタイルを正しい場所へ並べよう。\n#イロナラベ #ゲーム制作\n'+gameUrl;
  assert.equal(shareLinkText(await page.locator('#homeXShare').getAttribute('data-share-url')),homeText);await blackButton('#homeXShare');assert.equal(await openXDraft(page,'#homeXShare'),homeText);
  for(const language of languages){await switchLanguage(page,language);await captureShareLayout(page,'home',language,engine);const text=shareLinkText(await page.locator('#homeXShare').getAttribute('data-share-url'));assert.match(await page.locator('#homeXShare').innerText(),/X/);assert.equal(text.split('\n').length,4);assert.equal(text.split('\n').at(-1),gameUrl);assert.equal(text.split(gameUrl).length-1,1);assert.ok(text.includes('7×9'));assert.ok(!/\{\d+\}/.test(text));}
  await switchLanguage(page,'ja');await page.fill('#playerNameInput','X Audit');await page.tap('#startBtn');await page.clock.runFor(4200);await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));
  assert.equal(await page.evaluate(()=>{const original=window.open;let calls=0;window.open=()=>{calls++;return null};try{document.getElementById('homeXShare').click();document.getElementById('resultXShare').click();return calls;}finally{window.open=original;}}),0,'inactive home/result controls do not open during play');
  const stage=await page.locator('#stageDisplay').innerText(),title=await page.locator('#stageDisplay').getAttribute('title'),submitted=page.waitForResponse(response=>response.url().endsWith('/submit_score_once_shared_v1'));
  await page.evaluate(board=>{for(let i=0;i<board.length;i++)if(board[i]!==i){const j=board.indexOf(i);document.querySelector(`.tile[data-pos="${i}"]`).click();document.querySelector(`.tile[data-pos="${j}"]`).click();[board[i],board[j]]=[board[j],board[i]];}},boardFixture.slice());await submitted;await finishArtwork(page);assert.equal(await page.locator('body').getAttribute('data-phase'),'result');
  const score=calls.find(call=>call.method==='submit_score_once_shared_v1').payload.p_score,resultText=`イロナラベ\nSTAGE ${stage}「${title}」を${(score/100).toFixed(2)}秒・操作49回でクリア！\n#イロナラベ #ゲーム制作\n${gameUrl}`;
  await blackButton('#resultXShare');assert.equal(await openXDraft(page,'#resultXShare'),resultText);
  await adversarialShareVisibility(page,'result',engine);await rebuiltInputAcceptance(page,'#resultXShare');
  for(const language of languages){await switchLanguage(page,language);await captureShareLayout(page,'result',language,engine);const text=shareLinkText(await page.locator('#resultXShare').getAttribute('data-share-url'));assert.match(await page.locator('#resultXShare').innerText(),/X/);assert.ok(text.includes(new Intl.NumberFormat(language,{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:false}).format(score/100)));assert.equal(text.split('\n').at(-1),gameUrl);assert.ok(!/\{\d+\}/.test(text));}
  await switchLanguage(page,'ja');fs.mkdirSync(path.join(root,'test-artifacts'),{recursive:true});await page.screenshot({path:path.join(root,'test-artifacts',`${engine.name()}-x-share-result.png`),fullPage:true});assert.equal(calls.filter(call=>call.method==='submit_score_once_shared_v1').length,1,'sharing never resubmits the score');await page.tap('#againBtn');assert.equal(await page.locator('body').getAttribute('data-phase'),'home');assert.equal(calls.filter(call=>call.method==='submit_score_once_shared_v1').length,1,'replay action does not submit the previous result again');assert.deepEqual(errors,[]);console.log(`PASS ${engine.name()} X sharing: exact home text, live result, black/white buttons, 15 locales and intercepted composer popups`);
 }finally{await context.close();await browser.close();}
}
async function scoreQueueAcceptance(engine){
 const browser=await engine.launch({headless:true}),page=await browser.newPage({locale:'ja-JP',reducedMotion:'reduce'}),calls=[],ledger=new Map(),errors=[];let offline=true,invalidRanking=false;
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('https://*.supabase.co/**',async route=>{
  const method=new URL(route.request().url()).pathname.split('/').pop(),p=route.request().postDataJSON();
  if(method==='submit_score_once_shared_v1'){
   calls.push(p);ledger.set(p.p_submission_id,p);
   if(offline)return route.fulfill({status:503,json:{message:'lost acknowledgement'}});
   return route.fulfill({json:[{accepted:true,was_duplicate:true,result_normalized_name:p.p_display_name,result_display_name:p.p_display_name,result_first_score:p.p_score,result_best_score:p.p_score,result_play_count:1,is_first_play:true,is_new_best:true}]});
  }
  assert.equal(method,'get_best_score_ranking');return route.fulfill({json:invalidRanking?[{display_name:'missing rank',best_score:100}]:[]});
 });
 try{
  await page.clock.install();await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.selectOption('#languageSelect','ja');await page.fill('#playerNameInput','Captured Alice');await page.click('#startBtn');await page.clock.runFor(4200);await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));
  const sent=page.waitForResponse(r=>r.url().endsWith('/submit_score_once_shared_v1'));
  await page.evaluate(board=>{for(let i=0;i<board.length;i++)if(board[i]!==i){const j=board.indexOf(i);document.querySelector(`.tile[data-pos="${i}"]`).click();document.querySelector(`.tile[data-pos="${j}"]`).click();[board[i],board[j]]=[board[j],board[i]];}},boardFixture.slice());
  await sent;await finishArtwork(page);await page.locator('#retryScore').waitFor({state:'visible'});const share=await page.locator('#resultXShare').getAttribute('data-share-url');
  await page.evaluate(()=>localStorage.setItem('ironarabe.v2.playerName','Later Bob'));
  offline=false;await page.reload();await page.waitForFunction(()=>document.body.dataset.phase==='result'&&document.querySelector('#rankNote').textContent.includes('登録しました'));
  assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);assert.equal(ledger.size,1);assert.equal(await page.locator('#recordNameDisplay').innerText(),'Captured Alice');assert.equal(await page.locator('#resultXShare').getAttribute('data-share-url'),share);
  await switchLanguage(page,'en');await page.click('#reloadRanking');assert.equal(calls.length,2);assert.deepEqual(errors,[]);
  invalidRanking=true;await page.click('#reloadRanking');await page.waitForFunction(()=>document.querySelector('#resultRankingStatus').classList.contains('err'));invalidRanking=false;
  await page.reload();assert.equal(calls.length,2);assert.equal(await page.locator('body').getAttribute('data-phase'),'home');
  await page.selectOption('#languageSelect','ja');await page.fill('#playerNameInput','Quota');await page.evaluate(()=>{window.originalSet=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.startsWith('ironarabe:score-pending:'))throw new DOMException('quota','QuotaExceededError');return window.originalSet.call(this,k,v)}});await page.click('#startBtn');await page.clock.runFor(4200);await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));
  await page.evaluate(board=>{for(let i=0;i<board.length;i++)if(board[i]!==i){const j=board.indexOf(i);document.querySelector(`.tile[data-pos="${i}"]`).click();document.querySelector(`.tile[data-pos="${j}"]`).click();[board[i],board[j]]=[board[j],board[i]];}},boardFixture.slice());await finishArtwork(page);assert.equal(calls.length,2);assert.match(await page.locator('#rankNote').innerText(),/端末に記録を保存できません/);const original=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('ironarabe.tab-completion.v1')).pendingPayload);
  await page.reload();
  assert.equal(calls.length,2,'restoring a tab-only backup requires an explicit retry');
  await page.click('#retryScore');await page.waitForFunction(()=>document.querySelector('#rankNote').textContent.includes('登録しました'));assert.equal(calls.length,3);assert.deepEqual(calls.at(-1),original);assert.deepEqual(errors,[]);
  console.log(`PASS ${engine.name()} lost score ACK/reload/quota/malformed ranking: durable receipt, immutable result, no duplicate, no production writes`);
 }finally{await browser.close();}
}
// Exercise recovery through real UI events. Only ranking traffic and the browser's
// decision to require a fresh gesture for audio are substituted.
async function completionRecoveryAcceptance(engine) {
 const browser = await engine.launch();
 const context = await safeContext(browser, {viewport:{width:402,height:700},isMobile:true,hasTouch:true,reducedMotion:'reduce',locale:'ja'});
 const errors = [], submissions = [];
 let online = false, guests = 0;
 await context.route('https://*.supabase.co/**', async route => {
   const method = new URL(route.request().url()).pathname.split('/').pop(), q = route.request().postDataJSON();
   if (method === 'get_best_score_ranking') return route.fulfill({json:[]});
   if (method === 'start_ironarabe_guest_play_v1') {
     guests++;
     return route.fulfill({json:{accepted:true,start_id:q.p_start_id,play_id:'00000000-0000-4000-8000-000000000001',game_slug:q.p_game_slug,client_version:q.p_client_version}});
   }
   assert.equal(method,'submit_score_once_shared_v1');
   submissions.push(q);
   if (!online) return route.fulfill({status:503,json:{}});
   return route.fulfill({json:[{accepted:true,was_duplicate:false,result_normalized_name:q.p_display_name,result_display_name:q.p_display_name,result_first_score:q.p_score,result_best_score:q.p_score,result_play_count:1,is_first_play:true,is_new_best:false}]});
 });
 await context.addInitScript(() => {
   const Native = window.AudioContext || window.webkitAudioContext;
   window.AudioContext = class extends Native {
     constructor(...args) { super(...args); window.testAudio = this; }
     resume() { return window.denyResume ? Promise.reject(new Error('gesture required')) : super.resume(); }
   };
   document.addEventListener('pointerdown', event => {
     if (event.target.id === 'resumeSoundBtn') window.denyResume = false;
   }, true);
 });
 const page = await context.newPage();
 page.on('pageerror',error=>errors.push(error.message));
 const artwork = page.locator('#completionArtwork > .tile'), dialog = page.locator('#completionDialog');
 async function solve(name) {
   await page.fill('#playerNameInput',name);
   await page.tap('#startBtn');
   await page.clock.runFor(3800);
   await page.clock.pauseAt(await page.evaluate(()=>Date.now()+100));
   await page.evaluate(board => {
     const tiles = document.getElementById('board').children;
     for (let i=0; i<board.length; i++) {
       const j = board.indexOf(i);
       if (j===i) continue;
       tiles[i].click(); tiles[j].click();
       [board[i],board[j]] = [board[j],board[i]];
     }
   },boardFixture.slice());
   assert.equal(await dialog.isVisible(),true);
 }
 try {
   await page.clock.install();
   await page.goto(`http://127.0.0.1:${server.address().port}/`);
   await solve('前の人');
   await page.clock.runFor(800);
   const stoppedAt = await artwork.count();
   await page.evaluate(async()=>{ window.denyResume=true; await window.testAudio.suspend(); window.dispatchEvent(new Event('pageshow')); });
   await page.clock.runFor(4500);
   assert.equal(await artwork.count(),stoppedAt,'an interrupted context must not consume the remaining notes');
   assert.equal(await page.locator('#resumeSoundBtn').isVisible(),true);
   await page.tap('#resumeSoundBtn');
   await page.waitForFunction(()=>window.testAudio.state==='running');
   await page.keyboard.down('Enter');
   await page.clock.runFor(4100);
   assert.equal(await artwork.count(),63);
   await page.keyboard.down('Enter');
   assert.equal(await dialog.isVisible(),true,'a held key cannot accept the newly available action');
   await page.keyboard.up('Enter');
   await page.locator('#viewScoreBtn').focus();
   await page.keyboard.press('Enter');
   assert.equal(await page.locator('body').getAttribute('data-phase'),'result');
   await page.tap('#againBtn');

   await solve('');
   await page.clock.runFor(800);
   const guestStage = await page.locator('#completionStage').textContent(), guestTime = await page.locator('#timeDisplay').textContent();
   const placed = await artwork.count();
   online = true;
   const previousAck = page.waitForResponse(r=>r.url().includes('submit_score_once_shared_v1') && r.ok());
   await page.reload();
   await previousAck;
   assert.equal(await dialog.isVisible(),true);
   assert.equal(await artwork.count(),placed);
   assert.equal(await page.locator('#completionStage').textContent(),guestStage);
   assert.equal(await page.locator('#timeDisplay').textContent(),guestTime);
   await page.tap('#continueSilentBtn');
   await page.clock.runFor(5000);
   assert.equal(await artwork.count(),63);
   const finishedColors = await artwork.evaluateAll(tiles=>tiles.map(tile=>tile.style.backgroundColor));
   await page.reload();
   assert.deepEqual(await artwork.evaluateAll(tiles=>tiles.map(tile=>tile.style.backgroundColor)),finishedColors);
   await page.tap('#viewScoreBtn');
   assert.equal(await page.locator('#resultTime').textContent(),guestTime+'秒');
   assert.match(await page.locator('#recordNameDisplay').textContent(),/名前なし/);
   assert.equal(guests,1);
   assert.equal(submissions.length,2);
   assert.deepEqual(submissions[0],submissions[1],'only the old immutable score is retried');
   await page.tap('#againBtn');

   await page.evaluate(()=>{
     const original=Storage.prototype.setItem;
     Storage.prototype.setItem=function(key,value){
       if(this===sessionStorage && key==='ironarabe.tab-completion.v1') throw new DOMException('quota','QuotaExceededError');
       return original.call(this,key,value);
     };
     history.replaceState({other:'preserved'},'');
   });
   await solve('今回の人');
   await page.waitForFunction(()=>document.getElementById('rankNote').textContent.includes('登録しました'));
   await page.clock.runFor(4200);
   const namedTime = await page.locator('#timeDisplay').textContent();
   await page.reload();
   assert.equal(await artwork.count(),63);
   await page.tap('#viewScoreBtn');
   assert.equal(await page.locator('#recordNameDisplay').textContent(),'今回の人');
   assert.equal(await page.locator('#resultTime').textContent(),namedTime+'秒');
   assert.equal(await page.locator('#namePlayCountDisplay').textContent(),'1回');
   assert.equal(submissions.length,3,'restoring a confirmed score cannot submit it again');
   assert.deepEqual(await page.evaluate(()=>history.state),{other:'preserved'});
   await page.tap('#againBtn');
   online=false;
   await solve('別タブ');
   await finishArtwork(page);
   await page.locator('#retryScore').waitFor({state:'visible'});
   online=true;
   const other=await context.newPage();
   await other.goto(page.url());
   await page.waitForFunction(()=>document.getElementById('rankNote').textContent.includes('登録しました'));
   assert.equal(await page.locator('#retryScore').isVisible(), false);
   assert.deepEqual(submissions.at(-1),submissions.at(-2));
   assert.equal(submissions.length,5);
   await other.close();
   assert.deepEqual(errors,[]);
   console.log(`PASS ${engine.name()} completion recovery: interrupted sound, held Enter, exact partial/finished guest art, old score isolation and confirmed named receipt`);
 } finally {
   await context.close();
   await browser.close();
 }
}
(async()=>{await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));try{
 const engines=process.env.BROWSER_ENGINES==='chromium'?[chromium]:[chromium,webkit],suite=process.env.BROWSER_SUITE;
 if(!suite || suite==='completion'){for(const engine of engines)await completionRecoveryAcceptance(engine);if(suite)return;}
 if(suite==='failure'){for(const engine of engines)await failureAcceptance(engine);return;}
 if(suite==='score-queue'){for(const engine of engines)await scoreQueueAcceptance(engine);return;}
 if(suite==='x-share'){for(const engine of engines)await xShareAcceptance(engine);return;}
 if(suite==='home-start'){for(const engine of engines)await homeStartAcceptance(engine);return;}
 if(suite!=='guest'&&suite!=='stage-pack')for(const engine of engines)for(const viewport of [{width:402,height:874},{width:874,height:402}])await acceptance(engine,viewport,viewport.width===874);
 if(suite!=='guest'&&suite!=='stage-pack')for(const engine of engines)await failureAcceptance(engine);
 if(suite!=='stage-pack')for(const engine of engines)for(const viewport of [{width:402,height:874},{width:874,height:402}])await guestAcceptance(engine,viewport);
 if(suite!=='stage-pack')for(const engine of engines)await guestRecoveryAcceptance(engine);
 if(suite!=='guest')for(const engine of engines)for(const viewport of [{width:402,height:700},{width:874,height:402}])await stagePackAcceptance(engine,viewport);
 if(!suite)for(const engine of engines)await homeStartAcceptance(engine);
 if(!suite)for(const engine of engines)await xShareAcceptance(engine);
 if(!suite)for(const engine of engines)await scoreQueueAcceptance(engine);
}finally{server.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
