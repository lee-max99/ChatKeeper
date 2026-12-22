import type { ChatMessage, Conversation } from './types';
import type { Entry } from './batch-source';

const origin = 'https://chat.deepseek.com';
const validId = /^[\w-]{1,160}$/;
type Session = { id:string; title?:string; updated_at?:number; current_message_id?:number|string };
type Message = {
  message_id:string|number; parent_id?:number|string|null; role:string;
  fragments?: {type:string;content?:string}[]; content?:string; status?:string;
};
type Payload = {chat_sessions?:Session[];chat_session?:Session;chat_messages?:Message[];has_more?:boolean};

async function get(path:string, signal:AbortSignal):Promise<Payload>{
  if(location.origin!==origin)throw Error('页面已切换');
  // Keep the page's login state in this tab. Never send it through extension messages.
  const raw=localStorage.getItem('userToken');
  if(!raw)throw Error('请先登录 DeepSeek');
  let value;
  try{value=JSON.parse(raw)}catch{value=raw}
  const token=typeof value==='string'?value:value?.value;
  if(typeof token!=='string'||!token)throw Error('请先登录 DeepSeek');
  signal.throwIfAborted();
  const controller=new AbortController();
  const abort=()=>controller.abort();
  signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,20000);
  try {
    const res=await fetch(origin+'/api/v0/'+path,{
      method:'GET',mode:'same-origin',redirect:'error',cache:'no-store',signal:controller.signal,
      headers:{Authorization:'Bearer '+token,Accept:'application/json'}
    });
    if(res.status===429)throw Error('请求频繁，请稍后重试');
    if(res.status===401)throw Error('请重新登录 DeepSeek');
    if(!res.ok)throw Error('读取失败，请重试');
    const response=await res.json();
    if(response.code||response.data?.biz_code||!response.data?.biz_data)throw Error('会话读取失败，请重试');
    return response.data.biz_data;
  } catch(error) {
    signal.throwIfAborted();
    if(controller.signal.aborted)throw Error('读取超时，请重试');
    if(error instanceof SyntaxError||error instanceof TypeError)throw Error('读取失败，请重试');
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',abort);
  }
}

export async function listDeepSeek(signal:AbortSignal, emit:(rows:Entry[])=>boolean){
  let cursor='';
  const seen=new Set<string>();
  for(;;){
    const page=await get('chat_session/fetch_page'+(cursor?'?lte_cursor.pinned=false&lte_cursor.updated_at='+encodeURIComponent(cursor):''),signal);
    const rows=page.chat_sessions;
    if(!Array.isArray(rows)||(!rows.length&&!cursor))throw Error('未读取到列表');
    const entries:Entry[]=[];
    for(const row of rows){
      if(typeof row.id!=='string'||!validId.test(row.id))throw Error('会话标识无效');
      if(seen.has(row.id))continue;
      seen.add(row.id);
      const time=Number(row.updated_at);
      entries.push({id:row.id,title:row.title||'未命名对话',project:'',date:time>0?new Date(time<1e12?time*1000:time).toISOString():''});
    }
    if(entries.length&&emit(entries))return;
    if(!page.has_more)return;
    const next=rows.at(-1)?.updated_at;
    if(!entries.length||!next||String(next)===cursor)throw Error('列表未读完');
    cursor=String(next);
    await new Promise(resolve=>setTimeout(resolve,250));
  }
}

export async function deepSeekHistory(id:string,signal:AbortSignal):Promise<Conversation>{
  if(!validId.test(id))throw Error('无效会话');
  const payload=await get('chat/history_messages?chat_session_id='+encodeURIComponent(id),signal);
  const session=payload.chat_session;
  const rows=payload.chat_messages;
  const incomplete=()=>Error('历史记录不完整，请重试');
  if(!Array.isArray(rows)||!rows.length||payload.has_more||(session?.id&&session.id!==id))throw incomplete();
  const byId=new Map(rows.map(row=>[String(row.message_id),row]));
  if(byId.size!==rows.length||rows.some(row=>row.message_id==null))throw incomplete();
  const chain:Message[]=[];
  if(rows.some(row=>row.parent_id!=null)){
    let key=String(session?.current_message_id??rows[rows.length-1].message_id);
    const visited=new Set<string>();
    while(byId.has(key)){
      if(visited.has(key))throw incomplete();
      visited.add(key);
      const row=byId.get(key)!;
      chain.unshift(row);
      if(row.parent_id==null)break;
      key=String(row.parent_id);
      if(!byId.has(key)&&key!=='0'&&key!=='-1')throw incomplete();
    }
  }else chain.push(...rows);
  const messages:ChatMessage[]=[];
  for(const row of chain){
    if(row.role!=='USER'&&row.role!=='ASSISTANT')continue;
    if(['WIP','GENERATING','PENDING'].includes(row.status||''))throw incomplete();
    const user=row.role==='USER';
    const markdown=row.fragments?.length
      ? row.fragments.filter(f=>f.type===(user?'REQUEST':'RESPONSE')&&typeof f.content==='string').map(f=>f.content).join('\n\n')
      : row.content;
    if(typeof markdown!=='string'||!markdown.trim())throw incomplete();
    messages.push({id:String(row.message_id),role:user?'user':'assistant',stable:true,html:'',markdown});
  }
  if(messages[0]?.role!=='user'||!messages.some(m=>m.role==='assistant'))throw incomplete();
  return {title:session?.title||'DeepSeek 对话',url:origin+'/a/chat/s/'+id,exportedAt:new Date().toISOString(),messages,warnings:[],source:'api'};
}
