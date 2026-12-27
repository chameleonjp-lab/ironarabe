const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const html=fs.readFileSync(path.join(__dirname,'../tools/difficulty-lab.html'),'utf8');
const start='  function tick(sessionToken, candidateId) {';
const end='\n  function renderBoard() {';
assert.equal(html.split(start).length,2);
const a=html.indexOf(start), z=html.indexOf(end,a);
assert.ok(z>a);
const source=html.slice(a,z);

function fixture(){
  const state={sessionToken:1,phase:'play',isPlaying:true,isCleared:false,current:{candidateId:'c'},startAt:0,rafId:null};
  let value='0.00',writes=0,raf=0,clock=0,ms=0;
  const node={get textContent(){return value;},set textContent(v){writes++;value=v;}};
  const ctx=vm.createContext({state,$:id=>{assert.equal(id,'time');return node;},performance:{now(){clock++;return ms;}},requestAnimationFrame:fn=>{assert.equal(typeof fn,'function');return ++raf;}});
  vm.runInContext(source,ctx);
  return {state,go(n,token=1,id='c'){ms=n;ctx.tick(token,id);return value;},drift(v){value=v;},stats(){return {writes,raf,clock};}};
}
test('timer only writes a changed displayed value while preserving each clock read and RAF reservation',()=>{
 const f=fixture();
 assert.deepEqual([0,1,4,6,8,10,14,16,20].map(n=>f.go(n)),['0.00','0.00','0.00','0.01','0.01','0.01','0.01','0.02','0.02']);
 assert.deepEqual(f.stats(),{writes:2,raf:9,clock:9});assert.equal(f.state.rafId,9);
});
test('all early return predicates preserve the no-clock and no-RAF contract',()=>{
 for(const patch of [{sessionToken:2},{phase:'home'},{isPlaying:false},{isCleared:true},{current:null},{current:{candidateId:'other'}},{startAt:null}]){
  const f=fixture();Object.assign(f.state,patch);f.state.rafId=42;
  assert.equal(f.go(10),'0.00');assert.deepEqual(f.stats(),{writes:0,raf:0,clock:0});assert.equal(f.state.rafId,null);
 }
});
test('the current displayed value is read again and stale text is restored',()=>{
 const f=fixture();f.go(10);f.drift('stale');assert.equal(f.go(10),'0.01');
 assert.deepEqual(f.stats(),{writes:2,raf:2,clock:2});
});
