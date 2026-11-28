import type {Conversation, SavedImage} from './types';
import {uiUrl} from './ui-data';
import {validImageData} from './image-assets';
import {uiSourceToHtml} from './ui-html';
import {componentUrl, isMediaTag, isSourceTag, readUiTag} from './ui-markup';

const dilPanelSelector = '[data-dil-response][data-dil-message-id]';
const turnSelector = '[data-virtualized-turn], [data-turn-key], [data-testid^="conversation-turn-"], [data-message-author-role]';
const plotShapes = 'polygon[points], polyline[points], path[d], line, rect, circle, ellipse';
const maxSnapshotSize = 4_000_000;

function hasVisiblePlot(root: Element, visible: (node: Element) => boolean): boolean {
 return [...root.querySelectorAll('svg')].some(svg => {
  if (!visible(svg) || ![...svg.querySelectorAll(plotShapes)].some(visible)) return false;
  // Icons without explicit dimensions can receive a large default SVG box.
  const [, , width, height] = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if (width > 0 && height > 0) return width >= 64 && height >= 64;
  const bounds = svg.getBoundingClientRect();
  return bounds.width >= 64 && bounds.height >= 64;
 });
}
export const snapshotProperties = new Set('display width height min-width max-width min-height max-height box-sizing flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self justify-content gap row-gap column-gap grid-template-columns font-size font-weight line-height color background-color border-top-width border-right-width border-bottom-width border-left-width border-style border-color border-radius padding-top padding-right padding-bottom padding-left margin-top margin-right margin-bottom margin-left text-align white-space fill stroke stroke-width fill-opacity stroke-opacity opacity text-anchor'.split(' '));
export function safeSnapshotStyle(value:string):string {
 return value.split(';').map(item=>item.trim()).filter(Boolean).filter(item=>{const i=item.indexOf(':');const key=item.slice(0,i);const v=item.slice(i+1);return snapshotProperties.has(key)&&v.length<200&&/^[\w\s#.,()%/+!:-]+$/.test(v)&&!/url|expression|var\(/i.test(v);}).join(';');
}
export function captureRenderedUi(data:Conversation,doc:Document):Conversation {
 const view=doc.defaultView;if(!view)return data;
 const visibility = new WeakMap<Element,boolean>();
 const visible=(node:Element): boolean=>{
  const cached = visibility.get(node);
  if (cached !== undefined) return cached;
  const style = view.getComputedStyle(node);
  const shown = !node.hasAttribute('hidden') && !(node.getAttribute('aria-hidden') === 'true' && node.namespaceURI !== 'http://www.w3.org/2000/svg') &&
   style.display !== 'none' && style.visibility !== 'hidden' && (!node.parentElement || visible(node.parentElement));
  visibility.set(node,shown);
  return shown;
 };
 const mounted=[...doc.querySelectorAll('[data-message-author-role="assistant"]')];
 const dilPanels = [...doc.querySelectorAll(dilPanelSelector)];
 let remaining=maxSnapshotSize;
 return {...data,messages:data.messages.map(message=>{
  const source=message.uiSource || '';
  const dynamic=source.includes('{@body');
  if(message.role!=='assistant')return message;
  const ids=new Set([message.id,...(data.sourceMessageIds||[]).filter(group=>group.includes(message.id)).flat()]);
  const richSource = dynamic || /<(?:box|row|column|grid|card|icon|citation[\w-]*|reference[\w-]*|source(?:card|chip|link)|image(?:card|group|gallery|thumbnail)|thumbnail)\b/i.test(source);
  const candidates = new Set<Element>();
  if (richSource) for (const node of mounted) {
   if (ids.has(node.getAttribute('data-message-id') || '') && visible(node)) candidates.add(node);
  }
  for (const panel of dilPanels) {
   if (!ids.has(panel.getAttribute('data-dil-message-id') || '') || !visible(panel)) continue;
   if ([...candidates].some(root => root.contains(panel))) continue;
   const host = panel.closest('[data-dil-source-message-id]');
   if (!host || !ids.has(host.getAttribute('data-dil-source-message-id') || '')) continue;
   // The browser renderer places the surrounding prose beside the DIL host.
   // Stay inside that prose container and never cross into a neighbouring turn.
   const prose = host.closest('[class*="MarkdownRoot-"]');
   const otherMessage = prose && [...prose.querySelectorAll('[data-dil-source-message-id]')].some(node => !ids.has(node.getAttribute('data-dil-source-message-id') || ''));
   candidates.add(prose && !otherMessage ? prose : host);
  }
  if(candidates.size!==1)return {...message,renderedUi:undefined};
  const [root]=candidates;
  const richSelector=dynamic?'svg,input[type="range"],[role="slider"]':'svg,img,a[href],button[aria-label], [style*="background"], [class*="bg-"]';
  if(!root.querySelector(richSelector)||root.querySelector('iframe,canvas')||root.textContent?.includes('{@body'))return {...message,renderedUi:undefined};
  if (/<(?:svg|chart)\b/i.test(source) && !hasVisiblePlot(root,visible)) {
   const saved = new view.DOMParser().parseFromString(uiSourceToHtml(source),'text/html');
   if ([...saved.querySelectorAll('svg.ck-static-svg, svg.ck-chart-svg')].some(svg => svg.querySelector(plotShapes))) return {...message,renderedUi:undefined};
  }
  const originals=[root,...root.querySelectorAll('*')];if(originals.length>2500)return {...message,renderedUi:undefined};
  const clone=root.cloneNode(true) as Element;const copies=[clone,...clone.querySelectorAll('*')];const styles:Record<string,string>={};
  const styleKeys = new Map<string,string>();
  const images:SavedImage[]=[...message.images||[]];const knownUrls=new Set(images.map(image=>image.url));
  originals.forEach((node,i)=>{
   const copy=copies[i];if(node.closest('script,style,iframe,object,embed,textarea')||node.matches('input[type="password"],input[type="hidden"],input[type="file"]')||!visible(node)){copy.remove();return;}
   if(node.namespaceURI==='http://www.w3.org/2000/svg')copy.removeAttribute('aria-hidden');
   const style=view.getComputedStyle(node);
   const value=safeSnapshotStyle([...snapshotProperties].map(p=>`${p}:${style.getPropertyValue(p)}`).join(';'));
   let key = styleKeys.get(value);
   if (!key) {key = 'ck-capture-'+styleKeys.size;styleKeys.set(value,key);styles[key]=value;}
   copy.classList.add(key);
   if(node instanceof view.HTMLImageElement){
    const raw=node.currentSrc||node.src;
    const url=uiUrl(raw);const alt=node.alt.trim().slice(0,400)||'图片';
    const replacement=doc.createElement('span');replacement.className=`ck-media ck-captured-media ${key}`;
    if(url){
     replacement.dataset.ckImageUrl=url;
     if(node.closest('a[href]'))replacement.textContent=alt;
     else {const link=doc.createElement('a');link.href=url;link.textContent=alt;replacement.append(link);}
     const icon = node.naturalWidth > 0 && node.naturalWidth <= 32 && node.naturalHeight <= 32 && !node.alt.trim();
     if(!icon&&!knownUrls.has(url)&&images.length<(message.images?.length||0)+24){knownUrls.add(url);images.push({alt,url});}
    }else if(validImageData(raw)&&raw.length<=500_000&&images.length<(message.images?.length||0)+24){
     const label=`ck-inline-image-${i}`;replacement.dataset.ckImageKey=label;replacement.textContent=alt;
     images.push({alt,dataUrl:raw,placementKey:label});
    }else replacement.textContent=alt;
    copy.replaceWith(replacement);
   } else if(node.matches('[data-slider-style]')){
    const slider = node.querySelector('[role="slider"]');
    const n = Number(slider?.getAttribute('aria-valuenow'));
    const min = Number(slider?.getAttribute('aria-valuemin'));
    const max = Number(slider?.getAttribute('aria-valuemax'));
    if (slider && Number.isFinite(n) && max > min) {
     const replacement = doc.createElement('span'); replacement.className = `ck-static-track ${key}`;
     const thumb = doc.createElement('span');
     const position = Math.round(Math.max(0, Math.min(1, (n - min) / (max - min))) * 1000) / 10;
     const thumbKey = `ck-track-${i}`;
     thumb.className = `ck-static-thumb ${thumbKey}`;
     styles[thumbKey] = `margin-left:${position}%`;
     replacement.setAttribute('role','img'); replacement.setAttribute('aria-label', String(n));
     replacement.append(thumb); copy.replaceWith(replacement);
    }
   } else if(node.matches('input,[role="slider"]')){
    const replacement=doc.createElement('span');replacement.className='ck-snapshot-slider';
    const input=node as HTMLInputElement;const value=input.value||node.getAttribute('aria-valuenow')||'';
    const progress=doc.createElement('progress');const min=Number(input.min||node.getAttribute('aria-valuemin')||0);const max=Number(input.max||node.getAttribute('aria-valuemax')||100);const n=Number(value);
    if(node.matches('input[type="range"],[role="slider"]')&&Number.isFinite(n)&&Number.isFinite(min)&&Number.isFinite(max)&&max>min){progress.max=max-min;progress.value=Math.max(0,Math.min(max-min,n-min));replacement.append(progress);}
    replacement.append(doc.createTextNode(node.matches('input[type="checkbox"],input[type="radio"]') ? (input.checked?'☑':'☐') : value));copy.replaceWith(replacement);
   } else if(node.matches('button,[role="button"]')){
    const label=(node.textContent||node.getAttribute('aria-label')||'').trim();
    if(!label||/^(复制|分享|点赞|点踩|朗读|编辑|重新生成|copy|share|good response|bad response|read aloud|edit|regenerate)/i.test(label)){copy.remove();return;}
    const replacement=doc.createElement('span');replacement.className=copy.className;replacement.append(...copy.childNodes);
    if(!replacement.textContent?.trim()&&!replacement.querySelector('img,svg'))replacement.textContent=label;
    copy.replaceWith(replacement);
   }
  });
  const svgIds=new Map<string,string>();const prefix='ck-svg-snap-'+crypto.randomUUID()+'-';
  clone.querySelectorAll('svg [id]').forEach((node,i)=>{const id=node.id;const mapped=prefix+i;svgIds.set(id,mapped);node.removeAttribute('id');node.setAttribute('data-ck-svg-id',mapped);});
  clone.querySelectorAll('svg,svg *').forEach(node=>{for(const attr of [...node.attributes]){const raw=attr.value;const id=raw.match(/^url\(#([^)]*)\)$/)?.[1] || (/href$/i.test(attr.name)&&raw.startsWith('#')?raw.slice(1):'');if(id&&svgIds.has(id))node.setAttribute(attr.name,raw.startsWith('url(')?`url(#${svgIds.get(id)})`:'#'+svgIds.get(id));}});
  const html=clone.innerHTML;const styleSize=JSON.stringify(styles).length;
  const size=html.length+styleSize+images.reduce((n,image)=>n+(image.dataUrl?.length||0),0);
  if(html.length>700_000||styleSize>500_000||size>remaining)return {...message,renderedUi:undefined};
  remaining-=size;
  return {...message,renderedUi:{html,styles},...(images.length?{images}:{})};
 })};
}

function snapshotSize(message: Conversation['messages'][number]): number {
 const ui = message.renderedUi;
 return ui ? ui.html.length + JSON.stringify(ui.styles).length + (message.images || []).reduce((size, image) => size + (image.dataUrl?.length || 0), 0) : 0;
}

function needsRenderedContent(message: Conversation['messages'][number]): boolean {
 if (message.role !== 'assistant' || !message.uiSource) return false;
 if (message.uiSource.includes('{@body') || message.markdown?.includes('无法完整离线还原')) return true;
 for (const match of message.uiSource.matchAll(/<[A-Za-z][\w:.-]*(?=[\s/>])/g)) {
  const tag = readUiTag(message.uiSource,match.index);
  if (!tag || tag.closing) continue;
  if (isSourceTag(tag.name) && !componentUrl(tag.props)) return true;
  if (isMediaTag(tag.name) && !uiUrl(tag.props.src || tag.props.url)) return true;
 }
 return false;
}

// ChatGPT mounts its rich renderer only for nearby turns. Read those already
// on screen first, then visit history only when the static parsing lost content.
export async function captureExportUi(data: Conversation, doc: Document, current: () => boolean, progress: (text: string) => void = () => {}): Promise<Conversation> {
 let result = captureRenderedUi(data, doc);
 const pendingIds = new Set(result.messages.filter(message => !message.renderedUi && needsRenderedContent(message)).map(message => message.id));
 const incomplete = (message: Conversation['messages'][number]) => pendingIds.has(message.id) && !message.renderedUi;
 const view = doc.defaultView;
 if (!view || !current() || !pendingIds.size) return result;
 const origins = [doc.querySelector<HTMLElement>(dilPanelSelector), doc.querySelector<HTMLElement>(turnSelector), doc.querySelector<HTMLElement>('main,[role="main"]')];
 let container: HTMLElement | null = null;
 for (const origin of origins) {
  if (!origin) continue;
  container = origin;
  while (container && !(container.scrollHeight > container.clientHeight && /auto|scroll/.test(view.getComputedStyle(container).overflowY))) container = container.parentElement;
  if (container) break;
 }
 container ??= doc.scrollingElement as HTMLElement | null;
 if (!container || !container.clientHeight || container.scrollHeight <= container.clientHeight) return result;

 const initialTop = container.scrollTop;
 const startedAtEnd = container.scrollHeight - container.clientHeight - initialTop <= 2;
 const anchor = [...doc.querySelectorAll<HTMLElement>('[data-turn-key]')].find(node => {
  const bounds = node.getBoundingClientRect();
  return bounds.height > 0 && bounds.bottom > container!.getBoundingClientRect().top;
 });
 const anchorKey = anchor?.getAttribute('data-turn-key');
 const anchorTop = anchor?.getBoundingClientRect().top;
 let remaining = maxSnapshotSize - result.messages.reduce((sum, message) => sum + snapshotSize(message), 0);
 const expires = Date.now() + 25_000;
 const stride = Math.max(120, Math.floor(container.clientHeight * .85));
 let interrupted = false;
 const stop = () => { interrupted = true; };
 doc.addEventListener('wheel', stop, {capture:true, passive:true});
 doc.addEventListener('touchstart', stop, {capture:true, passive:true});
 progress('正在补载图表与卡片…');
 try {
  for (const direction of [-1, 1]) {
   let boundarySince = 0;
   let jumpToBoundary = false;
   while (current() && !interrupted && container.isConnected && Date.now() < expires && remaining > 0) {
    const pending = result.messages.filter(incomplete);
    if (!pending.length) return result;
    const before = container.scrollTop;
    const limit = Math.max(0, container.scrollHeight - container.clientHeight);
    const boundary = direction < 0 ? 0 : limit;
    const next: number = jumpToBoundary ? boundary : Math.min(limit, Math.max(0, before + direction * stride));
    if (Math.abs(next - before) <= 1) {
     boundarySince ||= Date.now();
     if (Date.now() - boundarySince >= 1800) break;
    } else {
     boundarySince = 0;
     container.scrollTo({top:next, behavior:'instant'});
    }
    await new Promise(resolve => setTimeout(resolve, 280));
    if (!current() || interrupted) break;
    // ChatGPT can reanchor the viewport several screens away after mounting a
    // turn. Resume from the boundary instead of repeating the same loop.
    jumpToBoundary = (container.scrollTop - next) * direction < -stride / 2;
    const captured = captureRenderedUi({...result,messages:pending},doc);
    const updates = new Map<string, Conversation['messages'][number]>();
    for (const message of captured.messages) {
     const size = snapshotSize(message);
     if (size && size <= remaining) { updates.set(message.id,message); remaining -= size; }
    }
    result = {...result,messages:result.messages.map(message => updates.get(message.id) || message)};
   }
  }
 } finally {
  doc.removeEventListener('wheel',stop,true);
  doc.removeEventListener('touchstart',stop,true);
  if (current() && !interrupted && container.isConnected) {
   container.scrollTo({top:startedAtEnd ? container.scrollHeight - container.clientHeight : initialTop,behavior:'instant'});
   const sameAnchor = anchorKey && [...doc.querySelectorAll('[data-turn-key]')].find(node => node.getAttribute('data-turn-key') === anchorKey);
   if (!startedAtEnd && sameAnchor && anchorTop !== undefined) container.scrollTo({top:container.scrollTop + sameAnchor.getBoundingClientRect().top - anchorTop,behavior:'instant'});
  }
 }
 return result;
}
