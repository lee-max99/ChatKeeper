import { floatingStyle } from './floating-style';
import { collectQuestions, outlinePageFingerprint, savedQuestionOutline, type OutlineEntry } from './question-outline';
import { chatScroller, navigateQuestion, rememberPositions, type QuestionPosition } from './question-navigation';
import { mountFloatingDownload } from './floating-download';
import { mountFloatingSelection } from './floating-selection';
import type { Conversation } from './types';
import { conversationId } from './conversation-api';

const icon = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M8 6h12M8 12h12M8 18h12" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/></svg>';
type Position = { right: number; top: number };

export function mountFloating(bridge: (type: string) => unknown): void {
  const host = document.createElement('div'); host.id = 'chatkeeper-widget';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${floatingStyle}</style><button id="launcher" title="提问目录" aria-label="打开提问目录" aria-expanded="false" aria-controls="panel">${icon}</button>
  <section id="panel" aria-label="ChatKeeper 提问目录" hidden><header id="drag-handle"><h2 id="title"></h2><button id="select-mode" type="button" aria-pressed="false" title="选择问答">选择问答</button><button id="minimize" title="收起" aria-label="收起提问目录"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 12h12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></header>
  <div class="summary"><span id="count" hidden></span><div class="search-row"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg><input id="question-search" type="search" placeholder="搜索提问" aria-label="搜索提问" autocomplete="off"></div><div id="selection-tools" hidden><span id="selected-count" aria-live="polite"></span><div><button id="select-all" type="button">全选</button><button id="clear-selection" type="button">清空</button></div><details id="selection-range"><summary>按序号选取</summary><div class="range-row"><input id="range-from" type="number" min="1" placeholder="起始" aria-label="起始提问序号"><span>—</span><input id="range-to" type="number" min="1" placeholder="结束" aria-label="结束提问序号"><button id="select-range" type="button">选取</button></div></details></div></div>
  <nav class="outline" aria-label="当前会话的提问"><ol id="questions"></ol><p id="search-empty" hidden>没有匹配的提问</p><div id="empty" hidden><p>页面提问未识别，可读取保存的目录。</p><button id="read-outline" type="button">读取目录</button></div></nav>
  <footer class="downloads"><select id="download-format" aria-label="导出格式"><option value="md">Markdown</option><option value="html">HTML</option></select><button id="download" type="button">导出本页</button><div class="download-status" hidden><span id="download-status" role="status" aria-live="polite"></span><button id="download-retry" type="button" hidden>重试</button><button id="download-cancel" type="button" hidden>取消</button></div></footer></section>`;
  const get = <T extends HTMLElement>(id: string) => root.getElementById(id) as T;
  const launcher = get<HTMLButtonElement>('launcher'); const panel = get('panel');
  const title = get('title'); const list = get('questions'); const count = get('count'); const empty = get('empty');
  const positions = new Map<string, QuestionPosition>();
  let expanded = false; let lastUrl = ''; let dirty = true;
  let contentUrl = location.href; let waitingForContent = false;
  let contentVersion = 0; let observedContentVersion = 0;
  let entries: OutlineEntry[] = []; let buttons: HTMLButtonElement[] = [];
  let staleQuestions: OutlineEntry[] = [];
  let cacheFingerprint = ''; let readFingerprint = ''; let saved: Conversation | undefined; let automaticReadUrl = '';
  let usingSavedOutline = false; let outlineFingerprint = ''; let refreshAt = 0; let refreshRetries = 0;
  let readWasRefresh = false; let beforeReadQuestions = '';
  const questionVersion = (data?: Conversation) => JSON.stringify(data?.messages.filter(message => message.role === 'user').map(message => [message.id, message.markdown ?? message.html]));
  let position: Position | undefined; let dragged = false; let active = -1;
  let scrollFrame = 0;
  let mounted:number[]=[];
  const nearby=new Set<Element>();
  const proximity=typeof IntersectionObserver==='undefined'?undefined:new IntersectionObserver(records=>{
    for(const record of records){
      if(record.isIntersecting)nearby.add(record.target);
      else nearby.delete(record.target);
    }
    scheduleHighlight();
  },{rootMargin:'100% 0px'});
  function scheduleHighlight(){
    if(!expanded || host.hidden || navigating || document.visibilityState==='hidden'||scrollFrame)return;
    scrollFrame=requestAnimationFrame(()=>{scrollFrame=0;highlight();});
  }
  function track(next:OutlineEntry[]){
    proximity?.disconnect();nearby.clear();
    mounted=[];
    next.forEach((entry,index)=>{
      if(!entry.target?.isConnected)return;
      mounted.push(index);
      if(expanded)proximity?.observe(entry.target);
    });
    mounted.sort((a,b)=>next[a].target!.compareDocumentPosition(next[b].target!)&Node.DOCUMENT_POSITION_PRECEDING?1:-1);
  }
  function rememberNearby(){
    if(!mounted.length)return;
    const local=mounted.filter(i=>nearby.has(entries[i].target!));
    if(active>=0 && !local.includes(active))local.push(active);
    if(!local.length)local.push(mounted[0]);
    rememberPositions(local.map(i=>entries[i]),positions);
  }
  let viewport:HTMLElement|undefined;
  let clicked:HTMLElement|null=null;
  let settlingUntil=0;
  let navigationRun = 0; let navigating = false;
  let navigationStatus: {identity:string;text:string;loading:boolean} | undefined;
  let previousStatus=-1;
  function paintNavigation(): void {
    const next=navigationStatus?entries.findIndex(e=>e.identity===navigationStatus?.identity):-1;
    const changed=new Set([previousStatus,next]);
    previousStatus=next;
    for(const index of changed){
      const item=list.children[index];
      if(!item)continue;
      const state = navigationStatus?.identity === entries[index]?.identity ? navigationStatus : undefined;
      const status = item.querySelector<HTMLElement>('.question-status');
      if (status) {status.textContent = state?.text || '';status.hidden = !state?.text;}
      const button = buttons[index];
      button.setAttribute('aria-busy', String(Boolean(state?.loading)));
      button.toggleAttribute('data-retry', Boolean(state && !state.loading && state.text !== '已停止定位'));
      button.title = state?.text || entries[index].text;
      const jump = item.querySelector<HTMLElement>('.question-jump');
      if (jump) jump.title = state?.text || '定位提问';
    }
  }
  function stopNavigation(notify = false): void {
    clicked=null;
    navigationRun++;
    if (!navigationStatus || (notify && !navigating)) {navigating = false;return;}
    if (navigating && notify && navigationStatus) navigationStatus = {...navigationStatus,text:'已停止定位',loading:false};
    else navigationStatus = undefined;
    navigating = false;
    paintNavigation();
  }
  function startNavigation(entry:OutlineEntry,renderedUrl:string): void {
    if (location.href !== renderedUrl) {dirty = true;update();return;}
    if (downloads.downloading) return;
    stopNavigation();navigating = true;const token = navigationRun;
    const current = () => token === navigationRun && location.href === renderedUrl && expanded && !host.hidden;
    const progress = (text:string) => {if (current()) {navigationStatus = {identity:entry.identity,text,loading:true};paintNavigation();}};
    progress('正在定位…');
    // Process edits that arrived in the same task as the click.
    const records=observer.takeRecords();
    if(records.length)onChanges(records);
    let cached=entries;
    const user=entry.element?.closest('[data-message-author-role="user"][data-message-id]');
    let firstRead=!(user && entry.target?.isConnected && entry.target.contains(user) &&
      user.getAttribute('data-message-id')===(entry.domIdentity || entry.identity));
    const read=()=>{
      if(firstRead||dirty||cached.some(item=>item.target&&!item.target.isConnected)){
        firstRead=false; dirty=false;
        cached=usingSavedOutline&&saved?savedQuestionOutline(saved,document):collectQuestions(document);
      }
      return cached;
    };
    void navigateQuestion(entry,read,current,() => progress('正在加载，按 Esc 可停止'), positions.get(entry.identity))
      .then(result => {
        if (!current()) return;
        navigating = false;
        if(result==='found'){
          clicked=cached.find(e=>entry.identity ? e.identity===entry.identity : e.element===entry.element)?.target ?? null;
          settlingUntil=performance.now()+900;
        }
        if (result === 'found' && !dirty && entry.target?.isConnected && cached.find(e=>e.identity===entry.identity)?.target===entry.target) {
          navigationStatus=undefined; paintNavigation(); highlight(); return;
        }
        navigationStatus = result === 'found' ? undefined : {identity:entry.identity,text:'暂时无法定位，点击可重试',loading:false};paintNavigation();dirty = true;update();
      }).catch(() => {
        if (!current()) return;
        navigating = false;navigationStatus = {identity:entry.identity,text:'暂时无法定位，点击可重试',loading:false};paintNavigation();dirty = true;update();
      });
  }
  let selection: ReturnType<typeof mountFloatingSelection> | undefined; let renderedSelecting = false;

  function place(): void {
    const box = host.getBoundingClientRect();
    const width = box.width || (expanded ? 290 : 36); const height = box.height || 36;
    const right = Math.max(12, Math.min(position?.right ?? 20, Math.max(12, innerWidth - width - 12)));
    const top = Math.max(12, Math.min(position?.top ?? Math.round(innerHeight * .38), Math.max(12, innerHeight - height - 12)));
    host.style.right = `${right}px`; host.style.top = `${top}px`;
  }
  function highlight(): void {
    if (!expanded || host.hidden || navigating || !entries.length || document.visibilityState==='hidden') return;
    if(!viewport?.isConnected)viewport=chatScroller(entries);
    const nested=viewport && viewport!==document.scrollingElement ? viewport : null;
    const origin=nested ? nested.getBoundingClientRect().top+nested.clientTop : 0;
    const top=Math.max(0,origin);
    const bottom=nested ? Math.min(innerHeight,origin+nested.clientHeight) : innerHeight;
    if(bottom<=top)return;
    const atStart=viewport && viewport.scrollTop<=0 && origin>=0;
    const atEnd=!!viewport && viewport.scrollTop>0 &&
      viewport.scrollHeight-viewport.clientHeight-viewport.scrollTop<=2;
    const line=top+Math.min(240,(bottom-top)*.33);
    let current=-1;
    // Preserve an explicit jump while the browser animates, and when a short
    // final answer prevents the requested question from aligning at the top.
    if(clicked?.isConnected){
      const index=entries.findIndex(e=>e.target===clicked);
      const rect=clicked.getBoundingClientRect();
      if(index>=0 && (performance.now()<settlingUntil ||
        (rect.bottom>top && rect.top<bottom && (atEnd || Math.abs(rect.top-origin-80)<4))))current=index;
      else clicked=null;
    }
    if(current<0){
      // Mounted turns are in document order. Seek the reading line without
      // measuring every earlier answer on each frame.
      const limit=atEnd ? bottom-.01 : atStart ? top : line;
      let lo=0,hi=mounted.length;
      while(lo<hi){
        const mid=(lo+hi)>>>1;
        const node=entries[mounted[mid]].target;
        if(!node?.isConnected){dirty=true;return;}
        if(node.getBoundingClientRect().top<=limit)lo=mid+1;
        else hi=mid;
      }
      const index=mounted[Math.max(0,lo-1)];
      const rect=entries[index]?.target?.getBoundingClientRect();
      if(rect?.height && rect.top<bottom)current=index;
    }
    if (active === current) return;
    buttons[active]?.removeAttribute('aria-current');
    active = current;
    buttons[current]?.setAttribute('aria-current','location');
    if(current>=0 && !positions.has(entries[current].identity))rememberPositions([entries[current]],positions);
  }
  function render(next: OutlineEntry[]): void {
    if(navigationStatus && !navigationStatus.loading){
      const row=next.find(e=>e.identity===navigationStatus?.identity);
      if(!row || (row.target?.isConnected && navigationStatus.text!=='已停止定位')){
        navigationStatus=undefined;
        paintNavigation();
      }
    }
    const selecting = Boolean(selection?.active);
    if (selecting === renderedSelecting && next.length === entries.length && next.every((entry, index) => entry.element === entries[index].element && entry.target === entries[index].target && entry.text === entries[index].text && entry.identity === entries[index].identity && entry.domIdentity === entries[index].domIdentity)) return;
    track(next);
    if(!proximity || mounted.length<=12)rememberPositions(next, positions);
    list.classList.toggle('long-list',next.length>100);
    if (!selecting && !renderedSelecting && next.length===entries.length && next.every((e,i)=>e.identity && e.identity===entries[i].identity && e.text===entries[i].text)) {
      next.forEach((entry,i)=>{
        Object.assign(entries[i],entry,{domIdentity:entry.domIdentity});
        buttons[i].toggleAttribute('data-unmounted',!entry.target?.isConnected && !positions.has(entry.identity));
      });
      return;
    }
    renderedSelecting = selecting;
    const focused = root.activeElement;
    const focusedIndex = [...list.children].findIndex(item => item.contains(focused));
    const focusSelector = focused?.matches('input[type=checkbox]') ? 'input[type=checkbox]' : focused?.matches('.question-jump') ? '.question-jump' : '.question-button';
    const focusedEntry = entries[focusedIndex]; const scrollTop = list.parentElement!.scrollTop;
    entries = next; buttons = []; active = -1;
    const fragment = document.createDocumentFragment(); const renderedUrl = lastUrl;
    entries.forEach((entry, index) => {
      const item = document.createElement('li'); const button = document.createElement('button'); button.type = 'button';button.className = 'question-button';
      button.toggleAttribute('data-unmounted', !entry.target?.isConnected && !positions.has(entry.identity));
      const number = document.createElement('span'); number.className = 'number'; number.textContent = String(index + 1).padStart(2, '0'); number.setAttribute('aria-hidden', 'true');
      const text = document.createElement('span'); text.className = 'question-text'; text.textContent = entry.text;
      const spinner = document.createElement('span');spinner.className = 'nav-spinner';spinner.setAttribute('aria-hidden','true');
      button.title = entry.text; button.setAttribute('aria-label', `第 ${index + 1} 个提问：${entry.text}`); button.append(number, text,spinner);
      button.addEventListener('click', () => {
        if (location.href !== renderedUrl) { dirty = true; update(); return; }
        if (selection?.active) { selection.toggle(entry.identity); return; }
        startNavigation(entry,renderedUrl);
      });
      if (selecting && selection) item.append(selection.checkbox(entry, index));
      item.append(button);
      if (selecting) {
        const jump = document.createElement('button');jump.type = 'button';jump.className = 'question-jump';jump.title = '定位提问';jump.setAttribute('aria-label',`定位第 ${index + 1} 个提问`);
        jump.innerHTML = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 12h14m-5-5 5 5-5 5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        jump.addEventListener('click',() => startNavigation(entry,renderedUrl));item.append(jump);
      }
      const status = document.createElement('span');status.className = 'question-status';status.hidden = true;status.setAttribute('role','status');status.setAttribute('aria-live','polite');item.append(status);
      fragment.append(item); buttons.push(button);
    });
    list.replaceChildren(fragment);paintNavigation();filterQuestions(); count.textContent = `${entries.length} 个提问`; empty.hidden = entries.length > 0;
    if (focusedEntry && buttons.length) {
      const sameEntry = entries.findIndex(entry => (focusedEntry.element && entry.element === focusedEntry.element) || (focusedEntry.identity && entry.identity === focusedEntry.identity));
      const index = sameEntry >= 0 ? sameEntry : Math.min(focusedIndex, buttons.length - 1);
      (list.children[index].querySelector<HTMLElement>(focusSelector) || buttons[index]).focus({ preventScroll: true });
      list.parentElement!.scrollTop = scrollTop;
    }
  }
  function filterQuestions(): void {
    const query = get<HTMLInputElement>('question-search').value.trim().toLocaleLowerCase();
    let visible = 0;
    [...list.children].forEach((item, index) => { (item as HTMLElement).hidden = !entries[index].text.toLocaleLowerCase().includes(query); if (!(item as HTMLElement).hidden) visible++; });
    get('search-empty').hidden = !query || visible > 0;
  }
  get('question-search').addEventListener('input', filterQuestions);
  get('selection-range').addEventListener('toggle',place);
  function show(value: boolean): void {
    if (!value) stopNavigation();
    expanded = value; panel.hidden = !value; launcher.hidden = value;
    launcher.setAttribute('aria-expanded', String(value));
    if (value) {dirty=true;track(entries);}
    else {proximity?.disconnect();nearby.clear();}
    place();
  }
  function update(): void {
    if (!host.isConnected && document.body) document.body.append(host);
    if (location.href !== lastUrl) {
      stopNavigation();
      const changedConversation = lastUrl && new URL(lastUrl).pathname !== location.pathname;
      if (changedConversation) staleQuestions = [...staleQuestions.filter(entry => entry.element?.isConnected), ...entries];
      // Invalidate only export preparation for the previous URL, including toolbar jobs.
      bridge('CK_STATUS'); downloads.reset(); saved = undefined; cacheFingerprint = ''; get<HTMLInputElement>('question-search').value = ''; automaticReadUrl = '';
      selection?.reset();
      usingSavedOutline = false; outlineFingerprint = ''; refreshAt = 0; refreshRetries = 0;
      waitingForContent = Boolean(changedConversation && (contentUrl !== location.href || contentVersion <= observedContentVersion));
      lastFingerprint=undefined;positions.clear();track([]);
      lastUrl = location.href; dirty = true;
      entries = []; buttons = []; active = -1; list.replaceChildren();
    }
    observedContentVersion = contentVersion;
    // Navigation checks the page independently; defer full directory work until it settles.
    if (!expanded || host.hidden || navigating) return;
    const nextTitle = document.title.replace(/\s*[-–—|]\s*(?:ChatGPT|DeepSeek)\s*$/i, '').trim() || '当前会话';
    if (title.textContent !== nextTitle) { title.textContent = nextTitle; title.title = nextTitle; }
    if (dirty) {
      dirty = false; viewport=undefined;
      staleQuestions = staleQuestions.filter(entry => entry.element?.isConnected);
      const current: OutlineEntry[] = usingSavedOutline && saved && !waitingForContent ? savedQuestionOutline(saved, document) : collectQuestions(document);
      // A confirmed saved path belongs to this URL, including history shared with the previous chat.
      const next = usingSavedOutline && saved && !waitingForContent ? current :
        current.filter(entry => !staleQuestions.some(old => entry.element === old.element && entry.target === old.target && entry.text === old.text && entry.identity === (old.domIdentity ?? old.identity)));
      const newQuestions = next.length > 0 && (staleQuestions.length > 0 || contentUrl === location.href);
      if (!waitingForContent || newQuestions || !current.length) {
        waitingForContent = false;
        // Once a reused node represents the new chat, retire its earlier versions.
        staleQuestions = staleQuestions.filter(old => !next.some(entry => entry.element === old.element || entry.target === old.target));
        render(next);
      }
      count.textContent = `${entries.length} 个提问`; empty.hidden = entries.length > 0;
      if (usingSavedOutline && saved && !waitingForContent) {
        const fingerprint = pageFingerprint();
        if (fingerprint !== outlineFingerprint) {
          outlineFingerprint = fingerprint; refreshAt = Date.now() + 800; refreshRetries = 1;
        }
      }
    }
    empty.querySelector('p')!.textContent = selection?.active && !selection.ready ? '读取完整目录后即可选择。' : waitingForContent ? '正在加载当前会话的提问…' : '页面提问未识别，可读取保存的目录。';
    get('read-outline').hidden = waitingForContent;
    if (waitingForContent) { count.textContent = '0 个提问'; empty.hidden = false; }
    highlight(); place();
    if (usingSavedOutline && saved && refreshAt && Date.now() >= refreshAt && !waitingForContent && !downloads.busy && !navigating) {
      const info = bridge('CK_INFO') as { ok: boolean; data?: { generating: boolean } };
      if (info.ok && !info.data?.generating) { refreshAt = 0; downloads.start('outline'); }
    }
    if (!entries.length && !selection?.active && !waitingForContent && automaticReadUrl !== location.href) {
      try { conversationId(location.href); }
      catch { return; }
      automaticReadUrl = location.href; downloads.start('outline');
    }
  }
  launcher.addEventListener('click', event => {
    const wasDragged = dragged; dragged = false;
    if (!wasDragged || event.detail === 0) { show(true); update(); }
  });
  get('minimize').addEventListener('click', () => show(false));
  function startDrag(event: PointerEvent): void {
    if (event.button !== 0 || (event.target as Element).closest('button')) return;
    dragged = false;
    const x = event.clientX; const y = event.clientY; const box = host.getBoundingClientRect();
    const move = (next: PointerEvent) => {
      if (Math.abs(next.clientX - x) + Math.abs(next.clientY - y) < 4 && !dragged) return;
      dragged = true;
      const left = Math.max(12, Math.min(box.x + next.clientX - x, innerWidth - box.width - 12));
      position = { right: innerWidth - left - box.width, top: box.y + next.clientY - y }; place();
    };
    const stop = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); window.removeEventListener('pointercancel', stop);
      if (dragged) {
        const current = host.getBoundingClientRect(); position = { right: innerWidth - current.right, top: current.top };
        void chrome.storage.local.set({ floatingPosition: position });
      }
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', stop); window.addEventListener('pointercancel', stop);
  }
  launcher.addEventListener('pointerdown', startDrag); get('drag-handle').addEventListener('pointerdown', startDrag);
  window.addEventListener('scrollend', event => {
    if (expanded && !host.hidden && !navigating && lastUrl === location.href && !event.composedPath().includes(host)) {
      settlingUntil=0; highlight();
      rememberNearby();
    }
  }, true);
  window.addEventListener('resize', () => { lastFingerprint=undefined;viewport=undefined;place();highlight(); });
  window.addEventListener('scroll', event => {
    if (!expanded || host.hidden || navigating || scrollFrame || event.composedPath().includes(host)) return;
    // A short chat can acquire its own scrollbar as an answer grows.
    if(event.target instanceof HTMLElement && event.target!==viewport &&
      entries.some(e=>e.target && event.target instanceof HTMLElement && event.target.contains(e.target)))viewport=undefined;
    scheduleHighlight();
  }, { capture: true, passive: true });
  window.addEventListener('popstate', update); window.addEventListener('hashchange', update);
  const manualScroll = (event: Event) => {
    if (event.composedPath().includes(host)) return;
    stopNavigation(true);
  };
  window.addEventListener('wheel', manualScroll, { capture: true, passive: true });
  window.addEventListener('touchstart', manualScroll, { capture: true, passive: true });
  window.addEventListener('pointerdown', manualScroll, { capture: true, passive: true });
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') stopNavigation(true);
    else if (['PageUp', 'PageDown', 'Home', 'End', 'ArrowUp', 'ArrowDown', ' '].includes(event.key)) manualScroll(event);
  }, true);
  let updateTimer: ReturnType<typeof setTimeout> | undefined;
  let lastFingerprint:string|undefined;
  function pageFingerprint(){
    const pending=observer.takeRecords();
    if(pending.length)onChanges(pending);
    return lastFingerprint??=outlinePageFingerprint(document);
  }
  function onChanges(records:MutationRecord[]){
    lastFingerprint=undefined;
    if(observedMain && !observedMain.isConnected || !observedMain && location.hostname!=='chat.deepseek.com' && document.querySelector('main,[role="main"]'))bindObserver();
    // Track route transitions even when the launcher is collapsed.
    if ((!expanded || host.hidden) && location.href === lastUrl && !waitingForContent) return;
    if(!records.some(record=>{
      if(record.target===host||host.contains(record.target))return false;
      const el=record.target instanceof Element?record.target:record.target.parentElement;
      if(el?.closest('aside,nav,textarea,[contenteditable="true"]'))return false;
      if (record.type !== 'attributes' && el?.closest('[data-message-author-role="assistant"],[data-turn="assistant"]') &&
          ![...record.addedNodes,...record.removedNodes].some(n=>n instanceof Element && (n.matches('[data-message-id],[data-turn]') || n.querySelector('[data-message-id],[data-turn]')))) {
        cacheFingerprint=''; readFingerprint='';
        return false;
      }
      if (record.type === 'attributes' && ['class','style'].includes(record.attributeName || '')) {
        if (navigating || !el?.closest('main, [role="main"]') || el.closest('[data-message-author-role="assistant"], [data-turn="assistant"]')) return false;
      }
      return true;
    }))return;
    if (location.hostname==='chat.deepseek.com'||records.some(record => {
      if (record.type === 'attributes' && !['data-message-author-role', 'data-message-role', 'data-message-id', 'data-testid', 'data-turn'].includes(record.attributeName || '')) return false;
      const element = record.target instanceof Element ? record.target : record.target.parentElement;
      const user = '[data-message-author-role="user"], [data-message-role="user"], [data-testid="user-message"], .user-message-bubble-color, [data-turn="user"]';
      const questionChanged = (node: Node): boolean => node instanceof Element && Boolean(node.matches(user) || node.querySelector(user) || [...node.querySelectorAll('h2.sr-only, h3.sr-only, h4.sr-only, h5.sr-only, h6.sr-only')].some(heading => /^(you said|you|你说|您说|用户)\s*[:：]?$/i.test(heading.textContent?.trim() || '')));
      return Boolean(element?.closest('main, [role="main"]') && (element.closest(user) || [...record.addedNodes, ...record.removedNodes].some(questionChanged))) || [...record.addedNodes].some(node => node instanceof Element && Boolean(node.matches('main, [role="main"]') || node.querySelector('main, [role="main"]')));
    })) { contentUrl = location.href; contentVersion++; }
    dirty = true;
    if(navigating || document.visibilityState==='hidden')return;
    clearTimeout(updateTimer); updateTimer = setTimeout(update, 120);
  }
  const observer=new MutationObserver(onChanges);
  let observedMain:Element|null=null;
  function bindObserver(){
    observer.disconnect();
    observedMain=location.hostname==='chat.deepseek.com'?null:document.querySelector('main,[role="main"]');
    // Monitor replacements on the path up to the document without watching
    // every attribute and text change in the sidebar.
    for(let parent=observedMain?.parentElement;parent;parent=parent.parentElement)
      observer.observe(parent,{childList:true});
    if(observedMain && document.head)observer.observe(document.head,{childList:true,subtree:true,characterData:true});
    observer.observe(observedMain || document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ['hidden', 'aria-hidden', 'style', 'class', 'alt', 'data-turn', 'data-message-author-role', 'data-message-role', 'data-message-id', 'data-testid'] });
  }
  bindObserver();
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='hidden') {clearTimeout(updateTimer);stopNavigation(true);}
    else {dirty=true;update();}
  });
  setInterval(()=>{if(document.visibilityState!=='hidden' && (lastUrl!==location.href || !host.isConnected || (expanded && (waitingForContent || (refreshAt && Date.now()>=refreshAt))))) update();}, 1000);
  function preference(value: unknown): void { host.hidden = value === false; if (host.hidden) show(false); place(); }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.floatingEnabled) preference(changes.floatingEnabled.newValue);
  });
  void chrome.storage.local.get(['floatingEnabled', 'floatingPosition']).then(values => {
    const saved = values.floatingPosition as Partial<Position> | undefined;
    if (saved && typeof saved.right === 'number' && Number.isFinite(saved.right) && typeof saved.top === 'number' && Number.isFinite(saved.top)) position = saved as Position;
    preference(values.floatingEnabled);
  }).catch(() => {});
  const downloads = mountFloatingDownload(root, bridge, data => {
    if (data.url !== location.href) return;
    if (navigating && questionVersion(saved) !== questionVersion(data)) stopNavigation();
    // Current-URL records can supply the directory before the page replaces its old nodes.
    if (usingSavedOutline) waitingForContent = false;
    if (readWasRefresh && beforeReadQuestions === questionVersion(data) && refreshRetries > 0 && !refreshAt) {
      refreshRetries--; refreshAt = Date.now() + 1800;
    }
    saved = data; cacheFingerprint = readFingerprint; selection?.sync(data); dirty = true; update();
  }, place, {
    started(purpose, source) {
      // A background refresh shouldn't erase a failed jump or the clicked row.
      if(purpose==='download' || navigating || !usingSavedOutline)stopNavigation();
      // A joined task has no known starting DOM; only our own new read can certify its fingerprint.
      readFingerprint = source === 'new' ? pageFingerprint() : source === 'cached' ? cacheFingerprint : '';
      readWasRefresh = purpose === 'outline' && usingSavedOutline && Boolean(saved);
      beforeReadQuestions = questionVersion(saved);
      if (purpose === 'outline' || waitingForContent) usingSavedOutline = true;
      if (usingSavedOutline) { outlineFingerprint = source === 'new' ? readFingerprint : pageFingerprint(); refreshAt = 0; }
    },
    failed(error) {
      // A response starting during a read invalidates it; resume after generation, not on every token.
      if (usingSavedOutline && saved && error instanceof Error && error.message.includes('回答还在生成')) {
        refreshAt = Date.now() + 800; refreshRetries = 1;
      } else { refreshAt = 0; refreshRetries = 0; }
    },
    reuse: () => Boolean(saved && saved.url === location.href && cacheFingerprint === pageFingerprint()),
    prepareExport: () => { stopNavigation(); return selection?.prepareExport() ?? (data => data); },
    stateChanged: () => selection?.lock(),
  });
  selection = mountFloatingSelection(root, {
    cached: () => { if (saved?.url !== location.href) return undefined; usingSavedOutline = true; waitingForContent = false; return saved; }, read: () => downloads.start('outline'), changed: () => { stopNavigation(); dirty = true; update(); },
    downloading: () => downloads.downloading, availability: downloads.availability, message: downloads.message,
  });
  document.body.append(host); update();
}
