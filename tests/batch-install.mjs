import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';
import {unzipSync,strFromU8} from 'fflate';
import assert from 'node:assert/strict';
import {shortConversation} from './api-fixture.mjs';
const ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']});
try{
 const cdp=await ctx.browser().newBrowserCDPSession();
 await mkdir('artifacts/batch',{recursive:true});
 await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:resolve('artifacts/batch')});
 const page=ctx.pages()[0];
 let fail=false,projectReads=0;
 const item=(id,title)=>({id,title,update_time:'2026-12-17T10:00:00Z'});
 await ctx.route('https://chatgpt.com/**',async r=>{
  const u=new URL(r.request().url()),p=u.pathname;
  let json; if(p.endsWith('/g-p-demo/conversations'))projectReads++;
  if(p==='/api/auth/session')json={accessToken:'example'};
  else if(p.endsWith('/sidebar'))json={items:[{gizmo:{gizmo:{id:'g-p-demo'}}}],cursor:null};
  else if(p.endsWith('/g-p-demo/conversations'))json=u.searchParams.get('cursor')==='0'?{items:[item('a','固件升级方案')],cursor:'page2'}:{items:[item('b','固件升级方案')],cursor:null};
  else if(p.endsWith('/conversations'))json={items:[item('c','远程控制软件对比'),item('d','学习笔记整理'),item('e','蓝牙通信优化')],total:3};
  else if(fail&&p.endsWith('/conversation/b'))return r.fulfill({status:404});
  else if(p.includes('/conversation/'))json=shortConversation();
  else return r.fulfill({contentType:'text/html; charset=utf-8',body:'<aside><a href="/g/g-p-demo-stm32/project">STM32 开发</a></aside><main><div data-message-author-role="assistant">示例</div></main>'});
  await r.fulfill({json});
 });
 if(process.argv[3]==='deepseek'){
  await ctx.route('https://chat.deepseek.com/**',r=>r.fulfill({contentType:'text/html',body:'<aside><a href="/a/chat/s/a">A</a><a href="/a/chat/s/b">B</a></aside><div class="ds-message">Q</div><div class="ds-message"><div class="ds-markdown">A</div></div>'}));
  await page.goto('https://chat.deepseek.com/a/chat/s/test');
 }else await page.goto('https://chatgpt.com/c/test');
 await page.setViewportSize({width:1100,height:800});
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

 await page.waitForTimeout(1600);
 const batch=page.frames().find(f=>f.url().includes('batch.html'));
 assert.ok(batch);
 await batch.waitForSelector('#rows .row',{timeout:4000});
 await batch.evaluate(()=>location.reload());
 await batch.waitForSelector('#rows .row',{timeout:5000});
 assert.equal(await batch.locator('#rows .row').count(),3);
}finally{await ctx.close()}
