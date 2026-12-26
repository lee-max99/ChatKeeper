import './popup.css';
import { exportCompleted, showSupport } from './support';
import type { Conversation } from './types';
import { assertChatGPT } from './collector';

import { saveDownload,downloadSummary } from './download-client';
import type { ExportJob, PageInfo } from './types';

const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const title = element<HTMLInputElement>('title');
const save = element<HTMLButtonElement>('export');
const refresh = element<HTMLButtonElement>('refresh');
const cancel = element<HTMLButtonElement>('cancel');
const status = element('status');
const floatingEnabled = element<HTMLInputElement>('floating-enabled');
element('support').onclick = () => showSupport(document.body, true);
let tabId: number | undefined;
let info: PageInfo | undefined;
let busy = false;
let downloadWhenReady = false;
let polling: ReturnType<typeof setTimeout> | undefined;
let phase = '读取记录…';

function format(): 'md' | 'html' { return document.querySelector<HTMLInputElement>('input[name="format"]:checked')?.value === 'html' ? 'html' : 'md'; }
function setStatus(message: string, error = false): void { status.textContent = message; status.className = error ? 'error' : busy ? 'busy' : ''; status.parentElement!.hidden = !message || message === '对话已准备好'; }
function setBusy(value: boolean, cancellable = false): void {
  busy = value; save.disabled = value || !info || info.generating; refresh.disabled = value;
  title.disabled = value || !info; cancel.hidden = !cancellable; cancel.disabled = false;
  element('progress').hidden = !value;
  document.querySelectorAll<HTMLInputElement>('input[name="format"]').forEach(input => { input.disabled = value; });
  save.textContent = value ? phase : '导出本页';
}
async function request<T>(type: string): Promise<T> {
  const result = await chrome.tabs.sendMessage(tabId!, { type,summary:type==='CK_STATUS' && !downloadWhenReady });
  if (!result?.ok) throw new Error(result?.error || '连接已断开，请刷新当前页面后重试。');
  return result;
}
function fail(error: unknown): void {
  clearTimeout(polling); downloadWhenReady = false; setBusy(false);
  setStatus(error instanceof Error ? error.message : '导出失败，请重试。', true);
}
async function poll(): Promise<void> {
  try {
    const job = await request<ExportJob & {count?:number}>('CK_STATUS');
    if (job.state === 'running') {
      phase = '读取记录…';setBusy(true, true); setStatus('正在读取聊天记录…');
      polling = setTimeout(() => void poll(), 250); return;
    }
    if (job.state === 'error') throw new Error(job.error || '读取失败，请重试。');
    if(!downloadWhenReady && job.state==='done'){
      element('count').textContent=(job.count ?? job.data?.messages.length ?? 0)+' 条消息';
      setBusy(false);setStatus('对话已准备好');return;
    }
    if (job.state !== 'done' || !job.data) { setBusy(false); setStatus(''); return; }
    element('count').textContent = `${job.data.messages.length} 条消息`;
    downloadWhenReady = false;
    await request('CK_CHECK');
    phase = '生成文件…';setBusy(true); setStatus('正在生成导出文件…');
    let data = { ...job.data, title: title.value.trim() || job.data.title, exportedAt: new Date().toISOString() };
    if (data.messages.some(message => message.images?.length || message.uiSource)) {
      phase = '保存图文…';setBusy(true,true); setStatus('正在保存图表、卡片与图片…');
      const result = await chrome.tabs.sendMessage(tabId!, {type:'CK_IMAGES',visuals:format()==='html',ids:data.messages.map(message => message.id)});
      if (!result?.ok || !result.data) throw new Error(result?.error || '图片读取失败，请重试。');
      data = {...data,messages:result.data.messages,warnings:result.data.warnings};
    }
    await download(data);
  } catch (error) { fail(error); }
}
async function download(data: Conversation) {
    phase = '生成文件…';setBusy(true);setStatus('正在生成导出文件…');
    const selected = format();
    const {renderHtmlAsync,renderMarkdown,safeFilename}=await import('./exporters');
    const content = selected === 'md' ? renderMarkdown(data) : await renderHtmlAsync(data);
    // Recheck after conversion as a long document may take time to format.
    await request('CK_CHECK');
    phase = '等待保存…';setBusy(true);
    const result = await saveDownload({ type: 'DOWNLOAD', format: selected,
      filename: safeFilename(`${data.title}_${new Date().toLocaleDateString('sv-SE')}`, selected), content,
    }, setStatus, undefined, () => exportCompleted(document.body, () => !busy));
    setBusy(false); setStatus(downloadSummary(result,data));
}
async function startExport(): Promise<void> {
  if (busy || !info) return;
  downloadWhenReady = true;phase = '读取记录…'; setBusy(true, true); setStatus('正在读取聊天记录…');
  try { await request('CK_PREPARE'); await poll(); } catch (error) { fail(error); }
}
function mountBatch(url:string){
  if(!['https://chatgpt.com','https://chat.deepseek.com','https://gemini.google.com'].includes(location.origin))return false;
  if(document.querySelector('ck-batch-modal'))return true;
  const host=document.createElement('ck-batch-modal');
  const root=host.attachShadow({mode:'closed'});
  const dialog=document.createElement('dialog');
  const frame=document.createElement('iframe');
  const style=document.createElement('style');
  style.textContent='dialog{border:0;padding:0;border-radius:20px;width:min(740px,96vw);height:min(570px,92dvh);box-shadow:0 18px 80px #091a3438;position:fixed;inset:0;margin:auto}dialog::backdrop{background:#10192c44}iframe{display:block;width:100%;height:100%;border:0}';
  if(location.hostname!=='chatgpt.com')dialog.style.width='min(560px,96vw)';
  frame.title='批量导出';
  frame.src=url;
  return new Promise<boolean>(resolve=>{
  const timer=setTimeout(()=>{close();resolve(false)},5000);
  function close(){
    clearTimeout(timer);
    window.removeEventListener('message',onMessage);
    dialog.close();host.remove();
  }
  const onMessage=(e:MessageEvent)=>{
    if(e.source!==frame.contentWindow||e.origin!==new URL(url).origin)return;
    if(e.data==='ck-ready'){clearTimeout(timer);resolve(true)}
    if(e.data==='ck-close'){close();resolve(true)}
  };
  window.addEventListener('message',onMessage);
  dialog.oncancel=e=>{e.preventDefault();frame.contentWindow?.postMessage('ck-dismiss',new URL(url).origin)};
  dialog.append(frame);root.append(style,dialog);
  document.body.append(host);dialog.showModal();frame.focus();
  });
}

async function initialize(): Promise<void> {
  clearTimeout(polling);phase = '读取记录…';setBusy(true); setStatus('正在读取对话信息…');
  title.placeholder='正在读取…';
  element<HTMLButtonElement>('batch').disabled=true;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url) throw new Error('请打开 ChatGPT、DeepSeek 或 Gemini 的页面再进行导出');
    tabId = tab.id;
    const gemini=new URL(tab.url).origin==='https://gemini.google.com';
    const deepSeek = new URL(tab.url).origin==='https://chat.deepseek.com';
    if(!deepSeek&&!gemini)assertChatGPT(tab.url);
    const batch=element<HTMLButtonElement>('batch');
    batch.disabled=true;
    const project=new URL(tab.url).pathname.match(/\/g\/(g-p-[a-f0-9]+)(?:-|\/|$)/i)?.[1];
    batch.onclick=async()=>{
      batch.disabled=true;
      try {
        if(gemini){
          await chrome.scripting.executeScript({target:{tabId:tab.id!},files:['gemini-batch.js']});
          window.close();
          return;
        }
        const key='batch:'+crypto.randomUUID();
        await chrome.storage.session.set({[key]:{tabId,expires:Date.now()+30000}});
        const url=chrome.runtime.getURL('batch.html?tab='+tabId+(deepSeek?'&site=deepseek':'')+(project?'&project='+project:'')+'#'+key);
        const [result]=await chrome.scripting.executeScript({target:{tabId:tab.id!},func:mountBatch,args:[url]});
        if(!result.result){
          await chrome.storage.session.remove(key);
          await chrome.windows.create({type:'popup',width:deepSeek?580:760,height:630,url:url.split('#')[0]});
        }
        window.close();
      }catch{setStatus('无法打开批量导出，请刷新后重试。',true);batch.disabled=false}
    };
    try {info=(await request<{data:PageInfo}>('CK_INFO')).data;}
    catch(error){
      if(!/Receiving end does not exist|Could not establish connection/i.test(String(error)))throw error;
      await chrome.scripting.executeScript({target:{tabId},files:['content.js']});
      info=(await request<{data:PageInfo}>('CK_INFO')).data;
    } finally {batch.disabled=false}
    title.value = info.title; element('source').textContent = `${new URL(info.url).host}${new URL(info.url).pathname}`;
    element('count').textContent = '当前对话';
    if (info.generating) { setBusy(false); setStatus('回答还在生成，结束后点击刷新。'); return; }
    const job = await request<ExportJob & {count?:number}>('CK_STATUS');
    if (job.state === 'running' || job.state === 'done') { await poll(); return; }
    setBusy(false); setStatus(job.state === 'error' ? job.error || '上次导出未完成，可以重试。' : '', job.state === 'error');
  } catch (error) { info = undefined; title.value=''; title.placeholder='ChatKeeper'; fail(error); }
}
refresh.addEventListener('click', () => { if (!busy) void initialize(); });
save.addEventListener('click', () => void startExport());
cancel.addEventListener('click', () => {
  downloadWhenReady = false; cancel.disabled = true; setStatus('正在取消…');
  void request('CK_CANCEL').catch(fail);
});
document.querySelectorAll('input[name="format"]').forEach(input => input.addEventListener('change', () => { setBusy(false); void chrome.storage.local.set({ floatingFormat: format() }); }));
floatingEnabled.addEventListener('change', () => {
  void chrome.storage.local.set({ floatingEnabled: floatingEnabled.checked }).catch(fail);
});
void chrome.storage.local.get(['floatingEnabled', 'floatingFormat']).then(values => {
  floatingEnabled.checked = values.floatingEnabled !== false;
  document.querySelector<HTMLInputElement>(`input[value="${values.floatingFormat === 'html' ? 'html' : 'md'}"]`)!.checked = true;
}).catch(fail);
void initialize();
