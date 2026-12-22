import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
const ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']});
try{
 const cdp=await ctx.browser().newBrowserCDPSession();
 await cdp.send('Extensions.loadUnpacked',{path:resolve('dist')});
 const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
 const page=ctx.pages()[0];

 let pages=0,release;
 const gate=new Promise(r=>release=r);
 await ctx.route('https://chatgpt.com/**',async route=>{
  const url=new URL(route.request().url());
  if(url.pathname.endsWith('/session'))return route.fulfill({json:{accessToken:'fixture'}});
  if(url.pathname.endsWith('/sidebar'))return route.fulfill({json:{items:[]}});
  if(!url.pathname.endsWith('/conversations'))return route.fulfill({contentType:'text/html',body:'<main>test</main>'});
  pages++;
  if(pages>1)await gate;
  const items=Array.from({length:pages===1?6001:50},(_,i)=>({id:'id'+i,title:'Report '+i,update_time:'2026-12-01'}));
  await route.fulfill({json:{items,total:6001}});
 });
 await page.goto('https://chatgpt.com/c/test');
 const id=await worker.evaluate(async()=> (await chrome.tabs.query({active:true}))[0].id);
 const batch=await ctx.newPage();batch.setDefaultTimeout(10000);
 await batch.goto(new URL('batch.html?tab='+id,worker.url()).href);
 await batch.waitForSelector('#refresh:enabled');
 await batch.reload();
 await batch.getByText('6001',{exact:true}).first().waitFor();
 assert.equal(await batch.locator('#rows input').count(),50);
 await batch.fill('#query','Report 6000');
 await batch.locator('#rows label').filter({hasText:'Report 6000'}).waitFor();
 assert.equal(await batch.locator('#rows input').count(),1);
 await batch.check('#all');
 await batch.fill('#query','');
 assert.equal(await batch.locator('#rows input').count(),50);
 release();
 await batch.waitForSelector('#refresh:enabled');
 assert.equal(pages,2);
 assert.match(await batch.innerText('#selected'),/1/);
 console.log('6001 entries, 50 rows, cached search, selection and incremental sync passed');
}finally{await ctx.close()}
