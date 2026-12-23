import type {Conversation, SavedImage} from './types';
import {chartSelector,visualCollector} from './visual-capture';
import {uiUrl} from './ui-data';
import {validImageData} from './image-assets';
import {uiSourceToHtml} from './ui-html';
import {staticSvg} from './ui-svg';
import {componentUrl, isMediaTag, isSourceTag, readUiTag} from './ui-markup';

const dilPanelSelector = '[data-dil-response][data-dil-message-id]';
const turnSelector = '[data-virtualized-turn], [data-turn-key], [data-testid^="conversation-turn-"], [data-message-author-role]';
const plotShapes = 'polygon[points], polyline[points], path[d], line, rect, circle, ellipse';
const maxSnapshotSize = 4_000_000;

function embeddedPlot(image:HTMLImageElement): Element | null {
 const raw=image.currentSrc||image.src;
 if(raw.length>600_000||!/^data:image\/svg\+xml(?:;charset=utf-8)?,/i.test(raw))return null;
 try {
  const safe=staticSvg(decodeURIComponent(raw.slice(raw.indexOf(',')+1)),readUiTag);
  return new DOMParser().parseFromString(safe,'text/html').querySelector('svg');
 } catch {return null;}
}

function canvasBitmap(canvas:HTMLCanvasElement):string|undefined {
 if(!canvas.width||!canvas.height||canvas.width*canvas.height>4_000_000)return;
 try {
  // Some WebGL buffers are cleared between frames. Never save a transparent map.
  const sample=canvas.ownerDocument.createElement('canvas');
  sample.width=sample.height=32;
  const context=sample.getContext('2d');
  if(!context)return;
  context.drawImage(canvas,0,0,32,32);
  if(!context.getImageData(0,0,32,32).data.some((v,i)=>i%4===3&&v>0))return;
  const url=canvas.toDataURL('image/png');
  if(validImageData(url)&&url.length<=750_000)return url;
 } catch { /* Cross-origin canvas. Keep the surrounding content. */ }
}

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
export function captureRenderedUi(data:Conversation,doc:Document,frames?:WeakMap<Element,string>,roots?:Set<Element>):Conversation {
 const view=doc.defaultView;if(!view)return data;
 const visibility = new WeakMap<Element,boolean>();
 const visible=(node:Element): boolean=>{
  const cached = visibility.get(node);
  if (cached !== undefined) return cached;
  const style = view.getComputedStyle(node);
  const shown = !node.hasAttribute('hidden') && !(node.getAttribute('aria-hidden') === 'true' && node.namespaceURI !== 'http://www.w3.org/2000/svg' && !node.closest(chartSelector)) &&
   style.display !== 'none' && style.visibility !== 'hidden' && (!node.parentElement || visible(node.parentElement));
  visibility.set(node,shown);
  return shown;
 };
 const mounted=[...doc.querySelectorAll('[data-message-author-role="assistant"]')];
 const dilPanels = [...doc.querySelectorAll(dilPanelSelector)];
 const aliases=new Map<string,string[]>();
 for(const group of data.sourceMessageIds || []) for(const id of group)aliases.set(id,group);
 function indexNodes(nodes:Element[],attr:string){
  const index=new Map<string,Element[]>();
  for(const node of nodes){
   const id=node.getAttribute(attr);if(!id)continue;
   const group=index.get(id) || [];group.push(node);index.set(id,group);
  }
  return index;
 }
 const answers=indexNodes(mounted,'data-message-id'),panels=indexNodes(dilPanels,'data-dil-message-id');
 let remaining=maxSnapshotSize;
 return {...data,messages:data.messages.map(message=>{
  const source=message.uiSource || '';
  const dynamic=source.includes('{@body');
  if(message.role!=='assistant')return message;
  const ids=new Set([message.id,...(aliases.get(message.id)||[])]);
  const richSource = dynamic || /<(?:chart|svg)\b/i.test(source) || /<(?:box|row|column|grid|card|icon|citation[\w-]*|reference[\w-]*|source(?:card|chip|link)|image(?:card|group|gallery|thumbnail)|thumbnail)\b/i.test(source);
  const candidates = new Set<Element>();
  if (richSource) for(const id of ids) for (const node of answers.get(id)||[]) {
   if (ids.has(node.getAttribute('data-message-id') || '') && visible(node)) candidates.add(node);
  }
  for(const id of ids) for (const panel of panels.get(id)||[]) {
   if (!ids.has(panel.getAttribute('data-dil-message-id') || '') || !visible(panel)) continue;
   if ([...candidates].some(root => root.contains(panel))) continue;
   const host = panel.closest('[data-dil-source-message-id]');
   if (!host || !ids.has(host.getAttribute('data-dil-source-message-id') || '')) continue;
   // The browser renderer places the surrounding prose beside the DIL host.
   // Stay inside that prose container and never cross into a neighbouring turn.
   const prose = host.closest('[class*="MarkdownRoot-"],[data-markdown-text-style="assistant-message"]');
   const otherMessage = prose && [...prose.querySelectorAll('[data-dil-source-message-id]')].some(node => !ids.has(node.getAttribute('data-dil-source-message-id') || ''));
   candidates.add(prose && !otherMessage ? prose : host);
  }
  if(candidates.size!==1)return {...message,renderedUi:undefined};
  const [root]=candidates;
  roots?.add(root);
  const originals=[root,...root.querySelectorAll('*')];if(originals.length>12000)return {...message,renderedUi:undefined};
  const richSelector=dynamic?'svg,input[type="range"],[role="slider"],[role="checkbox"],[role="radio"],[data-d-component="card"],img[data-d-component="svg"],img[data-w-component="svg"]':'svg,img,a[href],button[aria-label], [style*="background"], [class*="bg-"]';
  if(!root.querySelector(richSelector+','+chartSelector+',canvas,[data-client-defined-widget],[data-w-component="card"]')||root.textContent?.includes('{@body'))return {...message,renderedUi:undefined};
  const plots=new Map<Element,Element>();
  for(const image of root.querySelectorAll<HTMLImageElement>('img[data-d-component="svg"],img[data-w-component="svg"]')){
   if(!visible(image))continue;
   const plot=embeddedPlot(image);
   if(plot)plots.set(image,plot);
  }
  const largePlot=[...plots.values()].some(plot=>{
   const [, , w,h]=(plot.getAttribute('viewBox')||'').split(/[\s,]+/).map(Number);
   return w>=64&&h>=64&&plot.querySelector(plotShapes);
  });
  if (!originals.some(n=>frames?.has(n)) && /<(?:svg|chart)\b/i.test(source) && !largePlot && !hasVisiblePlot(root,visible)) {
   const saved = new view.DOMParser().parseFromString(uiSourceToHtml(source),'text/html');
   if ([...saved.querySelectorAll('svg.ck-static-svg, svg.ck-chart-svg')].some(svg => svg.querySelector(plotShapes))) return {...message,renderedUi:undefined};
  }
  const clone=root.cloneNode(true) as Element;const copies=[clone,...clone.querySelectorAll('*')];const styles:Record<string,string>={};
  const styleKeys = new Map<string,string>();
  const images:SavedImage[]=[...message.images||[]];const knownUrls=new Set(images.map(image=>image.url));
  originals.forEach((node,i)=>{
   const copy=copies[i];
   if(!clone.contains(copy))return;
   if(node.closest('script,style,object,embed,textarea:not([data-d-component="textarea"])')||node.matches('input[type="password"],input[type="hidden"],input[type="file"]')||!visible(node)){copy.remove();return;}
   const frame=frames?.get(node);
   if(frame&&validImageData(frame)){
    const slot=doc.createElement('span');
    slot.className='ck-media ck-captured-media ck-visual';
    slot.dataset.ckImageKey='ck-visual-'+i;
    images.push({alt:node.getAttribute('aria-label')||'图表',placementKey:slot.dataset.ckImageKey,dataUrl:frame});
    copy.replaceWith(slot);return;
   }
   // Preserve MathML directly, skipping KaTeX's alternative visual tree and its clipping styles.
   if(node.matches('.katex')&&node.querySelector('math')){
    const math=node.querySelector('math')!.cloneNode(true) as Element;
    if(node.closest('.katex-display'))math.setAttribute('display','block');
    copy.replaceWith(math);return;
   }
   if(node.matches('[data-client-defined-widget="map"],canvas')){
    const canvas=node instanceof view.HTMLCanvasElement?node:node.querySelector('canvas');
    const markers=[...node.querySelectorAll('.mapboxgl-marker')].map(m=>m.textContent?.trim()).filter(Boolean);
    const label=markers.join('　')||node.getAttribute('aria-label')||canvas?.getAttribute('aria-label')||'';
    const replacement=doc.createElement('div');
    replacement.className='ck-static-canvas';
    replacement.textContent=label;
    const dataUrl=canvas&&images.length<(message.images?.length||0)+24&&canvasBitmap(canvas);
    if(dataUrl){
     replacement.classList.add('ck-media','ck-captured-media');
     replacement.dataset.ckImageKey='ck-canvas-'+i;
     images.push({alt:label||'画布',dataUrl,placementKey:replacement.dataset.ckImageKey});
    }
    copy.replaceWith(replacement);return;
   }
   if(node.matches('iframe')){
    copy.replaceWith(doc.createTextNode(node.getAttribute('title')||node.getAttribute('aria-label')||''));return;
   }
   if(node.matches('[data-d-component="segmented-control"]')){
    const group=doc.createElement('div');group.className='ck-static-options';
    for(const option of node.querySelectorAll('[role="radio"]')){
     const item=doc.createElement(option.getAttribute('aria-checked')==='true'?'strong':'span');
     item.textContent=option.textContent||option.getAttribute('aria-label')||'';
     group.append(item);
    }
    copy.replaceWith(group);return;
   }
   if(node.matches('[role="checkbox"],[role="switch"],[role="radio"]')){
    const checked=node.getAttribute('aria-checked')==='true';
    const mark=node.matches('[role="radio"]')?(checked?'◉':'○'):(checked?'☑':'☐');
    copy.replaceWith(doc.createTextNode(mark+' '+(node.textContent?.trim()||node.getAttribute('aria-label')||'')));return;
   }
   if(node.matches('textarea[data-d-component="textarea"]')){
    copy.replaceWith(doc.createTextNode((node as HTMLTextAreaElement).value));return;
   }
   const plot=plots.get(node);
   if(plot){
    const width=(node as HTMLImageElement).style.width;
    if(/^\d+px$/.test(width))plot.setAttribute('width',width.slice(0,-2));
    copy.replaceWith(plot);return;
   }
   copy.removeAttribute('style');
   if(node.namespaceURI==='http://www.w3.org/2000/svg'||node.closest(chartSelector))copy.removeAttribute('aria-hidden');
   const style=view.getComputedStyle(node);
   const value=safeSnapshotStyle([...snapshotProperties].map(p=>{
    const v=style.getPropertyValue(p);
    // Computed grid tracks are in pixels. Preserve their ratios in narrower readers.
    if(p==='grid-template-columns'&&/^(?:[\d.]+px\s*)+$/.test(v)){
     return p+':'+v.trim().split(/\s+/).map(track=>'minmax(0,'+parseFloat(track)+'fr)').join(' ');
    }
    return p+':'+v;
   }).join(';'));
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
    }else if(raw.startsWith('blob:')&&node.complete&&node.naturalWidth&&node.naturalWidth*node.naturalHeight<=4000000){
     try {
      const bitmap=doc.createElement('canvas');
      bitmap.width=node.naturalWidth;bitmap.height=node.naturalHeight;
      bitmap.getContext('2d')?.drawImage(node,0,0);
      const dataUrl=canvasBitmap(bitmap);
      if(dataUrl){
       replacement.dataset.ckImageKey='ck-blob-'+i;
       images.push({alt,dataUrl,placementKey:replacement.dataset.ckImageKey});
      }
     }catch{ /* Keep the gray image slot. */ }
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
  const size=html.length+styleSize+images.filter(image=>!image.placementKey?.startsWith('ck-visual-')).reduce((n,image)=>n+(image.dataUrl?.length||0),0);
  // Share a single budget. A long answer can contain thousands of SVG and math nodes.
  if(size>remaining)return {...message,renderedUi:undefined};
  remaining-=size;
  return {...message,renderedUi:{html,styles},...(images.length?{images}:{})};
 })};
}

function snapshotSize(message: Conversation['messages'][number]): number {
 const ui = message.renderedUi;
 return ui ? ui.html.length + JSON.stringify(ui.styles).length + (message.images || []).filter(image=>!image.placementKey?.startsWith('ck-visual-')).reduce((size, image) => size + (image.dataUrl?.length || 0), 0) : 0;
}

function needsRenderedContent(message: Conversation['messages'][number]): boolean {
 if (message.role !== 'assistant' || !message.uiSource) return false;
 if (/<chart\b/i.test(message.uiSource) && !uiSourceToHtml(message.uiSource).includes('ck-chart-svg')) return true;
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
export async function captureExportUi(data: Conversation, doc: Document, current: () => boolean, progress: (text: string) => void = () => {}, visuals=true): Promise<Conversation> {
 if(!data.messages.some(m=>m.role==='assistant' && m.uiSource) && !doc.querySelector(dilPanelSelector))return data;
 const startUrl=doc.URL;
 let interrupted=false;
 const deadline=Date.now()+35_000;
 const active=()=>current()&&!interrupted&&doc.URL===startUrl&&Date.now()<deadline;
 const collector=visualCollector(doc,active,progress);
 const batch=async (input:Conversation)=>{
  const roots=new Set<Element>();
  const initial=captureRenderedUi(input,doc,undefined,roots);
  if(!visuals||!container||!roots.size||typeof chrome==='undefined'||!chrome.runtime?.sendMessage)return initial;
  for(const root of roots)await collector.collect(root,container);
  if(!active())return initial;
  if(!collector.changed())return initial;
  const updated=captureRenderedUi(input,doc,collector.frames);
  return {...updated,messages:updated.messages.map((m,i)=>m.renderedUi?m:initial.messages[i])};
 };
 let result=data;
 const pendingIds = new Set(result.messages.filter(message => !message.renderedUi && needsRenderedContent(message)).map(message => message.id));
 const incomplete = (message: Conversation['messages'][number]) => pendingIds.has(message.id) && !message.renderedUi;
 const view = doc.defaultView;
 if (!view || !current()) return data;
 const origins = [doc.querySelector<HTMLElement>(dilPanelSelector), doc.querySelector<HTMLElement>(turnSelector), doc.querySelector<HTMLElement>('main,[role="main"]')];
 let container: HTMLElement | null = null;
 for (const origin of origins) {
  if (!origin) continue;
  container = origin;
  while (container && !(container.scrollHeight > container.clientHeight && /auto|scroll/.test(view.getComputedStyle(container).overflowY))) container = container.parentElement;
  if (container) break;
 }
 container ??= doc.scrollingElement as HTMLElement | null;
 if (!container || !container.clientHeight) return captureRenderedUi(data,doc);

 const initialTop = container.scrollTop;
 const startedAtEnd = container.scrollHeight - container.clientHeight - initialTop <= 2;
 const anchor = [...doc.querySelectorAll<HTMLElement>('[data-turn-key]')].find(node => {
  const bounds = node.getBoundingClientRect();
  return bounds.height > 0 && bounds.bottom > container!.getBoundingClientRect().top;
 });
 const anchorKey = anchor?.getAttribute('data-turn-key');
 const anchorTop = anchor?.getBoundingClientRect().top;
 const expires = deadline;
 const stride = Math.max(120, Math.floor(container.clientHeight * .85));

 const stop = () => { interrupted = true; };
 doc.addEventListener('wheel', stop, {capture:true, passive:true});
 doc.addEventListener('touchstart', stop, {capture:true, passive:true});
 try {
  result=await batch(data);
  if(!result.messages.some(incomplete)||container.scrollHeight<=container.clientHeight)return result;
  let remaining=maxSnapshotSize-result.messages.reduce((sum,m)=>sum+snapshotSize(m),0);
  progress('正在补载图表与卡片…');
  // Try exact turn anchors first. Only sweep when a virtualized turn has no
  // stable marker or its renderer still hasn't mounted after a direct seek.
  const wanted=new Map<string,string>();
  for(const id of pendingIds)wanted.set(id,id);
  for(const group of data.sourceMessageIds || []){
   const id=group.find(key=>pendingIds.has(key));
   if(id)for(const alias of group)wanted.set(alias,id);
  }
  const merge=async(pending:Conversation['messages'])=>{
    const captured=await batch({...result,messages:pending});
    const updates=new Map<string,Conversation['messages'][number]>();
    for(const message of captured.messages){
      const size=snapshotSize(message);
      if(size && size<=remaining){updates.set(message.id,message);remaining-=size;}
    }
    if(updates.size)result={...result,messages:result.messages.map(message=>updates.get(message.id) || message)};
  };
  const attempted=new Set<string>();
  for(const node of doc.querySelectorAll<HTMLElement>('[data-turn-key],[data-message-id],[data-dil-source-message-id]')){
    if(!active() || !remaining || !container.isConnected)return result;
    const id=wanted.get(node.dataset.turnKey || '') || wanted.get(node.dataset.messageId || '') || wanted.get(node.dataset.dilSourceMessageId || '');
    if(!id || attempted.has(id) || !node.isConnected || !container.contains(node))continue;
    const target=result.messages.find(m=>m.id===id && incomplete(m));
    if(!target)continue;
    const rect=node.getBoundingClientRect();
    const offset=rect.top-(container===doc.scrollingElement?0:container.getBoundingClientRect().top);
    if(!rect.height || (offset>=0 && offset<container.clientHeight))continue;
    attempted.add(id);
    container.scrollTo({top:Math.max(0,container.scrollTop+offset-80),behavior:'instant'});
    await new Promise(resolve=>setTimeout(resolve,280));
    if(!active())return result;
    await merge([target]);
    if(!result.messages.some(incomplete))return result;
  }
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
    await merge(pending);
   }
  }
 } finally {
  doc.removeEventListener('wheel',stop,true);
  doc.removeEventListener('touchstart',stop,true);
  if (doc.URL===startUrl && !interrupted && container.isConnected && container.scrollTop!==initialTop) {
   container.scrollTo({top:startedAtEnd ? container.scrollHeight - container.clientHeight : initialTop,behavior:'instant'});
   const sameAnchor = anchorKey && [...doc.querySelectorAll('[data-turn-key]')].find(node => node.getAttribute('data-turn-key') === anchorKey);
   if (!startedAtEnd && sameAnchor && anchorTop !== undefined) container.scrollTo({top:container.scrollTop + sameAnchor.getBoundingClientRect().top - anchorTop,behavior:'instant'});
  }
 }
 return result;
}
