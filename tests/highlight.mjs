import {chromium} from 'playwright';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';

const ctx=await chromium.launchPersistentContext('',{channel:'chromium',headless:true,ignoreDefaultArgs:['--disable-extensions'],args:['--enable-unsafe-extension-debugging']});
try {
 const cdp=await ctx.browser().newBrowserCDPSession();
 await cdp.send('Extensions.loadUnpacked',{path:resolve('dist')});
 const page=ctx.pages()[0];
 page.setDefaultTimeout(4000);
 await page.setViewportSize({width:1200,height:800});
 await page.route('https://chatgpt.com/**',route=>route.fulfill({contentType:'text/html',body:
   '<style>body{margin:0;padding-top:60px}main{height:600px;overflow:auto}article{height:45px}</style><main>'+
   [700,700,80,800,100].map((height,i)=>'<article data-turn="user"><div data-message-author-role="user" data-message-id="u'+i+'">Question '+(i+1)+'</div></article><div data-turn="assistant" style="height:'+height+'px">Answer</div>').join('')+'</main>'}));
 await page.goto('https://chatgpt.com/c/highlight');
 const widget=page.locator('#chatkeeper-widget');
 await widget.locator('#launcher').click();
 const rows=widget.locator('.question-button');
 const check=async index=>{
   await page.waitForTimeout(250);
   assert.deepEqual(await widget.locator('.question-button[aria-current="location"]').allTextContents(),[await rows.nth(index-1).textContent()]);
 };
 const main=page.locator('main');
 await check(1);
 await main.evaluate(el=>el.scrollTop=1490-105);
 await check(3);
 await main.evaluate(el=>el.scrollTop=el.scrollHeight);
 await check(5);
 await rows.nth(2).click();
 await page.waitForFunction(()=>Math.abs(document.querySelector('main').scrollTop-1410)<2);
 await check(3);
 await rows.nth(4).click();
 await page.waitForFunction(()=>{const m=document.querySelector('main');return m.scrollHeight-m.scrollTop-m.clientHeight<2});
 await check(5);
 await main.evaluate(el=>el.scrollTop=900);
 await check(2);
 await main.evaluate(el=>{
   el.children[1].style.height='45px';
   el.scrollTop=0;
 });
 await check(1);
 console.log('Nested viewport, reading threshold, short final turn, smooth jumps and manual return passed.');
} finally {await ctx.close()}
