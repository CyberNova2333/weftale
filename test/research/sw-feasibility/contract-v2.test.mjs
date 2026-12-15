// 逻辑测试不代表浏览器实际执行 CSP。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const [shell,trust,...workers]=process.argv.slice(2);
let count=0, handlers;
function check(name,condition){assert.ok(condition,name);count++;console.log('PASS',name);}
function load(path){
  handlers=new Map();
  vm.runInNewContext(readFileSync(path,'utf8'),{URL,Response,self:{location:{origin:trust},addEventListener:(key,fn)=>handlers.set(key,fn),skipWaiting(){},clients:{claim:async()=>{}}}});
  check('lifecycle handlers installed', ['install','activate','fetch','message'].every(key=>handlers.has(key)));
}
async function request(path,{method='GET',mode='navigate',destination='iframe',origin=trust}={}){
  let response;
  handlers.get('fetch')({request:{url:origin+path,method,mode,destination},respondWith:value=>{assert.equal(response,undefined);response=value;}});
  return await response;
}
async function document(v,generation){
  const r=await request('/protected/'+v+'/trust');
  check('g'+generation+': '+v+' document',r.status===200);
  check('exact ancestor policy',r.headers.get('content-security-policy')==="default-src 'none'; script-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors "+shell);
  check('no-store + nosniff',r.headers.get('cache-control')==='no-store'&&r.headers.get('x-content-type-options')==='nosniff');
  check('exact version header',r.headers.get('x-lab-version')===v&&r.headers.get('x-lab-generation')===String(generation));
  check('document binds matching script',(await r.text()).includes('/protected/'+v+'/ui.js'));
  const js=await request('/protected/'+v+'/ui.js',{mode:'no-cors',destination:'script'});
  check('same version UI script',js.status===200&&js.headers.get('x-lab-version')===v&&js.headers.get('content-type').startsWith('text/javascript'));
  check('UI binds version',(await js.text()).includes('const version="'+v+'"'));
}
load(workers[0]);
await document('v1',1);
for(const [name,path,opts] of [
  ['top-level','/protected/v1/trust',{destination:'document'}],
  ['non-navigation','/protected/v1/trust',{mode:'cors',destination:''}],
  ['query','/protected/v1/trust?x=1',{}],
  ['script as document','/protected/v1/ui.js',{}],
  ['document as script','/protected/v1/trust',{mode:'no-cors',destination:'script'}],
  ['unavailable version','/protected/v2/trust',{}],
  ['unknown version','/protected/v99/trust',{}],
  ['non-GET','/protected/v1/trust',{method:'POST'}],
  ['unknown protected resource','/protected/v1/unknown.js',{}]
])check(name+' fails closed',(await request(path,opts)).status===404);
check('no cross-origin interception',await request('/protected/v1/trust',{origin:'https://example.test'})===undefined);
check('normal bootstrap left to static host',await request('/bootstrap.html')===undefined);
load(workers[1]);
await document('v1',2);
await document('v2',2);
load(workers[2]);
check('retired document denied',(await request('/protected/v1/trust')).status===404);
check('retired script denied',(await request('/protected/v1/ui.js',{mode:'no-cors',destination:'script'})).status===404);
await document('v2',3);
console.log('NODE CONTRACT ASSERTIONS PASSED:',count);
