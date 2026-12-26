import {renderDiagrams} from './mermaid-chart';
import DOMPurify from 'dompurify';
import TurndownService from 'turndown';
import type { Conversation } from './types';
import { documentStyle } from './document-style';
import readerScript from './reader.js?raw';
import { markdownToHtml } from './markdown-renderer';
import { uiPaint, uiSourceToHtml } from './ui-html';
import { validImageData } from './image-assets';
import {safeSnapshotStyle} from './rendered-ui';

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
}
function safeUrl(value: string, base: string): string | null {
  try { const url = new URL(value, base); return ['https:', 'http:', 'mailto:'].includes(url.protocol) ? url.href : null; }
  catch { return null; }
}
const routineNotices = new Set([
  '已按此会话保存的当前版本导出。',
  '交互组件已保存为静态内容；动态行为请在原对话使用。',
  '部分交互或特殊内容已转为文字说明；完整界面及交互请在原对话查看。',
]);
const exportNotices = (conversation:Conversation) => conversation.warnings.filter(warning => !routineNotices.has(warning));

// Parse in an inert document; sanitize again after all transformations.
function prepare(html:string,base:string,mode:'md'|'html'){
  return prepareDocument(html,base,mode).body.innerHTML;
}
function prepareDocument(html: string, base: string, mode: 'md' | 'html'): Document {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  if (mode === 'html') {
    for(const node of doc.querySelectorAll('[data-w-component]')){
      if(!node.hasAttribute('data-d-component'))node.setAttribute('data-d-component',node.getAttribute('data-w-component')!);
    }
    doc.querySelectorAll('.ck-citation, [data-d-component="badge"][data-d-hoverable]:has([data-d-component="favicon"])')
      .forEach(node => node.remove());
    for (const frame of doc.querySelectorAll('[data-d-component="image"]:has(.ck-captured-media)')) {
      // Only the saved media slot belongs to the offline picture. Loading
      // layers, image controls and source badges use page-only positioning.
      frame.replaceChildren(...frame.querySelectorAll('.ck-captured-media'));
    }
  }
  doc.querySelectorAll('script,style,iframe,object,embed,button,textarea,select,input,[hidden],[aria-hidden="true"]').forEach(node => node.remove());
  doc.querySelectorAll('pre br').forEach(node => node.replaceWith(doc.createTextNode('\n')));
  doc.querySelectorAll('.katex').forEach(node => {
    const math = node.querySelector('math');
    const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
    const display = Boolean(node.closest('.katex-display')) || math?.getAttribute('display') === 'block';
    if (mode === 'html' && math) {
      if (display) math.setAttribute('display','block');
      node.replaceWith(math);
      return;
    }
    const replacement = doc.createElement('span');
    replacement.setAttribute('data-math', display ? 'display' : 'inline');
    replacement.textContent = tex || node.textContent || '';
    node.replaceWith(replacement);
  });
  // Purifying MathML unwraps annotation tags, which would print the TeX twice.
  if (mode === 'html') doc.querySelectorAll('math annotation,math annotation-xml').forEach(node => node.remove());
  if (mode === 'md') doc.querySelectorAll('math').forEach(node => {
    const replacement = doc.createElement('span');
    replacement.setAttribute('data-math', node.getAttribute('display') === 'block' ? 'display' : 'inline');
    replacement.textContent = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent || node.textContent || '';
    node.replaceWith(replacement);
  });
  doc.querySelectorAll('[class*="whitespace-pre-wrap"]').forEach(node => {
    const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    const texts: Text[] = [];
    while (walker.nextNode()) if (!walker.currentNode.parentElement?.closest('pre,code')) texts.push(walker.currentNode as Text);
    for (const text of texts) {
      const lines = text.data.split('\n');
      if (lines.length < 2) continue;
      const fragment = doc.createDocumentFragment();
      lines.forEach((line, index) => { if (index) fragment.append(doc.createElement('br')); fragment.append(line); });
      text.replaceWith(fragment);
    }
  });
  doc.querySelectorAll('img,video,audio').forEach(node => {
    const href = safeUrl(node.getAttribute('src') || '', base);
    const label = node.getAttribute('alt') || node.getAttribute('title') || '媒体文件';
    const replacement = doc.createElement('span');
    replacement.className = 'asset';
    if (href && node.getAttribute('src')) {
      const link = doc.createElement('a'); link.href = href; link.textContent = label; replacement.append(link);
    } else replacement.append(label);
    replacement.append('（资源未嵌入）');
    node.replaceWith(replacement);
  });
  doc.querySelectorAll('a').forEach(node => {
    const href = safeUrl(node.getAttribute('href') || '', base);
    if (href && node.hasAttribute('href')) { node.href = href; node.rel = 'noopener noreferrer'; }
    else node.removeAttribute('href');
    node.removeAttribute('target');
  });
  doc.querySelectorAll('svg,svg *').forEach(node => {
    for (const attr of [...node.attributes]) {
      if (/href$/i.test(attr.name) && !/^#ck-svg-[\w-]+$/.test(attr.value) || /url\(/i.test(attr.value) && !/^url\(#ck-svg-[\w-]+\)$/.test(attr.value)) node.removeAttribute(attr.name);
    }
  });
  DOMPurify.sanitize(doc.body, {
    IN_PLACE:true,
    USE_PROFILES: { html: true, mathMl: true, svg: true },
    ADD_TAGS: ['use'],
    FORBID_TAGS: ['form', 'input', 'button', 'textarea', 'select', 'style', 'link', 'meta', 'base', 'img', 'video', 'audio', 'source', 'image', 'foreignObject', 'animate', 'animateMotion', 'animateTransform', 'set'],
    FORBID_ATTR: ['style', 'id', 'name', 'src', 'srcset', 'background', 'autofocus', 'contenteditable'],
  });
  const result=doc;
  result.querySelectorAll('svg [data-ck-svg-id]').forEach(node => {
    const id = node.getAttribute('data-ck-svg-id') || ''; if (/^ck-svg-[\w-]+$/.test(id)) node.id = id;
    node.removeAttribute('data-ck-svg-id');
  });
  return result;
}

function markdownService(): TurndownService {
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
  service.addRule('code-block', {
    filter: 'pre',
    replacement: (_content, node) => {
      const element = node as HTMLElement;
      const code = element.querySelector('code') || element;
      const source = code.textContent || '';
      const longest = Math.max(2, ...(source.match(/`+/g) || []).map(run => run.length));
      const fence = '`'.repeat(longest + 1);
      const language = (code.className.match(/(?:language|lang)-([\w+-]+)/)?.[1] || element.getAttribute('data-language') || '').replace(/[^\w+-]/g, '');
      return `\n\n${fence}${language}\n${source.replace(/\n$/, '')}\n${fence}\n\n`;
    },
  });
  service.addRule('math', {
    filter: node => node.nodeType === 1 && (node as Element).hasAttribute('data-math'),
    replacement: (_content, node) => (node as Element).getAttribute('data-math') === 'display'
      ? `\n\n$$\n${node.textContent}\n$$\n\n` : `$${node.textContent}$`,
  });
  service.addRule('table', {
    filter: 'table', replacement: (_content, node) => {
      const table = node as HTMLTableElement;
      if (table.querySelector('table,[colspan]:not([colspan="1"]),[rowspan]:not([rowspan="1"])')) return `\n\n${table.outerHTML}\n\n`;
      const rows = [...table.rows].map(row => [...row.cells].map(cell => service.turndown(cell.innerHTML)
        .replace(/\|/g, '\\|').replace(/\s*\n\s*/g, '<br>').trim()));
      if (!rows.length) return '';
      const width = Math.max(...rows.map(row => row.length));
      const hasHeader = Boolean(table.rows[0]?.querySelector('th'));
      const header = hasHeader ? rows.shift()! : Array<string>(width).fill('');
      const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] || '').join(' | ')} |`;
      return `\n\n${table.caption ? service.turndown(table.caption.innerHTML) + '\n\n' : ''}${[line(header), line(Array<string>(width).fill('---')), ...rows.map(line)].join('\n')}\n\n`;
    },
  });
  service.addRule('strikethrough', { filter: ['del', 's'], replacement: content => `~~${content}~~` });
  return service;
}

function validate(conversation: Conversation): void {
  if (!conversation.messages.length) throw new Error('没有可导出的消息，请刷新对话后重试。');
}

export function renderMarkdown(conversation: Conversation): string {
  validate(conversation);
  const service = markdownService();
  const text = (value: string) => service.escape(value.replace(/\s*\n\s*/g, ' '));
  const source = safeUrl(conversation.url, 'https://chatgpt.com');
  return [`# ${text(conversation.title)}`, `来源：${source ? `<${source}>` : '未知'}`, `导出时间：${text(conversation.exportedAt)}`,
    ...exportNotices(conversation).map(warning => `> ${text(warning)}`),
    ...conversation.messages.map(message => `## ${message.role === 'user' ? '用户' : (source?.startsWith('https://gemini.google.com/') ? 'Gemini' : source?.startsWith('https://chat.deepseek.com/') ? 'DeepSeek' : 'ChatGPT')}\n\n${message.renderedUi ? service.turndown(prepare(message.renderedUi.html,conversation.url,'md')) : message.markdown ?? service.turndown(prepare(message.html, conversation.url, 'md'))}${(message.images || []).filter(image => validImageData(image.dataUrl)).map(image => `\n\n![${text(image.alt).replace(/\]/g, '\\]')}](${image.dataUrl})`).join('')}`),
  ].join('\n\n') + '\n';
}

export function renderHtml(conversation: Conversation): string {
  const iterator=htmlParts(conversation);
  for(;;){const step=iterator.next(); if(step.done)return step.value;}
}

export async function renderHtmlAsync(conversation:Conversation,signal?:AbortSignal):Promise<string>{
  const iterator=htmlParts(conversation);
  let start=performance.now();
  for(;;){
    signal?.throwIfAborted();
    const step=iterator.next();
    if(step.done)return step.value;
    if(performance.now()-start>=16){
      await new Promise(resolve=>setTimeout(resolve,0));
      start=performance.now();
    }
  }
}

function* htmlParts(conversation:Conversation):Generator<void,string> {
  validate(conversation);
  const source = safeUrl(conversation.url, 'https://chatgpt.com');
  const nonce = [...crypto.getRandomValues(new Uint8Array(18))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  const outline: string[] = [];
  const capturedStyles:string[]=[];
  let question = 0;
  const messages:string[]=[];
  for(const [index,message] of conversation.messages.entries()){
    const doc = prepareDocument(message.renderedUi?.html || (message.uiSource ? uiSourceToHtml(message.uiSource) : message.markdown !== undefined ? markdownToHtml(message.markdown) : message.html), conversation.url, 'html');
    const anchor = `message-${index + 1}`;
    doc.querySelectorAll('[data-ck-ui-bg],[data-ck-ui-ink]').forEach((node, i) => {
      const bg = uiPaint(node.getAttribute('data-ck-ui-bg') || '');
      const ink = uiPaint(node.getAttribute('data-ck-ui-ink') || '');
      node.removeAttribute('data-ck-ui-bg'); node.removeAttribute('data-ck-ui-ink');
      if (!bg && !ink) return;
      const name = `ck-ui-paint-${i}`;
      node.classList.add(name);
      capturedStyles.push(`#${anchor} .${name}{${bg ? `background-color:${bg};` : ''}${ink ? `color:${ink};` : ''}}`);
    });
    if(message.role==='assistant')renderDiagrams(doc);
    if(message.renderedUi)for(const [key,value] of Object.entries(message.renderedUi.styles)){if(/^ck-(?:capture|track)-\d+$/.test(key))capturedStyles.push(`#${anchor} .${key}{${safeSnapshotStyle(value)}}`);}
    for (const [imageIndex, image] of (message.images || []).entries()) {
      if (!validImageData(image.dataUrl)) continue;
      const figure = doc.createElement('figure'); figure.className = 'saved-image';
      const img = doc.createElement('img'); img.src = image.dataUrl; img.alt = image.alt;
      const caption = doc.createElement('figcaption'); caption.append(image.alt + ' · ');
      const save = doc.createElement('a'); if(image.dataUrl.length<1024) save.href=image.dataUrl;
      else {
        img.id='saved-img-'+index+'-'+imageIndex;
        save.href='#'+img.id;
        save.dataset.image=img.id;
      }
      save.textContent = '保存图片';
      const extension = image.dataUrl.match(/^data:image\/([^;]+)/)![1].replace('jpeg','jpg');
      save.download = `图片-${index + 1}-${imageIndex + 1}.${extension}`;
      caption.append(save); figure.append(img, caption);
      const available = [...doc.querySelectorAll('.ck-media')].filter(node => !node.querySelector('img'));
      let slots = available.filter(node => image.placementKey ? node.getAttribute('data-ck-image-key') === image.placementKey : image.url && node.getAttribute('data-ck-image-url') === image.url);
      if (!slots.length && (message.images || []).filter(item => item.alt === image.alt).length === 1) {
        const candidates = available.filter(node => !node.getAttribute('data-ck-image-url') && image.alt && node.getAttribute('data-ck-image-alt') === image.alt);
        if (candidates.length === 1) slots = candidates;
      }
      // Large download links reuse the displayed image at click time.
      // Repeated references retain their safe placeholders instead of copying
      // megabytes of base64 beyond the image preparation budget.
      const slot = slots[0];
      if(slot?.classList.contains('ck-visual')){slot.replaceChildren(img);continue;}
      if (slot?.classList.contains('ck-captured-media')) {
        const inline = doc.createElement('span'); inline.className = 'saved-image';
        const inlineCaption = doc.createElement('span'); inlineCaption.className = 'ck-image-caption';
        const outerLink = slot.closest('a');
        if (outerLink) {outerLink.after(save); inlineCaption.textContent = image.alt;}
        else inlineCaption.append(...caption.childNodes);
        inline.append(img, inlineCaption); slot.replaceChildren(inline);
      } else if (slot) {
        const notes = [...slot.querySelectorAll('.ck-media-note')];slot.replaceChildren(figure,...notes);
      } else doc.body.append(figure);
    }
    if (message.role === 'assistant') {
      for (const slot of doc.querySelectorAll('.ck-media')) {
        if (slot.querySelector('img') || !(slot.matches('.ck-row > .ck-media,.ck-visual') || slot.closest('[data-d-image-frame], [data-d-component="image"]'))) continue;
        const notes = [...slot.querySelectorAll('.ck-media-note')];
        slot.replaceChildren(...notes);
        if (notes.length) continue;
        slot.classList.add('ck-media-placeholder');
        slot.setAttribute('aria-hidden', 'true');
        const link = slot.closest('a');
        if (link && !link.textContent?.trim() && !link.querySelector('img, svg')) link.removeAttribute('href');
      }
    }
    if (message.role === 'user') {
      question++;
      const text = (doc.body.textContent || '附件消息').replace(/\s+/g, ' ').trim();
      outline.push(`<li class="question" data-question="${question}"><div class="outline-question-row"><a href="#${anchor}" title="${escapeHtml(text.slice(0, 400))}"><span class="ordinal">${String(question).padStart(2, '0')}</span><span class="question-text">${escapeHtml(text.slice(0, 400))}${text.length > 400 ? '…' : ''}</span></a><button class="outline-expand" type="button" data-question="${question}" aria-expanded="false" aria-label="展开回答标题" hidden>›</button></div></li>`);
    }
    doc.querySelectorAll('h1,h2,h3').forEach((heading, headingIndex) => {
      heading.id = `${anchor}-heading-${headingIndex + 1}`;
      if (message.role === 'assistant') outline.push(`<li class="subheading" data-question="${question}" hidden><a href="#${heading.id}">${escapeHtml((heading.textContent || '').slice(0, 100))}</a></li>`);
    });
    messages.push(`<article id="${anchor}" class="message ${message.role}"><div class="role">${message.role === 'user' ? '你' : (source?.startsWith('https://gemini.google.com/') ? 'Gemini' : source?.startsWith('https://chat.deepseek.com/') ? 'DeepSeek' : 'ChatGPT')}</div><div class="body${message.renderedUi ? ' ck-rendered-ui ck-capture-0' : ''}">${doc.body.innerHTML}</div></article>`);
    yield;
  }
  const date = new Date(conversation.exportedAt);
  const exportedAt = Number.isNaN(date.getTime()) ? conversation.exportedAt : date.toLocaleString('zh-CN', { hour12: false });
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${escapeHtml(conversation.title)}</title><style>${documentStyle}${capturedStyles.join('\n')}</style></head><body class="outline-open">
<button id="menu-toggle" class="menu-toggle" type="button" aria-label="切换目录" aria-expanded="true" aria-controls="outline-panel">☰</button>
<button id="backdrop" class="backdrop" type="button" aria-label="关闭目录"></button>
<aside id="outline-panel" class="sidebar"><a class="sidebar-brand" href="#top"><svg class="brand-mark" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 4.5h14v11H10l-5 4v-15Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/><path d="M9 8h6M9 11.5h4" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>ChatKeeper</a>
<div class="sidebar-title">${escapeHtml(conversation.title)}</div>
<div class="search-tools"><label class="sr-only" for="reader-search">搜索对话</label><div class="search-field"><span aria-hidden="true">⌕</span><input id="reader-search" type="search" placeholder="搜索对话…" autocomplete="off"><button id="clear-search" type="button" aria-label="清除搜索">×</button></div>
<span id="search-count" class="sr-only" role="status" aria-live="polite"></span></div>
<nav id="outline" class="outline" aria-label="对话目录"><ol>${outline.join('')}</ol></nav><div class="sidebar-footer">离线阅读 · Ctrl / ⌘ K 搜索</div></aside>
<main id="top" class="content"><div class="content-inner"><header class="content-header"><div class="eyebrow">CHATGPT CONVERSATION</div><h1>${escapeHtml(conversation.title)}</h1>
<div class="meta"><span>导出于 ${escapeHtml(exportedAt)}</span><span>${conversation.messages.length} 条消息</span>${source ? `<a href="${escapeHtml(source)}" rel="noopener noreferrer">原始对话 ↗</a>` : ''}</div>
${exportNotices(conversation).length ? `<details class="notice"><summary>导出说明</summary>${exportNotices(conversation).map(warning => `<p>${escapeHtml(warning)}</p>`).join('')}</details>` : ''}</header>
<p id="empty" class="empty" hidden>没有匹配的消息</p><div id="messages">${messages.join('\n')}</div>
<footer class="document-footer"><span>由 ChatKeeper 导出</span><a href="#top">回到顶部 ↑</a></footer></div></main>
<script nonce="${nonce}">${readerScript}</script></body></html>`;
}

export function safeFilename(title: string, extension: 'md' | 'html'): string {
  let name = title.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+/, '').replace(/[. ]+$/, '');
  name = [...name].slice(0, 100).join('') || 'ChatGPT 对话';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = `_${name}`;
  return `${name}.${extension}`;
}
