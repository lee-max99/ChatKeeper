import {chromium} from 'playwright';
import {resolve} from 'node:path';
import {readFile,mkdir} from 'node:fs/promises';
import {unzipSync,strFromU8} from 'fflate';
import assert from 'node:assert/strict';

const ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']});
try{
 const cdp=await ctx.browser().newBrowserCDPSession();
 await cdp.send('Extensions.loadUnpacked',{path:resolve('dist')});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
 await mkdir('artifacts/batch',{recursive:true});
 await cdp.send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:resolve('artifacts/batch')});
 const page=ctx.pages()[0];
 await ctx.route('https://chat.deepseek.com/**',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:`
 <title>算法笔记 - DeepSeek</title>
 <aside><a href="/a/chat/s/one">算法笔记</a><a href="/a/chat/s/two">排序示例</a></aside>
 <div class="ds-message">第一问</div><div class="ds-message" style="height:1000px"><div class="ds-markdown">回答 ${r.request().url().split('/').pop()}</div></div>
 <div class="ds-message">第二问</div><div class="ds-message" style="height:950px"><div><img src="data:,icon">22 个网页</div><span>思考过程</span><div class="ds-think-content"><div class="ds-markdown">内部草稿</div></div><div class="ds-markdown">第二答<a href="https://example.org/">参考正文</a><img src="data:,icon"></div></div>`}));
 let pages=0, lists=0, histories=0;
 ctx.on('page',()=>pages++);
 await ctx.route('https://chat.deepseek.com/api/v0/**',r=>{
  const u=new URL(r.request().url());
  assert.equal(r.request().headers().authorization,'Bearer fixture');
  let biz_data;
  if(u.pathname.endsWith('fetch_page')){
   lists++;
   const second=u.searchParams.has('lte_cursor.updated_at');
   biz_data={chat_sessions:[second?{id:'two',title:'排序示例',updated_at:100}:{id:'one',title:'算法笔记',updated_at:200}],has_more:!second};
  }else{
   histories++;
   const id=u.searchParams.get('chat_session_id');
   const chat_messages=Array.from({length:16},(_,i)=>({message_id:i+1,parent_id:i||null,role:i%2?'ASSISTANT':'USER',fragments:i%2?[{type:'THINK',content:'内部草稿'},{type:'RESPONSE',content:i===3?'第二答 参考正文':'回答 '+id+' '+((i+1)/2)}]:[{type:'REQUEST',content:i===2?'第二问':'提问'+i}]}));
   chat_messages.push({message_id:17,parent_id:15,role:'ASSISTANT',content:'旧分支'});
   biz_data={chat_messages,chat_session:{id,current_message_id:16}};
  }
  return r.fulfill({json:{code:0,data:{biz_code:0,biz_data}}});
 });
 await page.goto('https://chat.deepseek.com/a/chat/s/one');
 await page.evaluate(()=>localStorage.setItem('userToken',JSON.stringify({value:'fixture'})));
 page.setDefaultTimeout(6000);
 await page.locator('#chatkeeper-widget #launcher').click();
 const questions=page.locator('#chatkeeper-widget .question-button');
 await questions.nth(1).click();
 await page.waitForFunction(()=>scrollY>500);
 assert.equal(await questions.count(),2);
 const widget=page.locator('#chatkeeper-widget');
 await widget.locator('#select-mode').click();
 await page.waitForFunction(()=>document.querySelector('#chatkeeper-widget').shadowRoot.querySelector('#questions input')?.value==='1');
 await widget.locator('#questions input').nth(1).check();
 await widget.locator('#download-format').selectOption('md');
 await widget.locator('#download').click();
 await page.waitForFunction(()=>document.querySelector('#chatkeeper-widget').shadowRoot.querySelector('#download-status').textContent.startsWith('已保存：'));
 const selected=await worker.evaluate(async()=> (await chrome.downloads.search({orderBy:['-startTime'],limit:1}))[0]);
 const markdown=await readFile(selected.filename,'utf8');
 assert.match(markdown,/第二问[\s\S]*第二答/);
 assert.doesNotMatch(markdown,/第一问|媒体文件|资源未嵌入|22 个网页|内部草稿|思考过程/);
 assert.match(markdown,/参考正文/);
 await widget.locator('#minimize').click();
 await page.setViewportSize({width:1100,height:800});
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
 await page.waitForTimeout(800);
 const batch=page.frames().find(f=>f.url().includes('batch.html'));
 assert.ok(batch);
 page.setDefaultTimeout(7000);
 await batch.waitForSelector('#refresh:enabled');

 assert.equal(await batch.isVisible('aside'),false);
 assert.equal(await batch.isVisible('#mode'),false);assert.equal(await batch.evaluate(()=>innerWidth),560);
 assert.equal(lists,2);
 assert.ok(histories>0);
 await batch.check('#all');
 for(const format of ['html','md']){
  await batch.selectOption('#format',format);
  await batch.press('#run','Enter');
  await batch.waitForSelector('#refresh:enabled',{timeout:15000});
  const file=await worker.evaluate(async()=> (await chrome.downloads.search({orderBy:['-startTime'],limit:1}))[0]);
  const archive=unzipSync(await readFile(file.filename));
  for(const title of ['排序示例','算法笔记']){
   const text=strFromU8(archive['DeepSeek/'+title+'.'+format]);
   assert.match(text,/回答 (one|two) 8/);
   assert.doesNotMatch(text,/内部草稿|旧分支/);
  }
 }
 assert.equal(pages,0);
 console.log('Fast mode: 0 new tabs, both formats verified');
 await page.evaluate(()=>localStorage.removeItem('userToken'));
 await page.screenshot({path:'artifacts/ds-batch.png'});
 await batch.press('#run','Enter');
 await batch.waitForSelector('#feedback button');
 assert.equal(pages,0);
 await ctx.route('https://chat.deepseek.com/a/chat/s/two',r=>r.fulfill({contentType:'text/html; charset=utf-8',body:`
 <main style="height:480px;overflow:auto"><div style="height:3840px"><section></section></div></main>
 <script>
 const main=document.querySelector('main'),list=document.querySelector('section');
 function draw(){
  const first=Math.min(7,Math.floor(main.scrollTop/480)+1);
  list.style.transform='translateY('+((first-1)*480)+'px)';
  list.innerHTML=[first,first+1].map(n=>'<div style="height:480px"><div class="ds-message">提问'+n+'</div><div class="ds-message"><div class="ds-markdown">回答 two '+n+'</div></div></div>').join('');
 }
 main.scrollTop=3360;main.onscroll=draw;draw();
 </script>`}));
 await batch.click('#close');
 await page.waitForSelector('ck-batch-modal',{state:'detached'});
 await page.goto('https://chat.deepseek.com/a/chat/s/two');
 await widget.locator('#launcher').click();
 await widget.locator('#download-format').selectOption('md');
 await widget.locator('#download').click();
 await page.waitForFunction(()=>document.querySelector('#chatkeeper-widget').shadowRoot.querySelector('#download-status').textContent.startsWith('已保存：'),null,{timeout:15000});
 const last=await worker.evaluate(async()=> (await chrome.downloads.search({orderBy:['-startTime'],limit:1}))[0]);
 const full=await readFile(last.filename,'utf8');
 assert.deepEqual(full.match(/回答 two [1-8]/g),Array.from({length:8},(_,i)=>'回答 two '+(i+1)));
 assert.equal(await page.locator('main').evaluate(n=>n.scrollTop),3360);
}finally{await ctx.close()}
