import {isGemini,geminiList,stableGemini,notebookRows} from './gemini';
import {deepSeekHistory,listDeepSeek} from './deepseek-api';
import {isDeepSeek,readDeepSeek,deepSeekNodes,collectDeepSeek} from './deepseek';
import {readConversation} from './conversation-api';
import {fetchExportImages} from './image-fetch';
import {captureExportUi} from './rendered-ui';

export interface Entry {id:string; title:string; project:string; projectTitle?:string; date:string}
export interface Project {id:string; title:string}
const valid=(id:unknown):id is string=>typeof id==='string'&&/^[\w-]{1,160}$/.test(id);
const pause=(n:number)=>new Promise(resolve=>setTimeout(resolve,n));

// Store a bounded metadata snapshot only. Never persist or forward the session token.
async function directory(identity:string,refresh:boolean,send:(msg:object)=>void,signal:AbortSignal){
 const key='directory:'+location.hostname;
 const hash=identity?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(location.origin+':'+identity)))).join('.'):'';
 type Cache={hash:string;rows?:Entry[];fullAt:number;pages?:number;generation?:string;partial?:boolean};
 const cache=(await chrome.storage.local.get(key).catch(()=>({[key]:undefined})))[key] as Cache|undefined;
 const pageKey=(i:number)=>key+':page:'+i;
 const stored=new Map<string,Entry>();
 const fresh=new Map<string,Entry>();
 let previous=hash&&!refresh&&cache?.hash===hash&&(cache.partial||Date.now()-cache.fullAt<86400000)?cache:undefined;
 if(previous){
  const accept=(rows:Entry[])=>{
   for(const row of rows)stored.set(row.id,row);
   send({rows});
  };
  if(previous.rows)accept(previous.rows);
  else for(let i=0;i<(previous.pages||0);i++){
   signal.throwIfAborted();
   const name=pageKey(i);
   const page=(await chrome.storage.local.get(name).catch(()=>({[name]:undefined})))[name] as {generation:string;rows:Entry[]}|undefined;
   if(!page || page.generation!==previous.generation || !Array.isArray(page.rows)){previous=undefined;break;}
   accept(page.rows);
  }
 }
 let incremental=false;
 return {
  page(rows:Entry[],total?:number){
   for(const row of rows)fresh.set(row.id,row);
   send({rows});
   const last=rows.at(-1);
   if(previous&&!previous.partial&&last&&rows.slice(-10).every(row=>{
    const old=stored.get(row.id);
    return row.date&&old?.date===row.date&&old.title===row.title&&old.project===row.project;
   })&&(total==null||total===new Set([...stored.keys(),...fresh.keys()]).size)){
    incremental=true;
    return true;
   }
   return false;
  },
  async finish(){
   signal.throwIfAborted();
   if(incremental)for(const [id,row] of stored)if(!fresh.has(id))fresh.set(id,row);
   const rows=[...fresh.values()];
   send({keep:rows.map(row=>row.id)});
   if(!hash)return;
   if(incremental && previous?.generation && rows.length===stored.size &&
      rows.every(row=>{
       const old=stored.get(row.id);
       return old && old.date===row.date && old.title===row.title && old.project===row.project && old.projectTitle===row.projectTitle;
      }))return;
   const generation=crypto.randomUUID();
   const values:Record<string,unknown>={};
   let pages=0,bytes=0,offset=0;
   while(offset<rows.length){
    const block=rows.slice(offset,offset+500);
    bytes+=new Blob([JSON.stringify(block)]).size;
    if(bytes>4000000)break;
    values[pageKey(pages++)]={generation,rows:block};
    offset+=block.length;
   }
   // A partial cache may accelerate first paint but cannot end synchronization early.
   values[key]={hash,pages,generation,fullAt:offset<rows.length?0:incremental?previous!.fullAt:Date.now(),partial:offset<rows.length};
   for(let i=pages;i<(cache?.pages||0);i++)values[pageKey(i)]=null;
   await chrome.storage.local.set(values).catch(()=>{});
  }
 };
}

async function list(kind:string,project:string,signal:AbortSignal,emit:(page:unknown[])=>void,send:(msg:object)=>void,refresh:boolean){
 async function get(path:string,token?:string){
  const res=await fetch('https://chatgpt.com/'+path,{credentials:'include',redirect:'error',cache:'no-store',signal,headers:token?{Authorization:'Bearer '+token}:{}});
  if(!res.ok)throw Error(res.status===429?'请求频繁，请稍后刷新':'列表读取失败（'+res.status+'）');
  return res.json();
 }
 const sidebar=new Map<string,string>();
 if(kind==='projects'){
  for(const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/g/g-p-"]')){
   const id=new URL(link.href,location.href).pathname.match(/^\/g\/(g-p-[a-z0-9]+)(?:-[^/]*)?\/project\/?$/i)?.[1];
   const title=(link.innerText||link.textContent||link.title||link.getAttribute('aria-label'))?.trim();
   if(id&&title)sidebar.set(id,title);
  }
  if(sidebar.size)emit([...sidebar].map(([id,title])=>({id,title})));
 }
 const {accessToken,user,account}=await get('api/auth/session');
 if(!accessToken||typeof accessToken!=='string')throw Error('请先登录 ChatGPT');
 const projects=kind==='projects';
 const cache=!projects&&!project?await directory(user?.id&&account?.id?JSON.stringify([user.id,account.id]):accessToken,refresh,send,signal):null;
 let offset=0,cursor=project?'0':'';
 const seen=new Set<string>();
 for(;;){
  const path=projects?'gizmos/snorlax/sidebar?owned_only=true&conversations_per_gizmo=0'+(cursor?'&cursor='+encodeURIComponent(cursor):''):
   project?'gizmos/'+project+'/conversations?cursor='+encodeURIComponent(cursor):
   'conversations?limit=50&order=updated&offset='+offset;
  if(seen.has(path))throw Error('分页重复，请刷新');
  seen.add(path);
  const page=await get('backend-api/'+path,accessToken);
  if(!Array.isArray(page.items))throw Error('列表格式已变化');
  const rows=page.items.map((item:any)=>{
   const row=projects?(item.gizmo?.gizmo??item.gizmo??item):item;
   if(!valid(row.id))throw Error('无法识别列表条目');
   if(projects){
    const name=[row,item.gizmo,item].flatMap(v=>[v?.display?.name,v?.name,v?.title,v?.display_name,v?.project_name])
      .find(v=>typeof v==='string'&&v.trim());
    return {id:row.id,title:name?.trim()||sidebar.get(row.id)||''};
   }
   return {id:row.id,title:String(row.title||'未命名对话'),projectTitle:[row.project_name,row.gizmo_name,row.gizmo?.display?.name].find(v=>typeof v==='string'&&v.trim()),project:project||(/^g-p-/.test(row.gizmo_id)?row.gizmo_id:''),date:String(row.update_time||row.create_time||'')};
  });
  if(cache){if(cache.page(rows,page.total))break}else emit(rows);
  if(projects||project){
   cursor=page.next_cursor??page.cursor;
   if(!cursor){if(page.has_more)throw Error('项目列表未读完');break}
  }else{
   offset+=rows.length;
   if(page.total!=null?offset>=page.total:page.has_more===false||(!page.has_more&&rows.length<(page.limit||50)))break;
   if(!rows.length)throw Error('聊天列表未读完');
  }
  await pause(240);
 }
 await cache?.finish();
}

function deepSeekList(){
 const rows=new Map<string,Entry>();
 for(const link of document.querySelectorAll<HTMLAnchorElement>('a[href*="/a/chat/s/"]')){
  if(link.closest('.ds-message,.ds-markdown')||link.origin!==location.origin)continue;
  const id=link.pathname.match(/^\/a\/chat\/s\/([\w-]{1,160})\/?$/)?.[1];
  if(id)rows.set(id,{id,title:link.innerText.trim()||link.title||link.textContent?.trim()||id,date:'',project:''});
 }
 const current=location.pathname.match(/^\/a\/chat\/s\/([\w-]{1,160})\/?$/)?.[1];
 if(current&&!rows.has(current))rows.set(current,{id:current,title:document.title,date:'',project:''});
 if(!rows.size)throw Error('请展开 DeepSeek 侧栏后刷新');
 return [...rows.values()];
}

async function readSession(id:string,signal:AbortSignal){
 let previous='';
 for(let i=0;i<60;i++){
  signal.throwIfAborted();
  if(location.pathname.startsWith('/sign_in'))throw Error('请先登录 DeepSeek');
  if(location.pathname.replace(/\/$/,'')!=='/a/chat/s/'+id)throw Error('页面已切换');
  if(!deepSeekNodes(document).length){await pause(500);continue}
  const result=readDeepSeek(true);
  const content=JSON.stringify(result.data.messages);
  if(!result.generating&&result.data.messages.some(m=>m.role==='assistant')&&previous===content)return collectDeepSeek(signal);
  previous=content;
  await pause(500);
 }
 throw Error('对话加载超时');
}

export function mountBatch(){
 chrome.runtime.onConnect.addListener(port=>{
  if(port.name==='ck-gemini-child'&&isGemini()&&port.sender?.id===chrome.runtime.id&&!port.sender.tab){
   // Background worker relaying a single read.
  }else if(port.name!=='ck-batch'||port.sender?.id!==chrome.runtime.id||port.sender.url?.split('?')[0]!==chrome.runtime.getURL('batch.html'))return;
  const ctrl=new AbortController(),signal=ctrl.signal;
  port.onDisconnect.addListener(()=>ctrl.abort());
  const send=(data:unknown)=>{if(!signal.aborted)port.postMessage(data)};
  port.onMessage.addListener(async({kind,id,project='',live,refresh=false})=>{
   try{
    if(isGemini()){
     if(kind==='list'){send({rows:project?await notebookRows(project,signal):geminiList()});send({done:true});return}
     if(kind!=='read')throw Error('无效对话');
     send({done:true,data:await stableGemini(id,signal)});return;
    }
    if(isDeepSeek()){
     if(kind==='list'){
       let received=false;
       try{
         const raw=localStorage.getItem('userToken')||'';
         let session;
         try{session=JSON.parse(raw)}catch{session=raw}
         const token=typeof session==='string'?session:session?.value;
         const cache=await directory(typeof token==='string'?token:'',refresh,send,signal);
         await listDeepSeek(signal,rows=>{received=true;return cache.page(rows)});
         await cache.finish();
       }
       catch(error){
         if(received||signal.aborted)throw error;
         send({rows:deepSeekList()});
       }
       send({done:true});return;
     }
     if(kind!=='read'||!valid(id))throw Error('无效对话');
     send({done:true,data:await (live?readSession(id,signal):deepSeekHistory(id,signal))});return;
    }
    if(kind==='projects'||kind==='list'){
     if(project&&!valid(project))throw Error();
     await list(kind,project,signal,rows=>send({rows}),send,refresh);
     send({done:true});return;
    }
    if(kind!=='read'||!valid(id)||!/^[a-zA-Z0-9-]+$/.test(id))throw Error('无效对话');
    const url='https://chatgpt.com/c/'+id;
    const current=()=>!signal.aborted&&(!live||location.pathname.endsWith('/c/'+id));
    if(!current())throw Error('页面已切换');
    let data=await readConversation(url,[],signal);
    if(live){
     for(let i=0;i<24&&current()&&!document.querySelector('[data-message-author-role="assistant"],[data-dil-response]');i++)await pause(250);
     if(!current())throw Error('页面已切换');
     data=await captureExportUi(data,document,current,undefined,false);
    }
    if(data.messages.some(m=>m.images?.length))data=await fetchExportImages(data,current,undefined,signal);
    if(!current())throw Error('页面已切换');
    send({done:true,data});
   }catch(e){send({error:e instanceof Error&&e.message||'读取失败'})}
  });
 });
}
