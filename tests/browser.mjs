import { chromium } from 'playwright';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
import { shortConversation, longConversation } from './api-fixture.mjs';

const downloadPath=resolve('artifacts/downloads',String(process.pid)+'-'+Date.now());
await mkdir(downloadPath,{recursive:true});
const fixture = await readFile('tests/fixture.html', 'utf8');
const extensionPath = resolve('dist');
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium', headless: true, acceptDownloads: true,
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
  ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging'],
});
const report = [];
const errors = [];
context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
let payload = shortConversation();
let responseStatus = 200;
let responseDelay = 0;
let sessionStatus = 200;
const apiCalls = [];
const pngBytes=await readFile('public/icons/128.png');
assert.ok(pngBytes.length>1024);
await context.route('https://images.oaiusercontent.com/original.png', async route => {
  assert.equal(route.request().headers().authorization, undefined);
  await route.fulfill({contentType:'image/png',headers:{'Access-Control-Allow-Origin':'*'},body:pngBytes});
});
await context.route(/https:\/\/(?:assets\.example\.test|example\.test)\/.*\.png/, route => route.fulfill({status:404,headers:{'Access-Control-Allow-Origin':'*'},body:'missing'}));
await context.route('https://chatgpt.com/**', async route => {
  const path = new URL(route.request().url()).pathname;
  if (path === '/api/auth/session') { apiCalls.push(path); await route.fulfill({ status: sessionStatus, contentType: 'application/json', body: JSON.stringify({ accessToken: 'fixture-token-not-a-real-secret' }) }); return; }
  if (path.startsWith('/backend-api/conversation/')) {
    apiCalls.push(path);
    assert.equal(route.request().headers().authorization, 'Bearer fixture-token-not-a-real-secret');
    if (responseDelay) await new Promise(resolveWait => setTimeout(resolveWait, responseDelay));
    await route.fulfill({ status: responseStatus, contentType: 'application/json', body: JSON.stringify(payload) }).catch(() => {}); return;
  }
  if (path === '/backend-api/files/file-abc/download') {
    assert.equal(route.request().headers().authorization, 'Bearer fixture-token-not-a-real-secret');
    await route.fulfill({contentType:'application/json',body:JSON.stringify({download_url:'https://images.oaiusercontent.com/original.png'})}); return;
  }
  await route.fulfill({ contentType: 'text/html', body: fixture });
});
await context.addInitScript(() => {
  window.__scrollCalls = 0;
  const scroll = Element.prototype.scrollTo;
  Element.prototype.scrollTo = function(...args) { window.__scrollCalls++; return scroll.apply(this, args); };
  const windowScroll = window.scrollTo;
  window.scrollTo = (...args) => { window.__scrollCalls++; return windowScroll.apply(window, args); };
});
await context.route('https://assets.example.test/**', route => route.abort());
await context.route('https://example.com/**', route => route.fulfill({ contentType: 'text/html', body: '<h1>Other site</h1>' }));
const browserCdp = await context.browser().newBrowserCDPSession();
await browserCdp.send('Extensions.loadUnpacked', { path: extensionPath });
const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
const extensionId = worker.url().split('/')[2];
const source = context.pages()[0] || await context.newPage();
await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath, eventsEnabled: true });
await browserCdp.send('Target.setDiscoverTargets', { discover: true });
// Toolbar popups are real CDP targets but are not exposed by Playwright as pages.
// Attach explicitly; no production APIs or permissions are mocked/modified.
async function attachPopup(targetId) {
  const { sessionId } = await browserCdp.send('Target.attachToTarget', { targetId, flatten: false });
  let sequence = 0; let closed = false; const pending = new Map();
  browserCdp.on('Target.targetDestroyed', event => { if (event.targetId === targetId) closed = true; });
  browserCdp.on('Target.receivedMessageFromTarget', event => {
    if (event.sessionId !== sessionId) return;
    const message = JSON.parse(event.message);
    if (message.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(message.params.exceptionDetails));
    const entry = pending.get(message.id);
    if (entry) { pending.delete(message.id); clearTimeout(entry.timer); message.error ? entry.reject(new Error(JSON.stringify(message.error))) : entry.resolve(message.result); }
  });
  const send = (method, params = {}) => new Promise((resolveMessage, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timed out: ${method}`)); }, 10000);
    pending.set(id, { resolve: resolveMessage, reject, timer });
    browserCdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(reject);
  });
  await send('Runtime.enable');
  const evaluate = async (fn, arg) => {
    const result = await send('Runtime.evaluate', { expression: `(${fn.toString()})(${JSON.stringify(arg) ?? ''})`, returnByValue: true, awaitPromise: true, userGesture: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  const waitForFunction = async (fn, options = {}) => {
    const deadline = Date.now() + (options.timeout || 10000);
    while (!await evaluate(fn)) { if (Date.now() > deadline) throw new Error(`Popup condition timed out: ${await evaluate(() => document.body.innerText)}`); await new Promise(resolveWait => setTimeout(resolveWait, 80)); }
  };
  const locator = selector => ({
    textContent: () => evaluate(s => document.querySelector(s).textContent, selector),
    inputValue: () => evaluate(s => document.querySelector(s).value, selector),
    isEnabled: () => evaluate(s => !document.querySelector(s).disabled, selector),
    isDisabled: () => evaluate(s => document.querySelector(s).disabled, selector),
    check: () => evaluate(s => document.querySelector(s).click(), selector),
    click: () => evaluate(s => document.querySelector(s).click(), selector),
    innerText: () => evaluate(s => document.querySelector(s).innerText, selector),
  });
  return { locator, waitForFunction, evaluate, isClosed: () => closed,
    screenshot: async ({ path }) => {
      await new Promise(resolveWait => setTimeout(resolveWait, 800));
      const { cssContentSize } = await send('Page.getLayoutMetrics');
      const screenshot = await send('Page.captureScreenshot', { captureBeyondViewport: true, clip: { x: 0, y: 0, width: cssContentSize.width, height: cssContentSize.height, scale: 1 } });
      await writeFile(path, Buffer.from(screenshot.data, 'base64'));
    },
    close: async () => {
      await browserCdp.send('Target.closeTarget', { targetId }); closed = true;
      const deadline = Date.now() + 2000;
      while ((await browserCdp.send('Target.getTargets', {filter:[{}]})).targetInfos.some(target => target.targetId === targetId) && Date.now() < deadline) await new Promise(resolveWait => setTimeout(resolveWait, 50));
    },
  };
}
async function openPopup() {
  await source.bringToFront();
  const oldPopupIds = (await browserCdp.send('Target.getTargets', {filter:[{}]})).targetInfos.filter(target => target.url === `chrome-extension://${extensionId}/popup.html`).map(target => target.targetId);
  const { targetInfos } = await browserCdp.send('Target.getTargets', { filter: [{ type: 'tab', exclude: false }] });
  const targetInfo = targetInfos.find(target => target.url === source.url());
  if (!targetInfo) throw new Error(`No tab target: ${JSON.stringify(targetInfos)}`);
  await browserCdp.send('Extensions.triggerAction', { id: extensionId, targetId: targetInfo.targetId });
  const deadline = Date.now() + 10000;
  let popupTarget;
  while (!popupTarget && Date.now() < deadline) {
    popupTarget = (await browserCdp.send('Target.getTargets', {filter:[{}]})).targetInfos.find(target => target.type === 'page' && target.url === `chrome-extension://${extensionId}/popup.html` && !oldPopupIds.includes(target.targetId));
    if (!popupTarget) await new Promise(resolveWait => setTimeout(resolveWait, 80));
  }
  if (!popupTarget) throw new Error('No toolbar popup target');
  const popup = await attachPopup(popupTarget.targetId);
  await popup.waitForFunction(() => document.querySelector('#refresh') && (!document.querySelector('#refresh').disabled || !document.querySelector('#cancel').hidden));
  await popup.waitForFunction(() => document.querySelector('#status')?.textContent !== '正在读取…' && document.querySelector('#status')?.textContent !== '正在读取对话信息…');
  return popup;
}
async function download(popup, format) {
  await popup.locator(`input[value="${format}"]`).check();
  const previousIds = await worker.evaluate(async () => (await chrome.downloads.search({})).map(item => item.id));
  await popup.locator('#export').click();
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const item = await worker.evaluate(async ids => {
      const item = (await chrome.downloads.search({})).find(item => !ids.includes(item.id));
      return item ? { state: item.state, filename: item.filename, error: item.error } : null;
    }, previousIds);
    if (item?.state === 'complete') {
      await popup.waitForFunction(() => document.querySelector('#status').textContent.startsWith('已保存：') && !document.querySelector('#export').disabled);
      return { path: item.filename, content: await readFile(item.filename, 'utf8') };
    }
    if (item?.state === 'interrupted') throw new Error(`Download interrupted: ${item.error}`);
    await new Promise(resolveWait => setTimeout(resolveWait, 100));
  }
  throw new Error(`Download did not finish: ${await popup.locator('#status').textContent()}`);
}
try {
  await context.route('https://chat.deepseek.com/**', route => route.fulfill({contentType:'text/html; charset=utf-8',body:`
    <title>排序实验 - DeepSeek</title><aside>不要保存侧栏</aside>
    <div class="ds-message">如何排序？</div>
    <div class="ds-message"><div class="ds-markdown"><p>调用函数</p>
    <div class="ds-code-block"><div>复制代码</div><pre><code>sorted(items)</code></pre></div>
    <table><thead><tr><th>结果</th></tr></thead><tbody><tr><td>升序</td></tr></tbody></table></div></div>
    <div class="ds-message">继续</div><div class="ds-message"><div class="ds-markdown">第二轮回答</div></div>`}));
  await source.goto('https://chat.deepseek.com/a/chat/s/test');
  const ds=await openPopup();
  assert.ok(await ds.evaluate(()=>!document.querySelector('#batch').hidden && !document.querySelector('.preference').hidden));
  await ds.screenshot({path:'artifacts/deepseek-popup.png'});
  for(const fmt of ['md','html']){
    const {content}=await download(ds,fmt);
    assert.match(content,/如何排序？[\s\S]*DeepSeek[\s\S]*sorted[\s\S]*升序[\s\S]*第二轮回答/);
    assert.doesNotMatch(content.split('<script')[0],/不要保存侧栏|复制代码/);
    if(fmt==='md')assert.match(content,/## DeepSeek/);
  }
  await ds.waitForFunction(async()=> (await chrome.storage.local.get('supportPreferences')).supportPreferences?.successes===2);
  await worker.evaluate(async()=>{
    await chrome.storage.local.set({supportPreferences:{successes:5}});
    self.originalRandom=Math.random; Math.random=()=>0;
  });
  await download(ds,'md');
  await ds.waitForFunction(()=>!!document.querySelector('ck-support'));
  await worker.evaluate(()=>{Math.random=self.originalRandom});
  await ds.screenshot({path:'artifacts/support-invite.png'});
  await ds.evaluate(()=>chrome.dom.openOrClosedShadowRoot(document.querySelector('ck-support')).querySelector('.agree').click());
  await ds.waitForFunction(()=>chrome.dom.openOrClosedShadowRoot(document.querySelector('ck-support')).querySelector('img')?.naturalWidth===1167);
  await ds.screenshot({path:'artifacts/support-wechat.png'});
  await ds.evaluate(()=>chrome.dom.openOrClosedShadowRoot(document.querySelector('ck-support')).querySelector('.exit').click());
  assert.ok(await ds.evaluate(()=>!document.querySelector('main').inert && document.querySelector('input[value=md]').checked));
  await worker.evaluate(()=>chrome.storage.local.set({supportPreferences:{successes:6,lastShown:Date.now()-7*86400000}}));
  await worker.evaluate(()=>{Math.random=()=>0});
  await download(ds,'md');
  await ds.waitForFunction(()=>!!document.querySelector('ck-support'));
  await worker.evaluate(()=>{Math.random=self.originalRandom});
  await ds.evaluate(()=>chrome.dom.openOrClosedShadowRoot(document.querySelector('ck-support')).querySelector('.mute').click());
  await ds.waitForFunction(async()=> (await chrome.storage.local.get('supportPreferences')).supportPreferences?.muted);
  await ds.locator('#support').click();
  await ds.waitForFunction(()=>chrome.dom.openOrClosedShadowRoot(document.querySelector('ck-support')).querySelector('img')?.naturalWidth===1167);
  await ds.close();
  report.push('Support invitation, QR, return, permanent opt-out and manual entry passed.');
  report.push('DeepSeek two-turn HTML and Markdown toolbar downloads passed.');
  await source.goto('https://chatgpt.com/c/export-fixture');
  let popup = await openPopup();
  assert.equal(await popup.evaluate(() => document.querySelector('#floating-enabled')?.checked), true, 'Popup provides an enabled-by-default floating control');
  await popup.locator('#floating-enabled').click();
  await source.waitForFunction(() => document.querySelector('#chatkeeper-widget')?.hidden === true);
  await popup.locator('#floating-enabled').click();
  await source.waitForFunction(() => document.querySelector('#chatkeeper-widget')?.hidden === false);
  assert.equal(await popup.locator('#title').inputValue(), '用 Python 整理阅读笔记');
  assert.equal(await popup.locator('#export').isEnabled(), true);
  assert.equal(await popup.locator('#export').textContent(), '导出本页');
  assert.doesNotMatch(await popup.locator('body').innerText(), /采集|补采|导出范围/);
  assert.equal(apiCalls.length, 0, 'Opening the popup must not start history requests');
  await popup.screenshot({ path: 'artifacts/popup.png' });
  const markdown = await download(popup, 'md');
  assert.match(markdown.content, /````python/);
  assert.match(markdown.content, /阅读\\\|技术/);
  assert.match(markdown.content, /\$x\^2\$/);
  assert.doesNotMatch(markdown.content, /fixture-token|采集|完整性未验证/);
  assert.equal(await source.evaluate(() => window.__scrollCalls), 0);
  report.push('One-click Markdown export through real extension/API requests and download; source page never scrolls.');
  if (popup.isClosed()) popup = await openPopup();
  const html = await download(popup, 'html');
  assert.doesNotMatch(html.content, /fixture-token|导出范围|采集/);
  const preview = await context.newPage();
  const outgoing = [];
  preview.on('request', request => { if (request.url().startsWith('http')) outgoing.push(request.url()); });
  await context.setOffline(true);
  await preview.goto(`file:///${html.path.replaceAll('\\', '/')}`);
  assert.equal(await preview.locator('.message').count(), 4);
  assert.equal(await preview.locator('math').count(), 1);
  assert.equal(await preview.locator('img,iframe,.body script').count(), 0);
  assert.equal(await preview.locator('script[nonce]').count(), 1);
  assert.equal(outgoing.length, 0);
  await preview.screenshot({ path: 'artifacts/export-html.png', fullPage: true });
  await preview.locator('#reader-search').fill('Path');
  await preview.waitForFunction(() => document.querySelector('#search-count').textContent.includes('匹配'));
  assert.equal(await preview.locator('#messages > article:not([hidden])').count(), 2, 'Search keeps the matching answer with its question');
  assert.equal(await preview.locator('mark[data-search-hit]').count() > 0, true);
  await preview.locator('#reader-search').fill('definitely-no-match-573');
  await preview.waitForFunction(() => !document.querySelector('#empty').hidden);
  assert.equal(await preview.locator('#messages > article:not([hidden])').count(), 0);
  await preview.locator('#clear-search').click();
  assert.equal(await preview.locator('#messages > article:not([hidden])').count(), 4);
  await preview.setViewportSize({ width: 390, height: 844 });
  await preview.screenshot({ path: 'artifacts/export-mobile.png', fullPage: true, animations: 'disabled' });
  assert.equal(await preview.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await preview.locator('#menu-toggle').click();
  await preview.locator('#outline a').first().click();
  assert.equal(await preview.locator('#menu-toggle').getAttribute('aria-expanded'), 'false');
  await preview.close(); await context.setOffline(false);
  report.push('HTML opened offline: native math, safe content, outline, search highlighting with Q&A context, mobile navigation, no remote resources.');
  if (!popup.isClosed()) await popup.close();

  // The saved default points at an old answer; the page displays a different
  // answer whose DOM ID is the mapping key. Duplicate wrappers and recap-only
  // leaves must not make that same visible conversation look ambiguous.
  payload = shortConversation();
  payload.mapping.old = { id: 'old', parent: 'user-1', message: { id: 'old', author: { role: 'assistant' }, status: 'finished_successfully', content: { content_type: 'text', parts: ['OLD-ANSWER-MUST-NOT-EXPORT'] } } };
  payload.current_node = 'old';
  payload.mapping['assistant-2'].message.id = 'saved-answer-2';
  payload.mapping.recap2 = { ...payload.mapping.recap, id: 'recap2', message: { ...payload.mapping.recap.message, id: 'recap2' } };
  await source.evaluate(() => {
    const answer = document.querySelector('[data-message-id="assistant-2"]');
    answer.insertAdjacentHTML('beforeend', '<div data-message-author-role="assistant" data-message-id="assistant-2">同一回答的包装节点</div>');
  });
  popup = await openPopup();
  const selected = await download(popup, 'md');
  assert.doesNotMatch(selected.content, /OLD-ANSWER-MUST-NOT-EXPORT|reasoning_recap|同一回答的包装节点/);
  assert.match(selected.content, /好的笔记/);
  assert.equal((selected.content.match(/^## (用户|ChatGPT)$/gm) || []).length, 4);
  report.push('Only the displayed conversation exported: old default answer excluded, duplicate DOM IDs and node/message aliases accepted, auxiliary-only leaves collapsed.');
  await popup.close();

  // Preserve exact IDs while varying their position relative to role markers.
  payload = shortConversation();
  await source.evaluate(() => {
    document.body.innerHTML = '<main>' + [
      '<article data-message-id="user-1"><div data-message-author-role="user">问题一</div></article>',
      '<article data-message-author-role="assistant"><div data-message-id="assistant-1">回答一</div></article>',
      '<article data-testid="conversation-turn-2"><div data-message-id="user-2">问题二</div></article>',
      '<article data-testid="conversation-turn-3"><div data-message-id="assistant-2">回答二</div></article>',
    ].join('') + '</main>';
  });
  popup = await openPopup();
  const nested = await download(popup, 'md');
  assert.equal((nested.content.match(/^## (用户|ChatGPT)$/gm) || []).length, 4);
  assert.match(nested.content, /好的笔记/);
  report.push('Message identification accepts parent/child ID markers and explicit role-less turns; actual download preserves all four saved messages.');
  await popup.close();

  payload = longConversation();
  await source.evaluate(() => {
    document.body.innerHTML = '<main style="height:3000px;padding-top:1000px">' + [996, 997, 998, 999].map(i => `<div data-message-author-role="${i % 2 ? 'assistant' : 'user'}" data-message-id="m${i}">消息 ${i}</div>`).join('') + '</main>';
    window.scrollTo(0, 1000); window.__scrollCalls = 0;
  });
  const initialTop = await source.evaluate(() => scrollY);
  popup = await openPopup();
  const began = Date.now();
  const full = await download(popup, 'md');
  assert.deepEqual([...full.content.matchAll(/消息 (\d+)/g)].map(match => Number(match[1])), Array.from({ length: 1000 }, (_, i) => i));
  assert.equal(await source.evaluate(() => window.__scrollCalls), 0);
  assert.equal(await source.evaluate(() => scrollY), initialTop);
  report.push(`1000-message API fixture exported with only 4 DOM messages, zero scroll calls and unchanged position (${Date.now() - began}ms; local fixture timing only).`);
  await popup.close();

  // Reproduce the user's blocker: visible text/code, no role or ID metadata.
  await source.evaluate(() => { document.body.innerHTML = '<main><p>问题已经显示</p><pre><code>回答代码已经显示</code></pre></main>'; });
  popup = await openPopup();
  const unmarked = await download(popup, 'md');
  assert.deepEqual([...unmarked.content.matchAll(/消息 (\d+)/g)].map(match => Number(match[1])), Array.from({ length: 1000 }, (_, i) => i));
  if (popup.isClosed()) popup = await openPopup();
  const unmarkedHtml = await download(popup, 'html');
  assert.match(unmarkedHtml.content, /消息 0/);
  assert.match(unmarkedHtml.content, /消息 999/);
  report.push('Visible page with no message metadata still exports all 1000 saved messages in Markdown and HTML.');
  await popup.close();

  await source.evaluate(() => { document.body.innerHTML = '<main><div data-message-author-role="assistant" data-message-id="new-page-id-not-in-record">页面 ID 无法对应</div></main>'; });
  popup = await openPopup();
  const unknownIds = await download(popup, 'md');
  assert.deepEqual([...unknownIds.content.matchAll(/消息 (\d+)/g)].map(match => Number(match[1])), Array.from({ length: 1000 }, (_, i) => i));
  report.push('Unmapped page IDs trigger bounded retries then export the saved current version without blocking.');
  await popup.close();
  await source.evaluate(() => { document.body.innerHTML = '<main><p>已显示的对话，没有页面 ID</p></main>'; });

  responseDelay = 1200;
  popup = await openPopup();
  await popup.locator('#export').click();
  await popup.waitForFunction(() => !document.querySelector('#cancel').hidden);
  assert.equal(await popup.locator('#export').textContent(), '读取记录…');
  await popup.close();
  await new Promise(resolveWait => setTimeout(resolveWait, 1500));
  popup = await openPopup();
  await popup.waitForFunction(() => document.querySelector('#status').textContent.includes('已准备好'));
  assert.equal(await popup.locator('#count').textContent(), '1000 条消息');
  report.push('Preparation survives popup closure and exposes its completed result after reopening.');
  await popup.locator('#export').click();
  await popup.locator('#cancel').click();
  await popup.waitForFunction(() => document.querySelector('#status').textContent.includes('取消') && document.querySelector('#cancel').hidden);
  report.push('Cancellation aborts preparation without exporting a partial document.');
  await popup.close(); responseDelay = 0;

  const downloadCount = await worker.evaluate(async () => (await chrome.downloads.search({})).length);
  sessionStatus = 401;
  popup = await openPopup();
  await popup.locator('#export').click();
  await popup.waitForFunction(() => document.querySelector('#status').textContent.includes('登录'));
  assert.equal(await worker.evaluate(async () => (await chrome.downloads.search({})).length), downloadCount);
  report.push('401 login failure produces an actionable error and no incomplete file.');
  await popup.close(); sessionStatus = 200;

  responseStatus = 503;
  popup = await openPopup(); await popup.locator('#export').click();
  await popup.waitForFunction(() => document.querySelector('#status').textContent.includes('503'));
  assert.equal(await worker.evaluate(async () => (await chrome.downloads.search({})).length), downloadCount);
  await popup.close(); responseStatus = 200;
  report.push('Upstream API failures never fall back to scrolling or a misleading DOM-only export.');

  payload = shortConversation(); payload.mapping['assistant-1'].message.status = 'in_progress'; payload.mapping['assistant-2'].message.status = 'pending';
  popup = await openPopup();
  assert.equal(await popup.locator('#export').isDisabled(), false);
  const staleStatusMarkdown = await download(popup, 'md');
  assert.match(staleStatusMarkdown.content, /未完成标记/); assert.match(staleStatusMarkdown.content, /每周回顾一次/);
  const staleStatusHtml = await download(popup, 'html');
  assert.match(staleStatusHtml.content, /未完成标记/); assert.match(staleStatusHtml.content, /每周回顾一次/);
  await popup.close();
  report.push('A finished page with stale API in-progress/pending markers downloads all saved content in Markdown and HTML with an explicit saved-status notice.');

  await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'deny' });
  popup = await openPopup(); await popup.locator('#export').click();
  await popup.waitForFunction(() => document.querySelector('#status').textContent.includes('文件未保存') && !document.querySelector('#export').disabled);
  assert.doesNotMatch(await popup.locator('#status').textContent(), /已保存：|下载已开始/);
  await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath, eventsEnabled: true });
  const retriedSave = await download(popup, 'md'); assert.match(retriedSave.content, /每周回顾一次/);
  await popup.close();
  report.push('A browser-denied save that returns a download ID is reported as unsaved in the popup, and a manual retry confirms an actual completed file.');

  payload = shortConversation();
  const imageMarker = '\ue200i\ue202turn0image0\ue201';
  payload.mapping['assistant-2'].message.content.parts = [
    `正文在前。${imageMarker}\n\n\ue200image_group\ue202{"query":["电路结构"],"layout":"carousel"}\ue201\n\n\ue200widget\ue202{"private_id":"opaque-component-id"}\ue201\n\n正文在后。`,
    { content_type: 'image_asset_pointer', caption: '电路示意图', url: 'https://assets.example.test/circuit.png', asset_pointer: 'file-service://opaque-file' },
  ];
  payload.mapping['assistant-2'].message.metadata = { content_references: [{ matched_text: imageMarker, title: '插图来源', image_url: 'https://assets.example.test/picture.png' }] };
  popup = await openPopup();
  const richMarkdown = await download(popup, 'md'); const richHtml = await download(popup, 'html');
  for (const result of [richMarkdown, richHtml]) {
    assert.match(result.content, /正文在前/); assert.match(result.content, /正文在后/);
    assert.match(result.content, /电路示意图/); assert.match(result.content, /原对话/);
    assert.doesNotMatch(result.content, /[\ue200\ue201\ue202]|opaque-component-id|opaque-file|turn0image0/);
  }
  await popup.close();
  const richPreview = await context.newPage(); const richOutgoing = [];
  richPreview.on('request', request => { if (/^https?:/.test(request.url())) richOutgoing.push(request.url()); });
  await context.setOffline(true);
  await richPreview.goto(`file:///${richHtml.path.replaceAll('\\', '/')}`);
  assert.equal(await richPreview.locator('.body img,.body iframe,.body script').count(), 0);
  assert.equal(await richPreview.locator('a[href="https://assets.example.test/circuit.png"]').count(), 1);
  assert.deepEqual(richOutgoing, []);
  await richPreview.screenshot({ path: 'artifacts/rich-content-export.png', fullPage: true });
  await richPreview.close(); await context.setOffline(false);
  report.push('Image references and rich-content markers export as readable links/fallbacks in Markdown and offline HTML, without protocol IDs, remote loads, or executable components.');

  // Transcribed screenshot regression: XML-like layout tags and indentation.
  payload = shortConversation();
  payload.mapping['assistant-2'].message.content.parts = [await readFile('tests/fixtures/ui-markup.txt', 'utf8')];
  popup = await openPopup();
  const uiMarkdown = await download(popup, 'md'); const uiHtml = await download(popup, 'html');
  await popup.close();
  assert.doesNotMatch(uiMarkdown.content, /<\/?(?:box|text|row|icon|divider)\b|padding=|color=/);
  assert.match(uiMarkdown.content, /MeasurementSource: FIFO 128[\s\S]*↓[\s\S]*Batcher: 3 Records \/ Batch[\s\S]*↓[\s\S]*UploadManager: PIPE4 \/ RETX/);
  await writeFile('artifacts/ui-markup-export.md', uiMarkdown.content);
  await writeFile('artifacts/ui-markup-export.html', uiHtml.content);
  const uiPreview = await context.newPage(); const uiOutgoing = [];
  uiPreview.on('request', request => { if (/^https?:/.test(request.url())) uiOutgoing.push(request.url()); });
  await context.setOffline(true);
  await uiPreview.goto(`file:///${resolve('artifacts/ui-markup-export.html').replaceAll('\\', '/')}`);
  const uiBody = uiPreview.locator('.message.assistant .body').last();
  assert.doesNotMatch(await uiBody.textContent(), /<\/?(?:box|text|row|icon|divider)\b|padding=|color=/);
  assert.match(await uiBody.textContent(), /C2：达到阈值后/);
  assert.match(await uiBody.textContent(), /C3：跨 Host\/BLE 的完整恢复/);
  assert.equal(await uiBody.locator('pre,script,img,iframe,box,text').count(), 0);
  assert.equal(await uiBody.locator('strong').count(), 4);
  assert.deepEqual(uiOutgoing, []);
  await uiBody.screenshot({ path: 'artifacts/ui-markup-export.png' });
  await uiPreview.close(); await context.setOffline(false);
  report.push('The reported box/text layout exports readable flow labels, arrows and C1/C2/C3 notes in Markdown and offline HTML, without escaped layout tags or accidental code blocks.');

  for (const example of [
    { fixture: 'intelligent-ui', tables: 1, labels: ['计算方式', '8.42%', '8.86%', '9.23%', '仅表示序号非递增占比，不等于永久丢包率。', 'CRC错误帧', '3帧', '0.0002245%', '1,336,285', '周期停流'] },
    { fixture: 'ui-components', tables: 2, labels: ['设备汇总', '23°C', '保留这段说明', '方案一', '方案二', '设备A', '设备B', '第一项', '第二项', '重新计算', '人数：5', '☑', '☐', '进度：25', '原对话'] },
  ]) {
    payload = shortConversation();
    payload.mapping['assistant-2'].message.content.parts = [await readFile(`tests/fixtures/${example.fixture}.txt`, 'utf8')];
    popup = await openPopup();
    const md = await download(popup, 'md'); const html = await download(popup, 'html');
    await popup.close();
    for (const label of example.labels) assert.ok(md.content.includes(label), `Markdown retains ${label}`);
    await writeFile(`artifacts/${example.fixture}-0.7.md`, md.content);
    await writeFile(`artifacts/${example.fixture}-0.7.html`, html.content);
    const preview = await context.newPage(); const outgoing = [];
    preview.on('request', request => { if (/^https?:/.test(request.url())) outgoing.push(request.url()); });
    await context.setOffline(true);
    await preview.goto(`file:///${resolve(`artifacts/${example.fixture}-0.7.html`).replaceAll('\\', '/')}`);
    const body = preview.locator('.message.assistant .body').last();
    for (const label of example.labels) assert.ok((await body.textContent()).includes(label), `HTML retains ${label}`);
    assert.equal(await body.locator('table').count(), example.tables);
    assert.equal(await body.locator('script,iframe,img,input,button:not(.code-copy),box').count(), 0);
    assert.equal(await body.locator('text,title').evaluateAll(nodes => nodes.filter(node => node.namespaceURI !== 'http://www.w3.org/2000/svg').length),0);
    assert.equal(await body.locator('pre > button.code-copy').count(), await body.locator('pre').count());
    const prose = await body.evaluate(node => { const copy = node.cloneNode(true); copy.querySelectorAll('pre,code').forEach(code => code.remove()); return copy.textContent; });
    assert.doesNotMatch(prose, /<\/?[A-Za-z][\w-]*\b|chartType|dataKey|tabularNums|content=|private-hidden|secret-widget/);
    if (example.fixture === 'ui-components') {
      assert.equal(await body.locator('a[href="https://example.test/docs"]').count(), 1);
      assert.equal(await body.locator('a[href="https://example.test/plot.png"]').count(), 1);
      assert.match(await body.locator('pre').textContent(), /<Chart content=/);
    }
    assert.deepEqual(outgoing, []);
    await body.screenshot({ path: `artifacts/${example.fixture}-0.7.png` });
    await preview.close(); await context.setOffline(false);
    report.push(`v0.7 ${example.fixture}: static UI data, tables, labels and surrounding prose survive both downloads, with code examples protected and no remote requests.`);
  }

  payload = shortConversation();
  payload.mapping['assistant-2'].message.content.parts = [
    '<grid columns={2} gap={3}><box border padding={3}><text color="secondary">剩余授权</text><title color="success" size="xl">11小时52分11秒</title></box><box border><text>缺失率</text><title color="danger">0.00326%</title></box></grid>\n\n<row>{#each [88281,88282,88283,88284,88285,88286] as seq}<box border><text>{seq}</text>{#if seq === 88284}<text color="danger">✕</text>{:else}<text color="success">✓</text>{/if}</box>{/each}</row>',
    {content_type:'image_asset_pointer',asset_pointer:'file-service://file-abc',caption:'原图测试'},
  ];
  popup = await openPopup();
  const visualMd = await download(popup,'md'); const visualHtml = await download(popup,'html'); await popup.close();
  assert.match(visualMd.content,/data:image\/png;base64/); assert.doesNotMatch(visualMd.content,/#each|\{seq\}|columns/);
  const visual = await context.newPage(); const visualOutgoing = [];
  visual.on('request', request => {if (/^https?:/.test(request.url())) visualOutgoing.push(request.url());});
  await context.setOffline(true); await visual.goto(`file:///${visualHtml.path.replaceAll('\\','/')}`);
  const visualBody = visual.locator('.message.assistant .body').last();
  assert.equal(await visualBody.locator('.ck-row .ck-box').count(),6);
  assert.equal(await visualBody.locator('.ck-grid-2').evaluate(node => getComputedStyle(node).display),'grid');
  assert.equal(await visualBody.locator('.ck-title.ck-success').evaluate(node => getComputedStyle(node).color),'rgb(0, 164, 70)');
  assert.equal(await visualBody.locator('img').evaluate(img => img.complete && img.naturalWidth > 0),true);
  assert.equal(await visualBody.locator('script,iframe').count(),0); assert.deepEqual(visualOutgoing,[]);
  await visualBody.screenshot({path:'artifacts/ui-images-0.7.1.png'});
  const pictureDownload = visual.waitForEvent('download'); await visualBody.locator('a[download]').click();
  const picture = await pictureDownload;
  const deadline = Date.now() + 10_000; let savedPicture;
  while (Date.now() < deadline) {
    savedPicture = await worker.evaluate(async () => (await chrome.downloads.search({orderBy:['-startTime'],limit:1}))[0]);
    if (savedPicture?.state === 'complete' && savedPicture.filename.endsWith('.png')) break;
    await new Promise(resolveWait => setTimeout(resolveWait,100));
  }
  assert.equal(savedPicture?.state,'complete'); assert.equal(await picture.failure(),null);
  assert.deepEqual(await readFile(savedPicture.filename),pngBytes);
  await visual.close(); await context.setOffline(false);
  report.push('Static card styling and literal each/if templates render correctly; original PNG embeds in both formats, displays offline and saves individually with identical bytes.');

  payload = shortConversation(); payload.mapping['assistant-2'].message.content.parts = [await readFile('tests/fixtures/connection-diagram.txt','utf8')];
  popup = await openPopup(); const diagramMd = await download(popup,'md'); const diagramHtml = await download(popup,'html'); await popup.close();
  assert.match(diagramMd.content,/H723 HUB/); assert.match(diagramMd.content,/BLE \/ UWB/); assert.doesNotMatch(diagramMd.content,/无法完整离线还原|<rect|<path/);
  const diagramPreview = await context.newPage(); const diagramOutgoing = [];
  diagramPreview.on('request', request => {if (/^https?:/.test(request.url())) diagramOutgoing.push(request.url());});
  await context.setOffline(true); await diagramPreview.goto(`file:///${diagramHtml.path.replaceAll('\\','/')}`);
  const diagramBody = diagramPreview.locator('.message.assistant .body').last();
  assert.equal(await diagramBody.locator('.ck-monitor').count(),2);
  assert.equal(await diagramBody.locator('.ck-static-svg rect').count(),2);
  assert.equal(await diagramBody.locator('.ck-static-svg line').count(),1);
  assert.equal(await diagramBody.locator('.ck-static-svg marker').count(),1);
  assert.equal(await diagramBody.locator('line').evaluate(node => getComputedStyle(node).markerEnd.includes(document.querySelector('.body marker').id)),true);
  assert.doesNotMatch(await diagramBody.textContent(),/无法完整离线还原/); assert.deepEqual(diagramOutgoing,[]);
  await diagramBody.screenshot({path:'artifacts/connection-diagram-0.7.2.png'});
  await diagramPreview.close(); await context.setOffline(false);
  report.push('Static SVG diagram retains monitor icons, device boxes, dashed line and local arrow markers offline; Markdown retains diagram labels without repeated fallbacks.');

  payload = shortConversation();payload.mapping['assistant-2'].message.content.parts = [await readFile('tests/fixtures/ui-fidelity.txt','utf8')];
  popup = await openPopup();const fidelityMd = await download(popup,'md');const fidelityHtml = await download(popup,'html');await popup.close();
  assert.doesNotMatch(fidelityMd.content,/#each|\/each|\{item\[|动态模板/);assert.match(fidelityMd.content,/后处理与终端供水/);
  await writeFile('artifacts/ui-fidelity-0.7.3.html',fidelityHtml.content);await writeFile('artifacts/ui-fidelity-0.7.3.md',fidelityMd.content);
  const fidelity = await context.newPage();const fidelityOutgoing = [];
  fidelity.on('request',request => {if (/^https?:/.test(request.url())) fidelityOutgoing.push(request.url());});
  await context.setOffline(true);await fidelity.goto(`file:///${resolve('artifacts/ui-fidelity-0.7.3.html').replaceAll('\\','/')}`);
  const fidelityBody = fidelity.locator('.message.assistant .body').last();
  const badge = await fidelityBody.locator('.ck-badge').first().boundingBox();const explanation = await fidelityBody.locator('.ck-badge + .ck-column').first().boundingBox();
  assert.ok(badge.width < 64 && explanation.x - badge.x < 90 && explanation.width > 500,'Badge stays compact and explanation uses the row');
  const flowBody = fidelityBody.locator('.ck-column.ck-center').first();
  assert.equal(await flowBody.locator('.ck-title').count(),6);assert.equal(await flowBody.locator('.ck-icon').count(),5);
  const positions = await flowBody.locator('.ck-title').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().y));
  assert.ok(positions.every((value,index) => index === 0 || value > positions[index-1]));
  const chartBars = fidelityBody.locator('.ck-chart-bar');assert.equal(await chartBars.count(),7);
  const heights = await chartBars.evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('height'))));assert.ok(Math.abs(heights[0]/heights[5]-13) < .001);assert.equal(heights[0],heights[6]);
  assert.equal(await fidelityBody.locator('.ck-chart-data').evaluate(node => node.open),false);
  assert.doesNotMatch(await fidelityBody.textContent(),/#each|\/each|\{item\[/);
  await fidelityBody.screenshot({path:'artifacts/ui-fidelity-0.7.3-desktop.png'});
  await fidelity.locator('#reader-search').fill('泵组故障');await fidelity.waitForFunction(() => document.querySelector('.ck-chart-data').open);
  assert.equal(await fidelity.locator('svg mark').count(),0);await fidelity.locator('#clear-search').click();
  await fidelity.setViewportSize({width:390,height:844});
  assert.ok(await fidelity.evaluate(() => document.documentElement.scrollWidth <= innerWidth),'No page overflow on narrow screens');
  assert.ok(await fidelityBody.locator('.ck-chart-scroll').evaluate(node => node.scrollWidth > node.clientWidth),'Chart can scroll locally instead of shrinking labels');
  await fidelityBody.screenshot({path:'artifacts/ui-fidelity-0.7.3-mobile.png'});assert.deepEqual(fidelityOutgoing,[]);
  await fidelity.close();await context.setOffline(false);
  report.push('Reported layout cases: compact severity badges, six tuple/index flow stages with five arrows, and seven proportional bars render offline on desktop/mobile; chart data remains searchable without altering SVG.');

  payload = shortConversation();payload.mapping['assistant-2'].message.content.parts = [await readFile('tests/fixtures/ui-radar.txt','utf8')];
  popup = await openPopup();const radarMd = await download(popup,'md');const radarHtml = await download(popup,'html');await popup.close();
  assert.match(radarMd.content,/风险优先/);assert.match(radarMd.content,/\| 机制导向 \| 5 \| 3 \|/);
  assert.doesNotMatch(radarMd.content,/@const|#each|Math\.|动态模板/);
  await writeFile('artifacts/ui-radar-export.html',radarHtml.content);
  const radar = await context.newPage();const radarOutgoing = [];
  radar.on('request',request => {if (/^https?:/.test(request.url())) radarOutgoing.push(request.url());});
  await context.setOffline(true);await radar.goto(`file:///${resolve('artifacts/ui-radar-export.html').replaceAll('\\','/')}`);
  const radarBody = radar.locator('.message.assistant .body').last();
  assert.equal(await radarBody.locator('.ck-static-svg polygon').count(),7);
  assert.equal(await radarBody.locator('.ck-static-svg line').count(),6);
  assert.equal(await radarBody.locator('.ck-chart-radar').count(),2);
  assert.equal(await radarBody.locator('.ck-static-svg line').first().evaluate(node => Number(node.getAttribute('y2'))),85);
  assert.equal(await radarBody.locator('.ck-chart-radar').first().getAttribute('data-values'),'5,5,4,5,4,5');
  assert.ok(await radarBody.locator('svg polygon').evaluateAll(nodes => nodes.every(node => {const bounds = node.getBBox();return bounds.width > 0 && bounds.height > 0 && !/NaN|undefined|\{|\}/.test(node.getAttribute('points'));})));
  assert.match(await radarBody.textContent(),/图后正文应完整保留/);
  await radarBody.screenshot({path:'artifacts/ui-radar-desktop.png'});
  await radar.setViewportSize({width:390,height:844});
  assert.ok(await radar.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.ok(await radarBody.locator('.ck-chart-scroll').evaluate(node => node.scrollWidth > node.clientWidth));
  await radarBody.screenshot({path:'artifacts/ui-radar-mobile.png'});
  assert.deepEqual(radarOutgoing,[]);await radar.close();await context.setOffline(false);
  report.push('Calculated SVG radar rings/spokes and numeric radar series survive real downloads and offline desktop/mobile rendering; no unresolved template syntax, lost geometry or outgoing requests. Synthetic fixture, not the user original.');

  payload = shortConversation();payload.title = 'Live2D 制作工具';
  payload.mapping['assistant-2'].message.content.parts = ['## 制作 Live2D 模型需要什么软件？\n\n'+['Live2D Cubism Editor','CLIP STUDIO PAINT','Adobe Photoshop'].map((name,i) => `<row><Image ${i === 0 ? 'src="https://images.oaiusercontent.com/original.png"' : ''} alt="${name} 截图"/><column><text>**${i+1}. <Entity label="${name}"/>**</text>${i === 0 ? '<badge color="success">核心软件</badge>' : ''}<text>负责模型绑定、绘画与文件整理。</text><Link href="https://example.test/docs">官方网站 ↗</Link></column></row>\n\n<divider/>`).join('\n')];
  popup = await openPopup();const polished = await download(popup,'html');await popup.close();
  await writeFile('artifacts/document-polish-0.7.8.html',polished.content);
  const polish = await context.newPage();await context.setOffline(true);await polish.goto(`file:///${polished.path.replaceAll('\\','/')}`);
  const polishBody = polish.locator('.message.assistant .body').last();
  assert.equal(await polishBody.locator('strong').count(),3);
  assert.equal(await polishBody.locator('.ck-media img').count(),1);
  assert.doesNotMatch(await polishBody.textContent(),/\*\*|交互内容无法完整离线还原/);
  assert.doesNotMatch(polished.content,/已按此会话保存的当前版本导出|交互组件已保存为静态内容|部分交互或特殊内容已转为文字说明/);
  const mediaBox = await polishBody.locator('.ck-media').first().boundingBox();const columnBox = await polishBody.locator('.ck-media + .ck-column').first().boundingBox();
  assert.ok(mediaBox.width <= 134 && columnBox.width > 500);
  assert.ok(await polish.locator('.outline .question a').first().evaluate(node => Number(getComputedStyle(node).fontWeight) >= 600));
  assert.notEqual(await polish.locator('.sidebar').evaluate(node => getComputedStyle(node).backgroundColor),await polish.locator('body').evaluate(node => getComputedStyle(node).backgroundColor));
  assert.equal(await polish.locator('.search-meta,#previous-match,#next-match').count(),0);
  assert.equal(await polish.locator('#outline .subheading:visible').count(),0);
  const questionMetrics = await polish.locator('.question-text').first().evaluate(node => ({whiteSpace:getComputedStyle(node).whiteSpace,overflow:getComputedStyle(node).textOverflow,height:node.getBoundingClientRect().height,lineHeight:parseFloat(getComputedStyle(node).lineHeight)}));
  assert.equal(questionMetrics.whiteSpace,'nowrap');assert.equal(questionMetrics.overflow,'ellipsis');assert.ok(questionMetrics.height<=questionMetrics.lineHeight+1);
  const expand = polish.locator('.outline-expand:not([hidden])').first();await expand.click();assert.ok(await polish.locator('#outline .subheading:visible').count()>0);await expand.click();assert.equal(await polish.locator('#outline .subheading:visible').count(),0);
  await polish.screenshot({path:'artifacts/document-polish-0.7.8-desktop.png',fullPage:true});
  await polish.setViewportSize({width:390,height:844});await polish.waitForFunction(() => document.documentElement.scrollWidth <= innerWidth);assert.ok(await polish.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await polish.waitForFunction(() => document.querySelector('.sidebar').getBoundingClientRect().right <= 1 && document.querySelector('.content').getBoundingClientRect().left <= 1);
  await polish.screenshot({path:'artifacts/document-polish-0.7.8-mobile.png',fullPage:true});
  await polish.close();await context.setOffline(false);
  report.push('Software-card export preserves bold inline entity titles, compact media columns, matched original image placement and safe fallback links; bold question navigation on distinct sidebar and mobile overflow verified.');

  payload=shortConversation();
  payload.mapping['assistant-2'].message.content.parts=['{@body const x=1}<text>{x}</text>'];
  await source.reload();
  await source.evaluate(()=>{
    document.querySelector('[data-message-id="assistant-2"]').innerHTML='<p>正文开始</p><div data-w-component="chart" style="height:680px;width:420px;background:linear-gradient(red,blue)">图例</div><div data-w-component="chart"><div aria-hidden="true"><svg class="recharts-surface" width="300" height="120" viewBox="0 0 300 120"><path class="recharts-line-curve" stroke="blue" d="M0 0L300 120"/></svg></div></div><p>正文结束</p><div style="height:800px"></div>';
    window.scrollTo(0,0);
  });
  popup=await openPopup();
  const hybrid=await download(popup,'html');await popup.close();
  await writeFile('artifacts/hybrid17.html',hybrid.content);
  assert.ok(hybrid.content.includes('ck-visual-'),'missing chart crop');
  assert.equal(await source.evaluate(()=>scrollY),0);
  const offlineHybrid=await context.newPage();
  await context.setOffline(true);
  await offlineHybrid.goto('file:///'+hybrid.path.replaceAll('\\','/'));
  assert.equal(await offlineHybrid.locator('.ck-visual img').evaluate(img=>img.naturalHeight),680);
  assert.equal(await offlineHybrid.locator('.recharts-line-curve').count(),1);
  const colors=await offlineHybrid.locator('.ck-visual img').evaluate(img=>{
    const c=document.createElement('canvas');c.width=1;c.height=680;
    const g=c.getContext('2d');g.drawImage(img,0,0,1,680);
    return [5,535,537,675].map(y=>Array.from(g.getImageData(0,y,1,1).data));
  });
  assert.ok(colors[0][0]>240&&colors[3][2]>240&&Math.abs(colors[1][2]-colors[2][2])<5);
  await offlineHybrid.close();await context.setOffline(false);

  payload=shortConversation();payload.mapping['assistant-2'].message.content.parts=['{@body const [x,setX]=DIL.useState(1)}<text>{x.toFixed(3)}</text>'];
  await source.reload();
  await source.evaluate(()=>{document.querySelector('[data-message-id="assistant-2"]').innerHTML='<section style="border:1px solid rgb(180,190,200);padding:16px;border-radius:12px"><h2>GRPO 静态画面</h2><p>当前奖励 1.599</p><input type="range" value="0.8" min="0" max="2"><svg viewBox="0 0 200 120"><rect x="20" y="20" width="50" height="90" style="fill:rgb(0,120,255)"/></svg><button>重置权重</button></section>';});
  popup=await openPopup();const snapshotHtml=await download(popup,'html');const snapshotMd=await download(popup,'md');await popup.close();
  assert.match(snapshotMd.content,/1\.599/);assert.doesNotMatch(snapshotMd.content,/@body|toFixed|DIL.useState/);
  const snapshot=await context.newPage();await context.setOffline(true);await snapshot.goto(`file:///${snapshotHtml.path.replaceAll('\\','/')}`);
  const captured=snapshot.locator('.ck-rendered-ui');assert.equal(await captured.count(),1);assert.match(await captured.textContent(),/1\.599/);assert.equal(await captured.locator('input,button,script').count(),0);assert.equal(await captured.locator('svg rect').getAttribute('height'),'90');assert.equal(await captured.locator('svg rect').evaluate(node=>getComputedStyle(node).fill),'rgb(0, 120, 255)');
  assert.ok(await snapshot.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Captured page dimensions stay within the reader');
  await snapshot.screenshot({path:'artifacts/rendered-ui-static.png',fullPage:true});await snapshot.close();await context.setOffline(false);
  report.push('Dynamic @body source uses the currently rendered matching message as inert HTML/Markdown, retaining current value, slider state and SVG geometry/colors without running source code.');

  payload = shortConversation();
  payload.mapping['assistant-2'].message.content.parts = ['<Box background="success-soft"><Text>P2P 直连</Text><Icon name="arrow-up-down"/></Box><ImageCard/><Citation/>'];
  await source.evaluate(() => {
    document.querySelector('[data-message-id="assistant-2"]').innerHTML = '<h2>远程控制架构</h2><div style="background-color:#e1f3eb;padding:12px"><strong>P2P 直连</strong><svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4v15 M5 7l3-3 3 3 M16 20V5 M13 17l3 3 3-3" fill="none" stroke="#168840" stroke-width="2"/></svg></div><p><img alt="软件缩略图" src="https://images.oaiusercontent.com/original.png"></p><button aria-label="来源"><a href="https://example.test/source">官方资料</a></button>';
  });
  popup = await openPopup();const cards = await download(popup, 'html');await popup.close();
  const cardReader = await context.newPage();const cardOutgoing = [];
  cardReader.on('request', request => {if (/^https?:/.test(request.url())) cardOutgoing.push(request.url());});
  await context.setOffline(true);await cardReader.goto(`file:///${cards.path.replaceAll('\\','/')}`);
  const cardBody = cardReader.locator('.ck-rendered-ui');
  assert.equal(await cardBody.count(),1);
  assert.equal(await cardBody.locator('a[href="https://example.test/source"]').textContent(),'官方资料');
  assert.equal(await cardBody.locator('svg path').evaluate(node=>getComputedStyle(node).stroke),'rgb(22, 136, 64)');
  assert.equal(await cardBody.locator('strong').evaluate(node=>getComputedStyle(node.parentElement).backgroundColor),'rgb(225, 243, 235)');
  assert.equal(await cardBody.locator('.ck-captured-media img').evaluate(node=>node.complete&&node.naturalWidth>0),true);
  assert.doesNotMatch(await cardBody.textContent(),/交互内容无法完整离线还原/);
  assert.deepEqual(cardOutgoing,[]);
  await cardBody.screenshot({path:'artifacts/source-cards-offline.png'});await cardReader.close();await context.setOffline(false);
  report.push('Static source links, embedded thumbnail, decorative colored SVG and panel background survive offline export through the toolbar.');

  payload = longConversation(6);
  payload.mapping.m1.message.content.parts = ['<Box><Text>历史图文卡片</Text><ImageCard/><Citation/><WebPreview/></Box>'];
  payload.mapping.m3.message.content.parts = [await readFile('tests/fixtures/ui-radar.txt','utf8')];
  payload.mapping.m5.message.content.parts = ['{@body const [value,setValue]=DIL.useState(1)}<Text>{value.toFixed(3)}</Text>'];
  await source.reload();
  await source.evaluate(() => {
    const scroller = document.querySelector('main');
    scroller.style.cssText = 'height:400px;overflow-y:auto;overflow-anchor:none';
    scroller.innerHTML = '<div style="height:2500px"><div id="mounted-turns" style="position:sticky;top:0"></div></div>';
    const mount = () => {
      const panel = (id, content) => `<div data-virtualized-turn><div class="MarkdownRoot-test" style="height:200px"><div style="height:200px"><div data-dil-source-message-id="${id}"><div data-dil-response data-dil-message-id="${id}" data-d-direction="col" style="display:flex;flex-direction:column">${content}</div></div></div></div></div>`;
      const radar = panel('m3', '<p>雷达图预览</p><svg viewBox="0 0 16 16"><path d="M1 1L2 2"/></svg><img alt="图片">');
      const old = `<h2>历史图文卡片</h2>
        <div data-d-component="table" style="display:flex;width:1000px;height:32px;margin-inline:-100px">
          <div data-d-table-viewport="true" style="width:1000px;height:32px;padding-inline-start:220px"><table><tbody>
            <tr><td>对比维度</td><td>第一项</td></tr><tr><td>免费版</td><td>第二项</td></tr><tr><td>企业管理</td><td>第三项</td></tr>
          </tbody></table></div>
        </div>
        <p>表格下方的资料说明</p>
        <div data-d-component="badge" data-d-hoverable><span data-d-component="favicon"></span>网页来源胶囊</div>
        <div data-d-component="row" style="display:flex;gap:12px;width:600px;height:64px">
          <div data-d-image-frame style="width:112px;height:64px"><div data-d-component="image" style="display:grid;width:112px;height:64px">
            <img alt="无法读取的远程缩略图标题" src="https://assets.example.test/missing.png" style="width:112px;height:432px">
            <div data-d-image-loading>加载缩略图</div><div class="Overlay-test"><button>Open 缩略图浮层</button></div><div class="absolute bottom-2"><a href="https://example.test/image-source">图片底部网址浮层</a></div>
          </div></div><p>卡片右侧正文</p>
        </div>
        <p>卡片之后的段落</p>
        <img alt="软件缩略图" src="https://images.oaiusercontent.com/original.png"><a href="https://example.test/source">官方资料</a>`;
      const latest = '<h2>GRPO 奖励函数模拟器</h2><p>正确性权重 1.00 · 格式奖励权重 0.80 · 长度惩罚权重 0.25 · KL 惩罚权重 0.15</p><div data-slider-style="continuous"><span role="slider" aria-valuenow="0.8" aria-valuemin="0" aria-valuemax="2"></span></div><svg viewBox="0 0 200 120"><rect width="50" height="90" fill="blue"/></svg>';
      const visible = scroller.scrollTop <= 420 ? panel('m1', old) : scroller.scrollTop >= 1500 && scroller.scrollTop <= 1950 ? panel('m5', latest) : '<div data-virtualized-turn>当前载入的普通消息</div>';
      scroller.querySelector('#mounted-turns').innerHTML = radar + visible;
    };
    scroller.scrollTop = 2100;
    mount();
    scroller.addEventListener('scroll',mount);
  });
  popup = await openPopup();
  const originalScrollTop = await source.locator('main').evaluate(node => node.scrollTop);
  const combined = await download(popup,'html');await popup.close();
  assert.equal(await source.locator('main').evaluate(node => node.scrollTop),originalScrollTop);
  assert.doesNotMatch(combined.content,/无法完整离线还原|@body|toFixed/);
  const combinedReader = await context.newPage();
  await context.setOffline(true);
  await combinedReader.goto(`file:///${combined.path.replaceAll('\\','/')}`);
  assert.equal(await combinedReader.locator('#message-2 .ck-captured-media img').evaluate(img => img.complete && img.naturalWidth > 0),true);
  assert.equal(await combinedReader.locator('#message-2 .body a[href="https://example.test/source"]').textContent(),'官方资料');
  const historicalBody = combinedReader.locator('#message-2 .body');
  assert.doesNotMatch(await historicalBody.textContent(),/网页来源胶囊|无法读取的远程缩略图标题|加载缩略图|Open 缩略图浮层|图片底部网址浮层/);
  assert.equal(await historicalBody.locator('[data-d-image-frame] .ck-captured-media').textContent(),'');
  assert.ok(await historicalBody.locator('[data-d-image-frame]').evaluate(node => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().height > 0));
  assert.ok(await historicalBody.locator('[data-d-image-frame]').evaluate(node => {
    const frame = node.getBoundingClientRect();
    const placeholder = node.querySelector('.ck-captured-media').getBoundingClientRect();
    return placeholder.bottom <= frame.bottom + 1;
  }), 'Empty image placeholder stays inside its reserved frame');
  for (const width of [1280,390]) {
    await combinedReader.setViewportSize({width,height:900});
    assert.ok(await historicalBody.evaluate(body => {
      const table = body.querySelector('table').getBoundingClientRect();
      const note = [...body.querySelectorAll('p')].find(node => node.textContent === '表格下方的资料说明').getBoundingClientRect();
      return note.top >= table.bottom && Math.abs(table.left - body.getBoundingClientRect().left) <= 1;
    }), `Table starts at the body margin and remains above its note at ${width}px`);
    assert.ok(await historicalBody.evaluate(body => {
      const nestedScroll = [body,...body.querySelectorAll('*')].some(node =>
        node.clientHeight > 0 && node.scrollHeight > node.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(node).overflowY));
      const wrapper = body.firstElementChild;
      return !nestedScroll && wrapper.getBoundingClientRect().height >= wrapper.scrollHeight - 2;
    }), `Answer expands without a nested vertical scrollbar at ${width}px`);
  }
  assert.equal(await combinedReader.locator('#message-4 .ck-static-svg polygon').count(),7);
  assert.ok(await combinedReader.locator('#message-4 .ck-static-svg polygon').first().evaluate(node => node.getBBox().width > 0));
  assert.match(await combinedReader.locator('#message-6 .body').textContent(),/1\.00.*0\.80.*0\.25.*0\.15/);
  assert.equal(await combinedReader.locator('#message-6 .ck-static-track').getAttribute('aria-label'),'0.8');
  assert.equal(await combinedReader.locator('#message-6 svg rect').getAttribute('height'),'90');
  await writeFile('artifacts/combined-rich-export-0.7.12.html',combined.content);
  await combinedReader.close();await context.setOffline(false);
  await source.reload();
  report.push('A single offline download preserves the saved radar SVG in place of an unreadable preview, retains the GRPO sliders and current values, and loads an older image card and source link. Source scroll position restored.');

  await source.evaluate(() => { const button = document.createElement('button'); button.dataset.testid = 'stop-button'; document.body.append(button); });
  popup = await openPopup();
  assert.equal(await popup.locator('#export').isDisabled(), true);
  assert.match(await popup.locator('#status').textContent(), /生成/);
  await popup.close();
  await source.goto('https://example.com/');
  popup = await openPopup();
  assert.equal(await popup.locator('#export').isDisabled(), true);
  assert.equal(await popup.locator('#status').textContent(),'请打开 ChatGPT、DeepSeek 或 Gemini 的页面再进行导出');
  report.push('Streaming responses and unsupported websites are blocked.');
  assert.deepEqual(errors, []);
  await writeFile('artifacts/browser-report.json', JSON.stringify({ browser: context.browser()?.version(), fixtureOnly: true, status: 'passed', results: report, errors }, null, 2));
  console.log(report.join('\n'));
} catch (error) {
  await writeFile('artifacts/browser-report.json', JSON.stringify({ browser: context.browser()?.version(), fixtureOnly: true, status: 'failed', results: report, errors: [...errors, String(error)] }, null, 2));
  console.error('Completed:', report);
  throw error;
} finally { await context.close(); }
