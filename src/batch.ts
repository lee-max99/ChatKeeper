import './batch.css';
import { exportCompleted } from './support';

import type {Entry,Project} from './batch-source';
import type {Conversation} from './types';


import {mountInline,localRows} from './batch-inline';
import {Zip,ZipDeflate,strToU8} from 'fflate';
declare const CK_INLINE:boolean;
const inline=typeof CK_INLINE!=='undefined'&&CK_INLINE?mountInline():null;
const view=inline?.root||document;
const params=new URLSearchParams(inline?'site=gemini':location.search);
const gemini=params.get('site')==='gemini';
const simpleSite=gemini||params.get('site')==='deepseek';
const parentOrigin=gemini?'https://gemini.google.com':simpleSite?'https://chat.deepseek.com':'https://chatgpt.com';
if(simpleSite&&!gemini){
 document.body.classList.add('deepseek');
 document.querySelector('aside')!.hidden=true;
 document.querySelector('.head small')!.remove();
}
const source=Number(params.get('tab'));
if(gemini)view.querySelector('.head small')?.remove();
const initialProject=inline?.project??params.get('project');
const get=<T extends HTMLElement=HTMLButtonElement>(id:string)=>view.getElementById(id) as T;
const el=<K extends keyof HTMLElementTagNameMap>(tag:K,label='')=>{
 const n=document.createElement(tag); n.textContent=label;return n;
};
const all=get<HTMLInputElement>('all'),query=get<HTMLInputElement>('query'),mode=get<HTMLSelectElement>('mode'),format=get<HTMLSelectElement>('format');
if(simpleSite)mode.remove();
const rows=get('rows'),groups=get('groups'),feedback=get('feedback'),run=get('run');
let ordered:Entry[]|undefined;
let searchTimer:number|undefined;
const titles=new WeakMap<Entry,string>();
function searchText(entry:Entry){
 let text=titles.get(entry);
 if(text===undefined){text=entry.title.toLowerCase();titles.set(entry,text);}
 return text;
}
const entries=new Map<string,Entry>(),projects=new Map<string,string>(),chosen=new Set<string>(),failed=new Set<string>();
let scope='*',loading=false,busy=false,controller=new AbortController(),visible:Entry[]=[];
const readyProjects=new Set<string>(),pending=new Set<string>(),selectAfter=new Set<string>();
const listing=new AbortController();
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
function request(tab:number,message:object,onPage?:(page:any[])=>void):Promise<Conversation>{
 const signal=(message as {kind:string}).kind==='read'?controller.signal:listing.signal;
 return new Promise((resolve,reject)=>{
  signal.throwIfAborted();
  const m=message as {kind:string,project?:string};
  if(inline&&m.kind!=='read'&&!m.project){
   onPage?.(localRows(m.kind));resolve(undefined!);return;
  }
  const port=inline?chrome.runtime.connect({name:'ck-gemini'}):chrome.tabs.connect(tab,{name:'ck-batch',frameId:0});
  let timeout:number;
  const stop=(error?:string,data?:Conversation)=>{
   clearTimeout(timeout);signal.removeEventListener('abort',abort);port.disconnect();
   if(error)reject(Error(error));else resolve(data!);
  };
  const abort=()=>stop('已取消');
  const reset=()=>{clearTimeout(timeout);timeout=window.setTimeout(()=>stop('读取超时，请刷新后重试'),inline?95000:onPage?20000:120000)};
  reset();signal.addEventListener('abort',abort);
  port.onDisconnect.addListener(()=>{void chrome.runtime.lastError;stop('请刷新原标签页后重试')});
  port.onMessage.addListener(msg=>{
   if(msg.error||msg.done)stop(msg.error,msg.data);
   else if(msg.keep){
    const keep=new Set<string>(msg.keep);
    for(const [id,row] of entries)if(!keep.has(id)&&!readyProjects.has(row.project)&&!pending.has(row.project)){ordered=undefined;entries.delete(id);chosen.delete(id)}
   }else{reset();onPage?.(msg.rows)}
  });
  port.postMessage(message);
 });
}
const activity=get<HTMLElement>('activity'),stopButton=get('stop'),track=get<HTMLElement>('track');
let hideNotice:number|undefined;
function progress(phase:string,detail='',index=0,total=0){
 clearTimeout(hideNotice);
 feedback.textContent='';
 activity.hidden=false;
 get('phase').textContent=phase;
 get('current').textContent=detail;
 get('current').title=detail;
 get('counter').textContent=total?index+' / '+total:'';
 stopButton.hidden=!total;
 activity.classList.toggle('measured',!!total);
 const percent=total?Math.round(index*100/total):0;
 get('percent').textContent=total?percent+'%':'';
 if(total)track.setAttribute('aria-valuenow',String(percent));
 else track.removeAttribute('aria-valuenow');
 track.style.setProperty('--filled',percent+'%');
}
function finish(message:string,state=''){
 activity.hidden=true;
 feedback.textContent=message;
 feedback.className=state;
 if(state==='success'||state==='cancelled'){
  hideNotice=window.setTimeout(()=>{feedback.textContent=''},3000);
 }
}
stopButton.onclick=()=>controller.abort();
function matches(e:Entry){
 return scope==='*'||(scope==='?'?chosen.has(e.id):e.project===scope);
}
function check(box:HTMLInputElement,items:Entry[]){
 const count=items.reduce((n,e)=>n+Number(chosen.has(e.id)),0);
 box.checked=!!count&&count===items.length;box.indeterminate=count>0&&!box.checked;
 box.disabled=busy||!items.length;
 return count;
}
const groupStats=new Map<string,{box:HTMLInputElement,total:number,count:number}>();
let selectedVisible=0;
function update(delta?:{project:string,by:number}){
 if(delta){
  selectedVisible+=delta.by;
  const group=groupStats.get(delta.project);
  if(group){
   group.count+=delta.by;
   const complete=!delta.project || readyProjects.has(delta.project);
   group.box.checked=complete?group.count===group.total:selectAfter.has(delta.project);
   group.box.indeterminate=group.count>0&&!group.box.checked;
  }
 }else selectedVisible=visible.reduce((n,e)=>n+Number(chosen.has(e.id)),0);
 all.checked=selectedVisible>0 && selectedVisible===visible.length;
 all.indeterminate=selectedVisible>0&&!all.checked;
 all.disabled=busy||!visible.length;
 if(failed.has(scope)||(scope==='*'&&!query.value&&failed.size))all.disabled=true;
 get('selected').textContent='已选 '+chosen.size;
 get('clear').hidden=!chosen.size;
 run.textContent='导出 ZIP';
 run.disabled=busy||!chosen.size||selectAfter.size>0||[...chosen].some(id=>!entries.has(id));
 for(const control of [mode,format,get('clear')])control.disabled=busy;
 get('refresh').disabled=busy||loading||pending.size>0;
 get('sync').textContent=busy?'':pending.size?'正在读取项目…':loading&&entries.size?'已读取 '+entries.size+' 条':'';
 mode.hidden=simpleSite||format.value==='md';
 get('close').disabled=busy;
 if(delta)return;
 groupStats.clear();groups.replaceChildren();
 const buckets=new Map<string,Entry[]>();
 for(const e of entries.values()){
  if(!buckets.has(e.project))buckets.set(e.project,[]);
  buckets.get(e.project)!.push(e);
 }
 function group(id:string,title:string){
  const items=id==='*'?[...entries.values()]:buckets.get(id)||[];
  const row=el('div'),b=el('button',title);
  row.className='group'+(scope===id?' active':'');
  b.title=title;b.onclick=()=>{scope=id;query.value='';draw();if(projects.has(id))void loadProject(id)};
  if(id!=='*'){
   const box=el('input');box.type='checkbox';box.setAttribute('aria-label','全选 '+title);const count=check(box,items);groupStats.set(id,{box,total:items.length,count});
   if(id&&!readyProjects.has(id)){
    box.disabled=busy;
    box.checked=selectAfter.has(id);
    box.indeterminate=!box.checked&&count>0;
   }
   // Project membership is independent of the filtered list on the right.
   box.onchange=()=>{
    if(id&&box.checked&&!readyProjects.has(id)){selectAfter.add(id);void loadProject(id);update();return}
    selectAfter.delete(id);select(items,box.checked);
   };row.append(box);
  }
  row.append(b,el('small',pending.has(id)?'…':id&&id!=='*'&&!readyProjects.has(id)?'':String(items.length)));groups.append(row);
 }
 group('*','全部对话');if(!gemini)group('','普通对话');
 if(projects.size)groups.append(el('h2',gemini?'笔记本':'项目'));
 projects.forEach((title,id)=>group(id,title));
}
function select(items:Entry[],on:boolean){
 for(const e of items)if(on)chosen.add(e.id);else chosen.delete(e.id);
 draw(false);
}
const rowHeight=36, windowSize=50;
let firstRow=0;
rows.addEventListener('scroll',()=>{
 const start=Math.max(0,Math.min(visible.length-windowSize,Math.floor(rows.scrollTop/rowHeight)-10));
 if(Math.abs(start-firstRow)>=8 || (start!==firstRow && (start===0 || start===visible.length-windowSize)))paintRows(start);
},{passive:true});
function draw(reset=true){
 const q=query.value.trim().toLowerCase();
 ordered??=[...entries.values()].sort((a,b)=>b.date.localeCompare(a.date));
 visible=ordered.filter(e=>matches(e)&&(!q||searchText(e).includes(q)));
 get('scope').textContent=scope==='?'?'已选对话':q?'全选搜索结果':loading||pending.size||scope==='*'&&readyProjects.size<projects.size?'全选已加载':'全选';
 paintRows(reset?0:Math.max(0,Math.min(visible.length-windowSize,firstRow)));
 if(reset)rows.scrollTop=0;
 update();
}
function paintRows(start:number){
 firstRow=start;
 const fragment=document.createDocumentFragment();
 const spacer=(count:number)=>{
  if(count<=0)return;
  const space=document.createElement('div');
  space.style.height=count*rowHeight+'px';
  fragment.append(space);
 };
 spacer(start);
 for(const e of visible.slice(start,start+windowSize)){
  const row=el('label'),box=el('input'),title=el('span',e.title);
  box.type='checkbox';box.checked=chosen.has(e.id);box.disabled=busy;
  box.onchange=()=>{if(box.checked)chosen.add(e.id);else chosen.delete(e.id);if(scope==='?')draw(false);else update({project:e.project,by:box.checked?1:-1})};
  row.className='row';title.title=simpleSite?e.title:e.title+' · '+(projects.get(e.project)||'普通对话');
  row.append(box,title,el('small',e.date.slice(0,10)));fragment.append(row);
 }
 if(!visible.length){const n=el('p',loading||pending.has(scope)?'正在读取…':'没有匹配的对话');n.className='empty';fragment.append(n)}
 spacer(visible.length-start-windowSize);
 rows.replaceChildren(fragment);
}
async function loadProject(id:string){
 if(readyProjects.has(id)||pending.has(id))return;
 pending.add(id);failed.delete(id);draw(false);
 const members=new Map<string,Entry>();
 try{
  await request(source,{kind:'list',project:id},(page:Entry[])=>{
   ordered=undefined;
   for(const row of page){members.set(row.id,row);entries.set(row.id,row)}
   draw(false);
  });
  for(const [key,row] of entries)if(row.project===id&&!members.has(key)){ordered=undefined;entries.delete(key);chosen.delete(key)}
  readyProjects.add(id);
  if(selectAfter.has(id))for(const key of members.keys())chosen.add(key);
 }catch{
  failed.add(id);
  if(!busy)finish('项目未读完，请点击项目重试','warning');
 }finally{
  pending.delete(id);selectAfter.delete(id);draw(false);
 }
}

async function load(refresh=false){
 loading=true;scope=initialProject||'*';query.value='';progress('正在读取对话');
 ordered=undefined;entries.clear();projects.clear();failed.clear();readyProjects.clear();draw();
 const errors:string[]=[];
 let first=true;
 const add=(page:Entry[])=>{
  ordered=undefined;
  for(const e of page){
   if(!readyProjects.has(e.project)&&!readyProjects.has(entries.get(e.id)?.project||''))entries.set(e.id,e);
   if(e.project&&!projects.has(e.project))projects.set(e.project,e.projectTitle||'项目 · '+e.project.slice(-6));
  }
  if(first&&entries.size){first=false;if(!busy)finish('')}
  draw(false);
 };
 await Promise.all([
  request(source,{kind:'list',refresh},add).catch(e=>errors.push(String(e))),
  simpleSite&&!gemini?undefined:request(source,{kind:'projects'},(page:Project[])=>{
   for(const p of page)projects.set(p.id,p.title||projects.get(p.id)||'项目 · '+p.id.slice(-6));
   if(first&&projects.size){first=false;if(!busy)finish('')}
   update();
   if(initialProject&&projects.has(initialProject))void loadProject(initialProject);
  }).catch(()=>errors.push('项目列表未读完'))
 ]);
 if(initialProject&&scope===initialProject&&!projects.has(initialProject))scope='*';
 for(const id of chosen)if(!entries.has(id))chosen.delete(id);
 loading=false;
 if(!busy&&(first||errors.length))finish(errors.join(' · '),'warning');
 draw(false);
}
async function read(e:Entry,live:boolean){
 const message={kind:'read',id:e.id,live};
 if(inline||!gemini&&(simpleSite||!live))return request(source,message);
 const url=parentOrigin+(gemini?e.id:'/c/'+e.id);
 const origin=await chrome.tabs.get(source);
 const tab=await chrome.tabs.create({url,active:false,windowId:origin.windowId});
 try{
  for(let i=0;i<100;i++){
   controller.signal.throwIfAborted();
   await wait(250);
   const loaded=await chrome.tabs.get(tab.id!);
   if(loaded.status!=='complete')continue;
   if(gemini&&loaded.url&&new URL(loaded.url).pathname!==e.id)throw Error('请检查 Gemini 登录账号和对话地址');
   // document_idle can run after the tab has already reported complete.
   const ready=await chrome.tabs.sendMessage(tab.id!,{type:'CK_STATUS',summary:true},{frameId:0}).catch(()=>null);
   if(ready?.ok)return await request(tab.id!,message);
  }
  throw Error('页面加载超时');
 }finally{
  const state=await chrome.tabs.get(tab.id!).catch(()=>undefined);
  if(state&&!state.active&&(!state.url||state.url===url))await chrome.tabs.remove(tab.id!).catch(()=>{});
 }
}
type Link={folder:string;file:string;title:string};
function indexHtml(links:Link[]){
 const doc=document.implementation.createHTMLDocument('ChatKeeper');
 const style=doc.createElement('style');
 style.textContent='body{font:16px/1.6 system-ui;max-width:760px;margin:6vh auto;padding:20px;color:#18283d}input{padding:14px;width:100%;box-sizing:border-box;border:0;border-radius:12px;background:#eef5fe;font:inherit}h2{font-size:16px;margin-top:32px}a{display:block;color:#135dac;text-decoration:none;padding:10px 0;border-bottom:1px solid #e6edf6}a:hover{text-decoration:underline}[hidden]{display:none}';
 doc.head.append(style);
 const input=el('input');input.type='search';input.placeholder='搜索对话';
 doc.body.append(el('h1','ChatKeeper'),input);
 const byFolder=new Map<string,Link[]>();
 for(const link of links){
  const group=byFolder.get(link.folder)||[];
  group.push(link);byFolder.set(link.folder,group);
 }
 for(const [folder,items] of byFolder){
  const section=el('section');section.append(el('h2',folder));
  for(const link of items){
   const a=el('a',link.title);a.setAttribute('href',link.file.split('/').map(encodeURIComponent).join('/'));section.append(a);
  }
  doc.body.append(section);
 }
 const script=doc.createElement('script');
 script.textContent="document.querySelector('input').oninput=function(){const q=this.value.toLowerCase().trim();for(const s of document.querySelectorAll('section')){for(const a of s.querySelectorAll('a'))a.hidden=!(s.firstChild.textContent+' '+a.textContent).toLowerCase().includes(q);s.hidden=!s.querySelector('a:not([hidden])')}}";
 doc.body.append(script);
 return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'+doc.head.innerHTML+'</head><body>'+doc.body.innerHTML+'</body></html>';
}
async function start(){
 if(busy)return;
 const tasks=[...chosen].map(id=>entries.get(id)).filter((e):e is Entry=>!!e);
 if(!tasks.length)return;
 busy=true;controller=new AbortController();draw(false);
 const signal=controller.signal,html=format.value==='html';
 const links:Link[]=[],errors:Entry[]=[];
 let worker:Worker|undefined;
 // Acknowledge every file before queuing another to bound memory.
 const blocks:BlobPart[]=[];
 const zip=inline?new Zip((error,chunk)=>{if(error)throw error;blocks.push(chunk.slice().buffer)}):null;
 const send=(file?:{name:string,text:string})=>new Promise<Blob>((resolve,reject)=>{
  signal.throwIfAborted();
  if(zip){
   if(!file){zip.end();resolve(new Blob(blocks,{type:'application/zip'}));return}
   const stream=new ZipDeflate(file.name,{level:3});zip.add(stream);
   // Yield between chunks so cancellation and progress stay responsive.
   const write=async()=>{
    let start=0;
    while(start+131072<file.text.length){
     let end=start+131072;
     if(/[\uD800-\uDBFF]/.test(file.text[end-1]))end--;
     stream.push(strToU8(file.text.slice(start,end)),false);
     start=end;await wait(0);signal.throwIfAborted();
    }
    stream.push(strToU8(file.text.slice(start)),true);
   };
   void write().then(()=>resolve(undefined!),reject);return;
  }
  worker??=new Worker(new URL('./zip-worker.ts',import.meta.url),{type:'module'});
  const stop=()=>reject(signal.reason);
  signal.addEventListener('abort',stop,{once:true});
  worker!.onmessage=({data})=>{
   signal.removeEventListener('abort',stop);
   resolve(data);
  };
  worker!.onerror=event=>{
   signal.removeEventListener('abort',stop);
   reject(Error(event.message||'压缩失败'));
  };
  worker!.postMessage(file);
 });
 const folders=new Map<string,string>([['',gemini?'Gemini':simpleSite?'DeepSeek':'普通对话']]);
 const unique=(name:string,used:Set<string>)=>{
  let key=name,i=1;
  while(used.has(key.toLowerCase()))key=name+' ('+(++i)+')';
  used.add(key.toLowerCase());return key;
 };
 const names=new Set<string>(),dirs=new Set(folders.values());
 let reason='';
 try{
  progress('正在导出',tasks[0].title,1,tasks.length);
  const {renderHtmlAsync,renderMarkdown,safeFilename}=await import('./exporters');
  // Only fast exports overlap reads. Live mode owns a background tab.
  const live=gemini||!simpleSite&&html&&mode.value==='live';
  const fetchOne=(entry:Entry)=>read(entry,live).then(data=>({data}),error=>({error}));
  let pendingRead:ReturnType<typeof fetchOne>|undefined;
  let halted=false;
  for(const [i,e] of tasks.entries()){
   const started=performance.now();
   let output:{name:string,text:string,folder:string}|undefined;
   signal.throwIfAborted();
   progress('正在导出',e.title,i+1,tasks.length);
   try{
    const current=pendingRead ?? fetchOne(e);
    pendingRead=undefined;
    if(!live && i+1<tasks.length){
     pendingRead=wait(300).then(()=>signal.aborted||halted?{error:signal.reason}:fetchOne(tasks[i+1]));
    }
    const result=await current;
    if('error' in result)throw result.error;
    const data=result.data;
    if(simpleSite)data.title=e.title;
    signal.throwIfAborted();
    if(!folders.has(e.project))folders.set(e.project,unique(safeFilename(projects.get(e.project)||'项目','md').slice(0,-3).replace(/[. ]+$/,'')||'项目',dirs));
    const folder=folders.get(e.project)!;
    const file=unique(folder+'/'+safeFilename(e.title,'md').slice(0,-3),names)+(html?'.html':'.md');
    output={name:file,folder,text:html?await renderHtmlAsync(data,signal):renderMarkdown(data)};
   }catch(err){
    signal.throwIfAborted();errors.push(e);reason=String(err);
    if(/频繁|登录|刷新原/.test(reason)){errors.push(...tasks.slice(i+1));halted=true;pendingRead=undefined;break}
   }
   if(output){
    await send({name:output.name,text:output.text});
    links.push({folder:output.folder,file:output.name,title:e.title});
   }
   if(i+1<tasks.length)await wait(Math.max(0,300-(performance.now()-started)));
  }
  signal.throwIfAborted();
  if(links.length){
   progress('正在打包',links.length+' 份对话');run.disabled=true;
   await wait(40);
   await send({name:'index.html',text:indexHtml(links)});
   const archive=await send();
   progress('等待保存');
   const url=URL.createObjectURL(archive);
   try{
    if(inline){
     const a=el('a');a.href=url;a.download='ChatKeeper-'+new Date().toLocaleDateString('sv-SE')+'.zip';a.click();
    }else{
    const id=await chrome.downloads.download({url,filename:'ChatKeeper-'+new Date().toLocaleDateString('sv-SE')+'.zip',saveAs:true});
    for(;;){
     const [item]=await chrome.downloads.search({id});
    if(item?.state==='complete' && item.exists!==false)break;
    if(item?.state==='complete')throw Error('文件已移除');
     if(!item||item.state==='interrupted')throw Error('文件未保存');
     await wait(300);
    }
   }
    if(!errors.length)exportCompleted(inline?.dialog ?? document.body,()=>!busy && !listing.signal.aborted,inline?url:undefined);
   }finally{if(inline)setTimeout(()=>URL.revokeObjectURL(url),60000);else URL.revokeObjectURL(url)}
  }
  finish(links.length?(inline?'已生成 ':'已保存 ')+links.length+' 份对话':'导出失败',errors.length?'warning':'success');
  if(errors.length){
   const retry=el('button','重试 '+errors.length+' 项');
   retry.onclick=()=>{chosen.clear();errors.forEach(e=>{if(entries.has(e.id))chosen.add(e.id)});void start()};
   feedback.append('　'+reason,retry);
  }
 }catch(e){finish(signal.aborted?'已取消':String(e),signal.aborted?'cancelled':'warning')}
 finally{controller.abort();worker?.terminate();busy=false;controller=new AbortController();draw(false)}
}
all.onchange=()=>select(visible,all.checked);
query.oninput=()=>{
 clearTimeout(searchTimer);
 if(entries.size<300 || !query.value){draw();return;}
 all.disabled=true;
 searchTimer=window.setTimeout(()=>draw(),100);
};
format.onchange=()=>update();
get('selected').onclick=()=>{scope=scope==='?'?'*':'?';query.value='';draw()};
get('clear').onclick=()=>{selectAfter.clear();chosen.clear();if(scope==='?')scope='*';draw()};
run.onclick=()=>void start();get('refresh').onclick=()=>void load(true);
function dismiss(){
 if(busy)return;
 clearTimeout(searchTimer);clearTimeout(hideNotice);
 controller.abort();
 listing.abort();
 if(inline)inline.close();
 else if(parent===window)window.close();
 else parent.postMessage('ck-close',parentOrigin);
}
get('close').onclick=dismiss;
if(inline)inline.dialog.oncancel=e=>{e.preventDefault();if(busy)controller.abort();else dismiss()};
else window.addEventListener('keydown',e=>{if(e.key==='Escape'&&!query.value)dismiss()});
if(!inline)window.addEventListener('message',e=>{
 if(e.source===parent&&e.origin===parentOrigin&&e.data==='ck-dismiss')dismiss();
});
async function init(){
 if(inline)return load();
 const key=location.hash.slice(1);
 if(parent!==window||key){
  if(!key.startsWith('batch:'))throw Error('授权失效');
  const grant=(await chrome.storage.session.get(key))[key] as {tabId:number;expires:number}|undefined;
  // Only the same tab's extension frame may resume an already consumed launch.
  const marker='ck-batch-launch';
  if(grant?.tabId===source&&grant.expires>=Date.now()){
   await chrome.storage.session.remove(key);
   try{sessionStorage.setItem(marker,location.href)}catch{/* optional when storage is restricted */}
  }else{
   const nav=performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming|undefined;
   if(nav?.type!=='reload'||sessionStorage.getItem(marker)!==location.href)throw Error('授权失效');
  }
 }
 if(parent!==window)parent.postMessage('ck-ready',parentOrigin);
 await load();
}
void init().catch(()=>{
 loading=false;
 get('refresh').disabled=true;
 finish('启动失败，请刷新原页面后重新打开批量导出','warning');
});
