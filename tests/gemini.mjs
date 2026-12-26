import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';
import {unzipSync,strFromU8} from 'fflate';
import assert from 'node:assert/strict';
import {createServer} from 'node:https';
import {execFileSync} from 'node:child_process';
const pem=execFileSync('openssl',['req','-config',process.platform==='win32'?'NUL':'/dev/null','-x509','-newkey','rsa:2048','-nodes','-subj','/CN=gemini.google.com','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
const server=createServer({key:pem,cert:pem},(req,res)=>{
 res.setHeader('Content-Type','text/html; charset=utf-8');
 if(req.url==='/u/1/notebook/demo')return res.end('<main><a href="/app/bbb">BBB</a><a href="/app/ccc">CCC</a></main>');
 res.end(`<style>user-query,model-response{display:contents}</style><title>Gemini</title><nav><a href="/notebook/new"><mat-icon>add_2</mat-icon> 新建笔记本</a><a href="/notebook/demo"><mat-icon>notebook</mat-icon> 设计</a><a href="/u/1/app/aaa">AAA</a><a href="/app/bbb">BBB</a></nav>
 <user-query><div class="query-text">问题一</div></user-query><model-response><model-thoughts>隐藏思考</model-thoughts><message-content><p>回答一</p></message-content></model-response>
 <user-query-content><div class="query-text">问题二</div></user-query-content><response-container><message-content><pre><code>hello</code></pre><p>回答二${req.url}</p></message-content></response-container>`);
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
server.unref();
const ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],ignoreHTTPSErrors:true,args:['--no-proxy-server','--host-resolver-rules=MAP gemini.google.com 127.0.0.1:'+server.address().port+', MAP * ~NOTFOUND','--enable-unsafe-extension-debugging']});
try{
 const cdp=await ctx.browser().newBrowserCDPSession();
 await mkdir('artifacts/batch',{recursive:true});
 await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:resolve('artifacts/batch')});
 const page=ctx.pages()[0];

 await page.goto('https://gemini.google.com/u/1/app/aaa');
 await cdp.send('Extensions.loadUnpacked',{path:resolve(process.argv[2]||'dist')});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
 const extensionId=new URL(worker.url()).host;
 const {targetInfos}=await cdp.send('Target.getTargets',{filter:[{type:'tab',exclude:false}]});
 await cdp.send('Extensions.triggerAction',{id:extensionId,targetId:targetInfos.find(t=>t.url===page.url()).targetId});
 const popupUrl=new URL('popup.html',worker.url()).href;
 let target;
 for(let i=0;i<60&&!target;i++){
  target=(await cdp.send('Target.getTargets',{filter:[{}]})).targetInfos.find(t=>t.type==='page'&&t.url===popupUrl);
  await page.waitForTimeout(80);
 }
 const {sessionId}=await cdp.send('Target.attachToTarget',{targetId:target.targetId,flatten:false});
 await cdp.send('Target.sendMessageToTarget',{sessionId,message:JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:"let t=setInterval(()=>{const b=document.querySelector('#batch:enabled');if(b){clearInterval(t);b.click()}},50)"}})});
 await page.waitForSelector('ck-batch-modal',{state:'attached',timeout:5000});
 assert.equal(ctx.pages().length,1);
 const ui=(selector,action='')=>worker.evaluate(async([selector,action])=>{
  const [tab]=await chrome.tabs.query({active:true,currentWindow:true});
  const [result]=await chrome.scripting.executeScript({target:{tabId:tab.id},args:[selector,action],func:(selector,action)=>{
   const root=chrome.dom.openOrClosedShadowRoot(document.querySelector('ck-batch-modal'));
   const node=root.querySelector(selector);
   if(!node)throw Error(selector+' missing '+root.textContent.slice(-300));
   if(action==='click')node.click();
   if(action==='md'){node.value='md';node.dispatchEvent(new Event('change'))}
   return node.innerText;
  }});
  return result.result;
 },[selector,action]);
 await page.waitForTimeout(400);
 assert.match(await ui('#rows'),/AAA/);
 assert.doesNotMatch(await ui('#groups'),/新建笔记本|notebook|add_2|普通对话/);
 await page.locator('#chatkeeper-widget #launcher').evaluate(b=>b.click());
 await page.locator('#chatkeeper-widget #questions li').first().waitFor();
 assert.equal(await page.locator('#chatkeeper-widget #questions li').count(),2);
 await ui('[aria-label="全选 设计"]','click');
 await ui('[aria-label="全选 设计"]','click');
 for(let i=0;i<40&&(await ui('#groups')).includes('…');i++)await page.waitForTimeout(250);
 assert.match(await ui('#selected'),/0/);
 await ui('[aria-label="全选 设计"]','click');
 for(let i=0;i<40&&!(await ui('#selected')).includes('2');i++)await page.waitForTimeout(250);
 assert.match(await ui('#selected'),/2/,await ui('#feedback'));
 for(const format of ['html','md']){
  if(format==='md')await ui('#format','md');
  const done=page.waitForEvent('download',{timeout:25000});
  await ui('#run','click');
  const file=await done.catch(async e=>{console.log(await ui('#feedback'),await ui('#activity'),ctx.pages().map(p=>p.url()));throw e});
  await file.path(); const archive=unzipSync(await readFile(resolve('artifacts/batch',file.suggestedFilename())));
  console.log(Object.keys(archive));
  assert.equal(Object.keys(archive).length,3);
  for(const id of ['bbb','ccc']){
   const body=strFromU8(archive['设计/'+id.toUpperCase()+'.'+format]);
   for(const part of ['问题一','问题二','回答一','回答二/u/1/app/'+id,'hello'])assert.ok(body.includes(part),part);
   assert.ok(!body.includes('隐藏思考'));
  }
 }
 const count=()=>worker.evaluate(async()=> (await chrome.storage.local.get('supportPreferences')).supportPreferences?.successes);
 for(let i=0;i<30 && await count()!==2;i++)await page.waitForTimeout(100);
 assert.equal(await count(),2,'one confirmed success per ZIP');
 await page.keyboard.press('Escape');
 await page.locator('ck-batch-modal').waitFor({state:'detached'});
 await page.locator('#chatkeeper-widget #download-format').selectOption('md');
 await page.locator('#chatkeeper-widget #download').click();
 await page.waitForFunction(()=>document.querySelector('#chatkeeper-widget').shadowRoot.querySelector('#download').disabled===false,null,{timeout:12000});
 const latest=await worker.evaluate(async()=> (await chrome.downloads.search({orderBy:['-startTime'],limit:1}))[0]);
 assert.match(latest.filename,/\.md$/);
 assert.ok((await readFile(latest.filename,'utf8')).includes('回答二/u/1/app/aaa'));
 for(let i=0;i<30 && await count()!==3;i++)await page.waitForTimeout(100);
 assert.equal(await count(),3,'one more confirmed success for the single file');
 console.log('Gemini single OK');
}finally{await ctx.close();server.close()}
