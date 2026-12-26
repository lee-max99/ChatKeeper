import {geminiNodes,geminiUser} from './gemini';
import {deepSeekNodes,deepSeekRole} from './deepseek';
import { visible } from './collector';
import { markdownToHtml } from './markdown-renderer';
import type { Conversation } from './types';

export type OutlineEntry = { element: HTMLElement | null; target: HTMLElement | null; text: string; identity: string; domIdentity?: string };
export type QuestionEntry = OutlineEntry & { element: HTMLElement; target: HTMLElement };
const USER = '[data-message-author-role="user"]';
const ASSISTANT = '[data-message-author-role="assistant"], [data-message-role="assistant"], [data-turn="assistant"]';
const TURN = '[data-testid^="conversation-turn-"], [data-turn]';
const USER_CONTENT = `${USER}, [data-testid="user-message"], .user-message-bubble-color, [data-message-role="user"]`;
const BLOCK = /^(ADDRESS|ARTICLE|BLOCKQUOTE|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|H[1-6]|HEADER|HR|LI|MAIN|OL|P|PRE|SECTION|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/;

// Only layout boundaries separate text: inline emphasis must not turn “共12篇” into “共 12 篇”.
function flowText(root: Node): string {
  const parts: string[] = [];
  const visit = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) { parts.push(node.textContent || ''); return; }
    const boundary = node.nodeType === Node.ELEMENT_NODE && (node.nodeName === 'BR' || BLOCK.test(node.nodeName));
    if (boundary) parts.push(' ');
    node.childNodes.forEach(visit);
    if (boundary) parts.push(' ');
  };
  visit(root);return parts.join('');
}

function questionText(element: HTMLElement, separator?: ''): string {
  const clone = element.cloneNode(true) as HTMLElement;
  const originals = [...element.querySelectorAll('*')]; const copies = [...clone.querySelectorAll('*')];
  originals.forEach((node, index) => {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node);
    if (style?.display === 'none' || style?.visibility === 'hidden') copies[index].remove();
  });
  clone.querySelectorAll('script, style, nav, textarea, [hidden], [aria-hidden="true"], .sr-only').forEach(node => node.remove());
  clone.querySelectorAll('button, [role="button"]').forEach(node => {
    const label = (node.getAttribute('aria-label') || node.textContent || '').trim();
    if (/^(编辑(?:消息)?|复制(?:消息)?|edit(?: message)?|copy(?: message)?)$/i.test(label) || !label) node.remove();
  });
  clone.querySelectorAll('img').forEach(node => node.replaceWith(element.ownerDocument.createTextNode(node.alt || '图片')));
  if (separator === undefined) return normalized(flowText(clone));
  const walker = element.ownerDocument.createTreeWalker(clone, NodeFilter.SHOW_TEXT); const parts: string[] = [];
  while (walker.nextNode()) parts.push(walker.currentNode.textContent || '');
  return parts.join(separator).replace(/\s+/g, ' ').trim();
}

export function collectQuestions(doc: Document): QuestionEntry[] {
  if(doc.location?.origin==='https://gemini.google.com')return geminiNodes(doc).filter(geminiUser).map(element=>({
    element,target:element.querySelector<HTMLElement>('.query-text,.query-text-line')||element,text:questionText(element.querySelector<HTMLElement>('.query-text')||element)||'附件',identity:''
  }));
  if(doc.location?.origin==='https://chat.deepseek.com'){
    return deepSeekNodes(doc).filter(n=>deepSeekRole(n)==='user').map(element=>({
      element,target:element,text:questionText(element)||'图片或附件',identity:element.dataset.messageId||''
    }));
  }
  const scope = doc;
  const candidates = new Set<HTMLElement>(scope.querySelectorAll<HTMLElement>(USER_CONTENT));
  for (const turn of scope.querySelectorAll<HTMLElement>(TURN)) {
    if (turn.getAttribute('data-turn') === 'assistant') continue;
    const content = turn.querySelector<HTMLElement>(USER_CONTENT);
    if (!content && turn.querySelector(ASSISTANT)) continue;
    const heading = turn.querySelector('h2, h3, h4, h5, h6, [data-message-role]')?.textContent?.trim() || '';
    if (content || turn.getAttribute('data-turn') === 'user' || /^(you said|you|你说|您说|用户)\s*[:：]?$/i.test(heading)) {
      candidates.add(content || turn.querySelector<HTMLElement>('.whitespace-pre-wrap') || turn);
    }
  }
  const seen = new Set<HTMLElement>(); const entries: QuestionEntry[] = [];
  for (const element of [...candidates].sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)) {
    if (element.closest(`nav, aside, form, footer, ${ASSISTANT}`) || element.parentElement?.closest(USER) || !visible(element)) continue;
    const target = element.closest<HTMLElement>(TURN) || element;
    if (seen.has(target)) continue;
    const text = questionText(element);
    if (!text) continue;
    const marker = element.closest('[data-message-id]') || element.querySelector('[data-message-id]') || target.querySelector('[data-message-id]');
    seen.add(target); entries.push({ element, target, text, identity: marker?.getAttribute('data-message-id') || '' });
  }
  return entries;
}

const normalized = (text: string) => text.replace(/\s+/g, ' ').trim();
type SavedQuestion = { text: string; identity: string; aliases: Set<string>; raw: string; prompt: string };
const preparedQuestions = new WeakMap<Conversation, { questions: SavedQuestion[]; answerTexts?: string[] }>();

export function outlinePageFingerprint(doc: Document): string {
  if(doc.location?.origin==='https://gemini.google.com')return JSON.stringify(geminiNodes(doc).map(n=>n.textContent));
  if(doc.location?.origin==='https://chat.deepseek.com')return JSON.stringify(deepSeekNodes(doc).map(n=>[n.dataset.messageId,n.textContent]));
  const parts: string[] = []; const visibility = new WeakMap<Element, boolean>();
  // Share ancestor checks across text nodes; avoid a full style walk for each token.
  const included = (element: Element): boolean => {
    const cached = visibility.get(element);
    if (cached !== undefined) return cached;
    let ok = !element.matches('nav, aside, form, footer, button, textarea, [contenteditable="true"], script, style, #chatkeeper-widget, [hidden], [aria-hidden="true"]')
      && (!element.parentElement || included(element.parentElement));
    if (ok) {
      const style = doc.defaultView?.getComputedStyle(element);
      ok = style?.display !== 'none' && style?.visibility !== 'hidden';
    }
    visibility.set(element, ok);
    return ok;
  };
  for (const scope of doc.querySelectorAll<HTMLElement>('main, [role="main"]')) {
    if (!included(scope) || scope.parentElement?.closest('main, [role="main"]')) continue;
    const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement;
      const text = normalized(walker.currentNode.textContent || '');
      if (text && parent && included(parent)) parts.push(text);
    }
    scope.querySelectorAll('img').forEach(element => {
      if (included(element)) parts.push(`attachment:${element.alt || '图片'}`);
    });
    scope.querySelectorAll('[data-message-id]').forEach(element => {
      if (included(element)) parts.push(`id:${element.getAttribute('data-message-id')}`);
    });
  }
  return JSON.stringify(parts);
}

export function savedQuestionOutline(data: Conversation, doc: Document): OutlineEntry[] {
  let prepared = preparedQuestions.get(data);
  if (!prepared) {
    const aliasesById=new Map<string,string[]>();
    for(const ids of data.sourceMessageIds || []) for(const id of ids) aliasesById.set(id,ids);
    const questions = data.messages.flatMap(message => {
      if (message.role !== 'user') return [];
      const template = doc.createElement('template');
      template.innerHTML = message.markdown !== undefined ? markdownToHtml(message.markdown) : message.html;
      template.content.querySelectorAll('img').forEach(img => img.replaceWith(doc.createTextNode(img.alt || '图片')));
      const text = normalized(flowText(template.content)) || '图片或附件';
      // Export annotations are not part of the bubble text on the live page.
      const prompt = normalized((message.markdown || '').replace(/^> (?:附件：.*（文件未嵌入）|图片：.*（原图读取受限时请在原对话查看）)\s*$/gm, ''));
      const aliases = aliasesById.get(message.id) || [];
      return [{ text, prompt, identity: message.id, aliases: new Set([message.id, ...aliases]), raw: normalized(message.markdown || text) }];
    });
    prepared = { questions }; preparedQuestions.set(data, prepared);
  }
  const saved = prepared.questions;
  // Only ambiguous, unmarked prompts need to be checked against quoted answers.
  const answers = () => {
    if (prepared.answerTexts) return prepared.answerTexts;
    const answerTexts = new Set<string>();
    for (const message of data.messages) {
      if (message.role === 'user') continue;
      const template = doc.createElement('template');
      template.innerHTML = message.markdown !== undefined ? markdownToHtml(message.markdown) : message.html;
      template.content.querySelectorAll('img').forEach(img => img.replaceWith(doc.createTextNode(img.alt || '图片')));
      const text = normalized(flowText(template.content)) || '图片或附件';
      answerTexts.add(text); answerTexts.add(normalized(template.content.textContent || '')); answerTexts.add(normalized(message.markdown || text));
      const walker = doc.createTreeWalker(template.content, NodeFilter.SHOW_TEXT); const parts: string[] = [];
      while (walker.nextNode()) parts.push(walker.currentNode.textContent || '');
      answerTexts.add(normalized(parts.join(' ')));
    }
    return prepared.answerTexts = [...answerTexts];
  };
  const promptCounts = new Map<string, number>();
  for (const entry of saved) {
    for (const key of new Set([entry.prompt, entry.text, entry.raw])) promptCounts.set(key, (promptCounts.get(key) || 0) + 1);
  }
  const keysFor = (entry: SavedQuestion) => entry.prompt && promptCounts.get(entry.prompt) === 1
    ? [entry.text, entry.raw, entry.prompt] : [entry.text, entry.raw];
  const desired = new Set(saved.flatMap(keysFor));
  const scopes = [...doc.querySelectorAll<HTMLElement>('main, [role="main"]')].filter(visible);
  const knownQuestions = collectQuestions(doc);
  // The common case needs no scan of unmarked answer text.
  const identified = new Map(knownQuestions.filter(q => q.identity).map(q => [q.identity, q]));
  if (saved.length && identified.size === knownQuestions.length && identified.size > 0) {
    const direct = saved.map(entry => [...entry.aliases].map(id => identified.get(id)).find(Boolean));
    const hits=direct.filter(Boolean);
    if (hits.length<saved.length && hits.length===identified.size && new Set(hits).size===hits.length &&
        scopes.every(scope=>[...scope.childNodes].every(n=>n instanceof Element ? n.matches(USER_CONTENT+',[data-turn="user"],'+ASSISTANT) : !n.textContent?.trim()))) {
      return saved.map((entry,i)=>({element:direct[i]?.element??null,target:direct[i]?.target??null,text:entry.text,identity:entry.identity,domIdentity:direct[i]?.identity}));
    }
    if (direct.every(Boolean) && new Set(direct).size === saved.length) {
      return saved.map((entry, i) => ({ ...direct[i]!, text: entry.text, identity: entry.identity, domIdentity: direct[i]!.identity }));
    }
  }
  const knownTexts = new Map(knownQuestions.map(entry => [entry.element, entry.text]));
  const knownRawTexts = new Map(knownQuestions.map(entry => [entry.element, questionText(entry.element, '')]));
  const descendants=new WeakMap<Element,number>();
  for(const q of knownQuestions)for(let node:Element|null=q.element;node;node=node.parentElement)
    descendants.set(node,(descendants.get(node)||0)+1);
  const inspected=new Set<HTMLElement>();
  const excluded='nav, aside, form, button, script, style, '+ASSISTANT;
  const candidates = new Set<HTMLElement>(knownQuestions.map(entry => entry.element));
  for (const scope of scopes) {
    scope.querySelectorAll<HTMLElement>('[data-message-id]').forEach(element => candidates.add(element));
    const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node){
        if(node.nodeType===Node.TEXT_NODE)return NodeFilter.FILTER_ACCEPT;
        return (node as Element).matches(excluded)?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_SKIP;
      }
    });
    while (walker.nextNode()) {
      let element = walker.currentNode.parentElement;
      if (!walker.currentNode.textContent?.trim() || element?.closest(`nav, aside, form, button, script, style, ${ASSISTANT}`)) continue;
      for (let depth = 0; element && element !== scope && depth < 4; depth++, element = element.parentElement) {
        if(inspected.has(element))continue;
        inspected.add(element);
        if (desired.has(normalized(element.textContent || '')) || desired.has(normalized(flowText(element)))) candidates.add(element);
      }
    }
  }
  const messageLocal = (element: HTMLElement) => {
    if (element.querySelector(ASSISTANT)) return false;
    const turns = [...element.querySelectorAll(TURN)];
    // Nested markers may describe one turn; sibling turns must never be concatenated into a prompt.
    if (turns.filter(turn => !turns.some(other => other !== turn && other.contains(turn))).length > 1) return false;
    return (descendants.get(element)||0) <= 1;
  };
  const ordered = [...candidates].filter(element => visible(element) && !element.closest(`nav, aside, form, ${ASSISTANT}`) && messageLocal(element))
    .sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  const used = new Set<HTMLElement>();
  const usedAncestors=new WeakSet<Element>();

  const outline: OutlineEntry[] = saved.map(entry => ({ text: entry.text, identity: entry.identity, element: null, target: null }));
  const targetOf = (element: HTMLElement) => element.closest<HTMLElement>(TURN) || element;
  const overlaps = (a: HTMLElement, b: HTMLElement) => a.contains(b) || b.contains(a);
  const byId=new Map<string,HTMLElement>();
  const targets=new Map<HTMLElement,HTMLElement>();
  const targetFor=(el:HTMLElement)=>{
    let target=targets.get(el);
    if(!target){target=targetOf(el);targets.set(el,target)}
    return target;
  };
  for(const element of ordered){
    const id=element.getAttribute('data-message-id');
    if(id&&!byId.has(id))byId.set(id,element);
  }
  const available=(element:HTMLElement)=>{
    const target=targetFor(element);
    if(usedAncestors.has(target))return false;
    for(let node:HTMLElement|null=target;node;node=node.parentElement)if(used.has(node))return false;
    return true;
  };
  const bind = (index: number, element: HTMLElement) => {
    const target = targetOf(element);
    outline[index].element = element; outline[index].target = target; used.add(target);
    for(let node:Element|null=target;node;node=node.parentElement)usedAncestors.add(node);
    const marker = element.closest('[data-message-id]') || element.querySelector('[data-message-id]') || target.querySelector('[data-message-id]');
    outline[index].domIdentity = marker?.getAttribute('data-message-id') || '';
  };
  // Reserve identified messages first, so an earlier repeated text cannot steal their targets.
  saved.forEach((entry, index) => {
    for(const id of entry.aliases){
      const element=byId.get(id);
      if(element&&available(element)){bind(index,element);break}
    }
  });
  const groups = new Map<string, number[]>();
  saved.forEach((entry, index) => {
    if (outline[index].target) return;
    const group = groups.get(entry.text) || []; group.push(index); groups.set(entry.text, group);
  });
  // Index each remaining DOM candidate once, even when hundreds of turns are unmounted.
  const buckets=new Map<string,HTMLElement[]>();
  if(groups.size)for(const element of ordered){
    if(!available(element)||(descendants.get(element)||0)>(knownTexts.has(element)?1:0))continue;
    const text=normalized(element.textContent||'');
    const raw=knownRawTexts.get(element)||text;
    const flow=knownTexts.get(element)||normalized(flowText(element));
    const bubble = knownTexts.has(element) ? element.querySelector<HTMLElement>('.whitespace-pre-wrap') : null;
    const prompt = bubble ? normalized(flowText(bubble)) : '';
    const keys=new Set([text,raw,prompt].filter(key=>desired.has(key)));
    if(!keys.size&&desired.has(flow))keys.add(flow);
    if(!keys.size)continue;
    if(!knownQuestions.some(q=>q.element.contains(element))&&answers().some(a=>a.includes(text)||a.includes(flow)))continue;
    for(const key of keys){
      const bucket=buckets.get(key)||[];
      bucket.push(element);buckets.set(key,bucket);
    }
  }
  for (const indices of groups.values()) {
    const texts = new Set(indices.flatMap(index => keysFor(saved[index])));
    const matches: HTMLElement[] = [];
    const pool=new Set([...texts].flatMap(key=>buckets.get(key)||[]));
    for(const element of [...pool].sort((a,b)=>a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1)){
      if(available(element)&&!matches.some(match=>overlaps(targetFor(match),targetFor(element))))matches.push(element);
    }
    // Partial loading makes identical prompts ambiguous. Keep the directory but defer jumping.
    if (matches.length === indices.length) indices.forEach((index, offset) => bind(index, matches[offset]));
  }
  return outline;
}

let lastHighlight: Animation | undefined;
export function jumpToQuestion(entry: OutlineEntry): boolean {
  if (!entry.target?.isConnected || !visible(entry.target) || entry.element?.closest(ASSISTANT) || entry.target.closest(ASSISTANT)) return false;
  const oldMargin = entry.target.style.scrollMarginTop;
  entry.target.style.scrollMarginTop = '80px';
  try {
    entry.target.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
  } finally { entry.target.style.scrollMarginTop = oldMargin; }
  try {
    lastHighlight?.cancel();
    lastHighlight = entry.target.animate?.([{outline:'2px solid #c4b5fd',outlineOffset:'5px'},{outline:'2px solid transparent',outlineOffset:'5px'}],
      {duration:matchMedia('(prefers-reduced-motion: reduce)').matches ? 500 : 1500,easing:'ease-out'});
  } catch { /* Visual emphasis is optional; navigation has already succeeded. */ }
  return true;
}
