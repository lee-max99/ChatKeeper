import {deepSeekHistory} from './deepseek-api';
import type { Conversation, ChatMessage } from './types';

export const isDeepSeek = () => location.origin === 'https://chat.deepseek.com';
export function deepSeekNodes(document:Document) {
  const selector = '.ds-message,[data-message-author-role="user"],[data-message-author-role="assistant"],[data-role="user"],[data-role="assistant"]';
  const nodes = [...document.querySelectorAll<HTMLElement>(selector)].filter(n =>
    !n.parentElement?.closest(selector) && !n.closest('nav,aside,[hidden],[aria-hidden="true"]') && n.getClientRects().length
  );
  return nodes;
}
export function deepSeekRole(node: HTMLElement) {
      const explicit = node.dataset.messageAuthorRole || node.dataset.role || node.querySelector<HTMLElement>('[data-message-author-role]')?.dataset.messageAuthorRole;
      const role: ChatMessage['role'] = explicit === 'assistant' || (!explicit && node.querySelector('.ds-markdown')) ? 'assistant' : 'user';
  return role;
}
function cleanDeepSeekBody(body: HTMLElement, role: ChatMessage['role']) {
  // Remove media before the shared exporter creates offline resource labels.
  for (const media of body.querySelectorAll('img,video,audio,picture')) {
    const link = media.closest('a');
    media.remove();
    if (link && !link.textContent?.trim()) link.remove();
  }
  if (role !== 'assistant') return;
  const metadata = '.ds-think-content,.ds-think-header,.ds-thinking,.ds-reasoning,think,[data-role="reasoning"],[data-type="thinking"],[data-testid="thinking"],.ds-search-results';
  body.querySelectorAll(metadata).forEach(n => {
    if (!n.closest('pre,code')) n.remove();
  });
  // Search summaries and reasoning controls sit outside the rendered answer.
  const blocks = [...body.querySelectorAll('.ds-markdown')].filter(n => !n.parentElement?.closest('.ds-markdown'));
  if (blocks.length) {
    const heading = /^(?:已深度思考|已思考|思考过程|深度思考|Thought for|Thinking)(?:[（(\s]|$)/i;
    const hasReasoning = [...body.querySelectorAll('div,span,summary')].some(n =>
      !n.closest('.ds-markdown') && !n.children.length && heading.test(n.textContent?.trim() || ''));
    body.replaceChildren(...(hasReasoning ? blocks.slice(-1) : blocks));
  }
}

export function readDeepSeek(includeMessages: boolean, cache?:WeakMap<HTMLElement,ChatMessage>) {
  if (location.origin !== 'https://chat.deepseek.com') throw Error('页面已切换，请重新打开插件。');
  const generating = [...document.querySelectorAll(
    '[data-is-streaming="true"],[data-testid="stop-button"],[aria-label*="停止生成"],[aria-label="Stop generating"],[title="停止生成"]'
  )].some(node => node.getClientRects().length);
  const active = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')].find(a => a.href === location.href);
  const title = document.title.replace(/\s*[-–—|]\s*DeepSeek.*$/i,'').trim();
  const data: Conversation = {
    title: (title && !/^DeepSeek$/i.test(title) ? title : active?.innerText.trim()) || 'DeepSeek 对话',
    url: location.href, exportedAt: new Date().toISOString(), warnings: [], messages: []
  };
  const nodes = deepSeekNodes(document);
  if (!nodes.length && !generating) throw Error('请打开 ChatGPT 或 DeepSeek 的页面再进行导出');
  if (includeMessages && !generating) {
    for (const node of nodes) {
      const role = deepSeekRole(node);
      const cached=cache?.get(node);
      if(cached && cached.role===role){
        data.messages.push({...cached});continue;
      }
      const body = node.cloneNode(true) as HTMLElement;
      cleanDeepSeekBody(body, role);
      body.querySelectorAll('script,style,button,[role="button"],.ds-icon-button,.ds-code-block-banner,.ds-think-content,[hidden],[aria-hidden="true"],textarea,svg').forEach(n => n.remove());
      body.querySelectorAll('.ds-code-block').forEach(block => {
        const pre = block.querySelector('pre');
        if (pre) block.replaceWith(pre);
      });
      if (role === 'user') body.classList.add('whitespace-pre-wrap');
      if (!body.textContent?.trim()) continue;
      const id = node.dataset.messageId || 'ds-'+data.messages.length;
      data.messages.push({id,stable:!!node.dataset.messageId,role,html:body.outerHTML});
      cache?.set(node,data.messages[data.messages.length-1]);
    }
    if (!data.messages.length) throw Error('未读取到对话内容，请刷新后重试。');
  }
  return {data,generating};
}

export async function readCurrentDeepSeek(signal: AbortSignal) {
  const url=location.href;
  const id=location.pathname.match(/^\/a\/chat\/s\/([\w-]+)\/?$/)?.[1];
  if(id){
    try {
      const data=await deepSeekHistory(id,signal);
      signal.throwIfAborted();
      if(location.href!==url)throw Error('对话已切换');
      if(data.messages.length>=deepSeekNodes(document).length)return {...data,url};
    } catch {
      signal.throwIfAborted();
      if(location.href!==url)throw Error('对话已切换');
    }
  }
  return collectDeepSeek(signal);
}

function messageScroller(first: HTMLElement) {
  for (let el = first.parentElement; el; el = el.parentElement) {
    if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return el;
  }
  return document.scrollingElement || document.documentElement;
}

// A virtual list can discard the preceding messages as each new viewport renders.
export async function collectDeepSeek(signal: AbortSignal): Promise<Conversation> {
  const url = location.href;
  const check = () => {
    signal.throwIfAborted();
    if (location.href !== url) throw Error('对话已切换');
  };
  const wait = async (ms: number) => {
    await new Promise(resolve => setTimeout(resolve, ms));
    check();
  };
  const first = deepSeekNodes(document)[0];
  if (!first) throw Error('请等待对话加载');
  const scroller = messageScroller(first);
  const original = scroller.scrollTop;
  const originalHeight = scroller.scrollHeight;
  const atEnd = originalHeight - original - scroller.clientHeight < 3;
  const move = (top: number) => {
    scroller.scrollTo({top, behavior:'instant'});
    // Background tabs may defer native scroll events until the next paint.
    (scroller===document.scrollingElement ? document : scroller).dispatchEvent(new Event('scroll'));
  };
  const keys: string[] = [];
  const messages: ChatMessage[] = [];
  let result: Conversation | undefined;
  const cache=new WeakMap<HTMLElement,ChatMessage>();
  const invalidate=(records:MutationRecord[])=>{
    for(const record of records){
      for(let node=record.target instanceof HTMLElement?record.target:record.target.parentElement;node;node=node.parentElement){
        if(cache.delete(node))break;
      }
    }
  };
  const observer=new MutationObserver(invalidate);
  observer.observe(scroller,{subtree:true,childList:true,characterData:true,attributes:true});
  function capture() {
    invalidate(observer.takeRecords());
    check();
    const {data,generating} = readDeepSeek(true,cache);
    if (generating) throw Error('回答还在生成，请等待结束后重试。');
    result = data;
    const page = data.messages.map(m => m.stable ? 'id:'+m.id : m.role+':'+m.html);
    // Longest suffix matching the next page prefix, including repeated prompts.
    const prefix=new Uint32Array(page.length);
    for(let i=1,j=0;i<page.length;i++){
      while(j && page[i]!==page[j])j=prefix[j-1];
      if(page[i]===page[j])j++;
      prefix[i]=j;
    }
    let overlap=0;
    for(let i=Math.max(0,keys.length-page.length);i<keys.length;i++){
      while(overlap && keys[i]!==page[overlap])overlap=prefix[overlap-1];
      if(keys[i]===page[overlap])overlap++;
    }
    if (keys.length && !overlap) throw Error('历史消息未能连续加载，请刷新对话后重试。');
    for (let i=overlap; i<page.length; i++) {
      const message=data.messages[i];
      if (!message.stable) message.id='ds-'+messages.length;
      keys.push(page[i]);
      messages.push(message);
    }
  }
  try {
    // Give older history a chance to prepend before walking forwards.
    for (let i=0; i<40; i++) {
      check();
      move(0);
      await wait(240);
      const height=scroller.scrollHeight;
      const start=deepSeekNodes(document)[0]?.textContent;
      await wait(450);
      if (scroller.scrollTop<=1 && height===scroller.scrollHeight && start===deepSeekNodes(document)[0]?.textContent) break;
      if (i===39) throw Error('历史消息仍在加载，请稍后重试。');
    }
    for (let i=0; i<1000; i++) {
      capture();
      const top=scroller.scrollTop;
      if (scroller.scrollHeight-top-scroller.clientHeight<=2) {
        await wait(350);
        if (scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<=2) {
          capture();
          return {...result!,messages};
        }
        continue;
      }
      move(top+Math.max(1,Math.floor(scroller.clientHeight*0.65)));
      await wait(150);
      if (scroller.scrollTop<=top && scroller.scrollHeight-scroller.clientHeight>top+2)
        throw Error('对话滚动加载失败，请刷新后重试。');
    }
    throw Error('对话过长，未完成读取。');
  } finally {
    observer.disconnect();
    if (location.href===url) move(atEnd ? scroller.scrollHeight : original+Math.max(0,scroller.scrollHeight-originalHeight));
  }
}
