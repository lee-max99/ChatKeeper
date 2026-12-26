import type {Conversation} from './types';
export const isGemini=()=>location.origin==='https://gemini.google.com';
const pathPattern=/^\/(?:u\/\d+\/)?app\/[\w-]+$/;
const question='user-query,user-query-content,.query-text,[data-test-id="user-query"],[data-message-author-role="user"]';
const answer='model-response,response-container,message-content,.markdown-main-panel,[data-test-id="model-response"],[data-message-author-role="assistant"]';
const turn=question+','+answer;
export const geminiUser=(node:HTMLElement)=>node.matches(question);
export function geminiNodes(doc:Document){
 const result:HTMLElement[]=[];
 for(const node of doc.querySelectorAll<HTMLElement>(turn)){
  if(node.closest('nav,aside,[hidden],model-thoughts,.thoughts-container,chat-input,rich-textarea,pre,code'))continue;
  if(result.at(-1)?.contains(node))continue;
  // Component hosts with display:contents have no rectangles of their own.
  if(!node.getClientRects().length&&!Array.from(node.querySelectorAll('*')).some(child=>child.getClientRects().length))continue;
  result.push(node);
 }
 return result;
}
function accountPath(path:string){
 const prefix=location.pathname.match(/^\/u\/\d+(?=\/)/)?.[0]||'';
 return !path.startsWith('/u/')?prefix+path:path;
}
export function geminiTitle(){
 const current=[...document.querySelectorAll<HTMLAnchorElement>('a[href]')].find(a=>a.origin===location.origin&&accountPath(a.pathname)===location.pathname);
 return current?.innerText.trim()||document.querySelector<HTMLElement>('main .conversation-title,header .conversation-title')?.innerText.trim()||
 document.title.replace(/\s*[-–—|]\s*(Google )?Gemini.*$/i,'').trim()||'Gemini';
}
export function geminiList(){
 const rows=new Map<string,{id:string,title:string,project:string,date:string}>();
 for(const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')){
  if(a.origin!==location.origin||!pathPattern.test(a.pathname)||a.closest('user-query,model-response'))continue;
  const path=accountPath(a.pathname);
  rows.set(path,{id:path,title:a.innerText.trim()||a.title||a.pathname,project:'',date:''});
 }
 if(pathPattern.test(location.pathname)&&!rows.has(location.pathname))rows.set(location.pathname,{id:location.pathname,title:geminiTitle(),project:'',date:''});
 if(!rows.size)throw Error('请展开 Gemini 侧栏后刷新');
 return [...rows.values()];
}
export function readGemini(full:boolean){
 const generating=[...document.querySelectorAll('[data-test-id="stop-button"],button[aria-label*="停止"],button[aria-label^="Stop response"],button[aria-label^="Stop generating"]')].some(n=>n.getClientRects().length);
 const data:Conversation={title:geminiTitle(),url:location.href,exportedAt:new Date().toISOString(),messages:[],warnings:[]};
 const nodes=geminiNodes(document);
 if(!nodes.length&&(!pathPattern.test(location.pathname)||full))throw Error(pathPattern.test(location.pathname)?'未识别到 Gemini 正文，请刷新页面后重试':'请打开 Gemini 对话');
 if(full&&!generating)for(const node of nodes){
  const user=geminiUser(node);
  const body=document.createElement('div');
  const parts=node.querySelectorAll(user?'.query-text':'message-content');
  for(const part of parts.length?parts:[node]){
   if(part.closest('model-thoughts,.thoughts-container')||part.parentElement?.closest('message-content'))continue;
   body.append(part.cloneNode(true));
  }
  body.querySelectorAll('button,script,style,textarea,mat-icon,model-thoughts,.thoughts-container,source-footnote,response-footer,[hidden],[role="button"],.code-block-decoration').forEach(n=>n.remove());
  body.querySelectorAll('code-block').forEach(n=>{const pre=n.querySelector('pre');if(pre)n.replaceWith(pre)});
  if(user)body.querySelectorAll('.query-text-line').forEach(line=>{
   const p=document.createElement('p');p.append(...line.childNodes);line.replaceWith(p);
  });
  if(user)body.className='whitespace-pre-wrap';
  if(body.textContent?.trim())data.messages.push({id:'gemini-'+data.messages.length,stable:false,role:user?'user':'assistant',html:body.outerHTML});
 }
 if(full&&!generating&&!data.messages.length)throw Error('未读取到 Gemini 正文');
 return {data,generating};
}
export async function stableGemini(path:string,signal:AbortSignal){
 let last='',since=0;
 for(let i=0;i<60;i++){
  signal.throwIfAborted();
  if(location.pathname!==path||!pathPattern.test(path))throw Error('Gemini 对话已切换');
  const nodes=geminiNodes(document);
  const text=JSON.stringify(nodes.map(n=>n.textContent));
  if(text!==last){last=text;since=Date.now()}
  if(nodes.length&&Date.now()-since>=1000){
   const {data,generating}=readGemini(true);
   if(!generating&&data.messages.at(-1)?.role==='assistant')return data;
  }
  await new Promise(r=>setTimeout(r,300));
 }
 throw Error('Gemini 对话未加载完成');
}

export const notebookPath=/^\/(?:u\/\d+\/)?(?:app\/)?(?:notebooks?|projects?)\/[\w-]+\/?$/;
function notebookTitle(node:HTMLElement){
 const label=node.querySelector<HTMLElement>('.notebook-title,.project-title')||node;
 const copy=label.cloneNode(true) as HTMLElement;
 copy.querySelectorAll('mat-icon,svg,google-symbol, .google-symbols,.material-icons,[class*="material-symbols"],[aria-hidden="true"],[hidden],button').forEach(n=>n.remove());
 const text=(copy.textContent?.trim()||node.getAttribute('aria-label')||node.title).trim();
 if(/^add(?:_\d+)?\s*/i.test(text)&&/新建笔记本|new notebook/i.test(text))return '';
 if(/^(?:新建笔记本|创建笔记本|新增筆記本|建立筆記本|(?:new|create)(?: a| new)? notebook)$/i.test(text))return '';
 return text;
}
export function geminiProjects(){
 const projects=new Map<string,string>();
 const add=(path:string,node:HTMLElement)=>{
  if(!notebookPath.test(path)||/\/(new|create|add)\/?$/i.test(path))return;
  const title=notebookTitle(node);
  if(title)projects.set(accountPath(path),title);
 };
 for(const link of document.querySelectorAll<HTMLAnchorElement>('a[href]')){
  if(link.origin!==location.origin||link.closest('model-response,user-query'))continue;
  add(link.pathname,link);
 }
 for(const node of document.querySelectorAll<HTMLElement>('[data-notebook-id],[data-project-id]')){
  if(node.closest('model-response,user-query,a[href]')||node.querySelector('a[href]'))continue;
  const id=node.dataset.notebookId||node.dataset.projectId;
  if(id&&/^[-\w]+$/.test(id))add((node.dataset.notebookId?'/notebook/':'/project/')+id,node);
 }
 const heading=document.querySelector<HTMLElement>('main h1');
 if(heading&&!projects.has(location.pathname))add(location.pathname,heading);
 return [...projects].map(([id,title])=>({id,title}));
}
export async function notebookRows(path:string,signal:AbortSignal){
 const rows=new Map<string,{id:string,title:string,project:string,date:string}>();
 let unchanged=0,previous='';
 for(let i=0;i<60;i++){
  signal.throwIfAborted();
  if(!notebookPath.test(path)||location.pathname!==path)throw Error('项目地址已变化');
  const root=document.querySelector('[data-test-id="notebook-chats"],.notebook-chats,.project-chats')||document.querySelector('notebook-page,notebook-detail')||document.querySelector('main,[role="main"]');
  if(root){
   const links=[...root.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(a=>
    a.origin===location.origin&&pathPattern.test(a.pathname)&&!a.closest('nav,aside,mat-sidenav,bard-sidenav,model-response,user-query'));
   for(const a of links){
    const id=accountPath(a.pathname);
    rows.set(id,{id,title:a.innerText.trim()||a.title||id,project:path,date:''});
   }
   let box=links.at(-1)?.parentElement;
   while(box&&box!==document.body&&box.scrollHeight<=box.clientHeight+2)box=box.parentElement;
   if(box===document.body)box=document.scrollingElement as HTMLElement;
   if(box)box.scrollTop+=Math.max(1,Math.round(box.clientHeight*0.85));
   const state=rows.size+':'+box?.scrollHeight+':'+box?.scrollTop;
   unchanged=state===previous&&!root.querySelector('[aria-busy="true"],[role="progressbar"]')?unchanged+1:0;
   previous=state;
   if(rows.size&&unchanged>=4)return [...rows.values()];
  }
  await new Promise(r=>setTimeout(r,350));
 }
 throw Error('未读到项目对话');
}
