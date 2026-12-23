import { imageResponseData, trustedImageUrl } from './image-fetch';
const imageRequests = new Map<string,AbortController>();
chrome.runtime.onMessage.addListener((request, sender, respond) => {
  if (!['DOWNLOAD', 'DOWNLOAD_STATUS', 'FETCH_IMAGE', 'CANCEL_IMAGE', 'CK_CROP'].includes(request?.type)) return false;
  let fromPage = false;
  try { const url = new URL(sender.url || ''); fromPage = sender.tab?.id !== undefined && sender.frameId === 0 && (url.origin === 'https://chatgpt.com' || (url.origin==='https://chat.deepseek.com' && ['DOWNLOAD','DOWNLOAD_STATUS'].includes(request.type))); } catch { /* Reject invalid origins. */ }
  if (sender.id !== chrome.runtime.id || (sender.url !== chrome.runtime.getURL('popup.html') && !fromPage)) {
    respond({ ok: false, error: '无效的下载来源。' }); return false;
  }
  if (request.type === 'CK_CROP') {
    if (!fromPage || capturing) {respond({ok:false});return false;}
    capturing = true;
    void cropTab(sender,request).then(dataUrl=>respond({ok:true,dataUrl}),()=>respond({ok:false}))
      .finally(()=>{capturing=false;});
    return true;
  }
  if (['FETCH_IMAGE','CANCEL_IMAGE'].includes(request.type)) {
    if (typeof request.id !== 'string' || !/^[\w-]{1,64}$/.test(request.id)) {respond({ok:false});return false;}
    const key = `${sender.tab?.id ?? 'popup'}:${request.id}`;
    if (request.type === 'CANCEL_IMAGE') {imageRequests.get(key)?.abort();respond({ok:true});return false;}
    const href = trustedImageUrl(request.url);
    if (!href || imageRequests.size >= 32 || imageRequests.has(key)) { respond({ok:false}); return false; }
    const controller = new AbortController(); imageRequests.set(key,controller);
    const timer = setTimeout(() => controller.abort(),8_000);
    void fetch(href, {credentials:'omit', redirect:'error', referrerPolicy:'no-referrer', signal:controller.signal}).then(imageResponseData).then(dataUrl => respond({ok:true,dataUrl}), () => respond({ok:false})).finally(() => {clearTimeout(timer);imageRequests.delete(key);});
    return true;
  }
  if (request.type === 'DOWNLOAD_STATUS') {
    if (!Number.isInteger(request.id) || request.id < 0) { respond({ ok: false, error: '无效的下载任务。' }); return false; }
    void chrome.downloads.search({ id: request.id }).then(([item]) => {
      if (!item || item.byExtensionId !== chrome.runtime.id) { respond({ ok: false, unconfirmed:true, error: '未找到本次下载记录，无法确认文件已保存。请按 Ctrl+J 查看下载列表。' }); return; }
      if (item.state === 'interrupted') { respond({ ok: false, error: interruption(item.error) }); return; }
      if (item.state === 'complete' && item.exists === false) { respond({ ok: false, error: '下载记录显示文件已被移除，请重新导出。' }); return; }
      const review = item.danger && !['safe', 'accepted', 'allowlistedByPolicy', 'deepScannedSafe'].includes(item.danger);
      respond({ ok: true, state: item.state, filename: item.filename.split(/[\\/]/).pop(),
        message: item.paused ? '下载已暂停，请按 Ctrl+J 查看并继续。' : review ? '浏览器正在检查或等待处理此文件，请按 Ctrl+J 查看。' : '正在等待浏览器保存…若未弹出窗口，请按 Ctrl+J 查看。' });
    }, error => respond({ ok: false, unconfirmed:true, error: `无法确认保存结果：${String(error?.message || error)}。请按 Ctrl+J 查看下载列表。` }));
    return true;
  }
  if (typeof request.content !== 'string' || !request.content.trim() || request.content.length > 25_000_000 ||
      typeof request.filename !== 'string' || /[\\/\x00-\x1f]/.test(request.filename) ||
      !['md', 'html'].includes(request.format) || !request.filename.endsWith(`.${request.format}`)) {
    respond({ ok: false, error: '导出文件无效或过大（上限 2500 万字符）。' }); return false;
  }
  const mime = request.format === 'md' ? 'text/markdown' : 'text/html';
  void Promise.resolve().then(() => chrome.downloads.download({
    url: `data:${mime};charset=utf-8,${encodeURIComponent(request.content)}`,
    filename: request.filename, saveAs: true, conflictAction: 'uniquify',
  })).then(id => {
    if (!Number.isInteger(id) || id < 0) { respond({ ok: false, error: '浏览器未创建下载任务，请刷新页面后重试。' }); return; }
    respond({ ok: true, id });
  }, error => respond({ ok: false, error: `下载未开始：${String(error?.message || error)}` }));
  return true;
});

export {};

function interruption(reason?: string): string {
  const descriptions: Record<string, string> = {
    USER_CANCELED: '保存已取消或被浏览器阻止，文件未保存。',
    FILE_ACCESS_DENIED: '浏览器没有权限写入所选文件夹，请换一个保存位置。',
    FILE_NO_SPACE: '保存位置的可用空间不足，请清理空间或换一个位置。',
    FILE_NAME_TOO_LONG: '文件名或保存路径过长，请缩短标题或更换保存位置。',
    FILE_BLOCKED: '浏览器或系统阻止了文件保存。',
    FILE_VIRUS_INFECTED: '安全检查阻止了文件保存。',
    FILE_FAILED: '文件写入失败，请检查保存位置后重试。',
    FILE_TRANSIENT_ERROR: '文件暂时无法写入，请稍后重试。',
    USER_SHUTDOWN: '浏览器关闭导致保存中断。',
    CRASH: '浏览器异常导致保存中断。',
  };
  return `${descriptions[reason || ''] || '下载已中断，文件未保存。'} 请按 Ctrl+J 查看下载记录。${reason ? `（${reason}）` : ''}`;
}

let capturing = false;
let lastCapture = 0;
async function cropTab(sender: chrome.runtime.MessageSender, region: Record<string,number>) {
  const {x,y,w,h,vw,vh} = region;
  if (![x,y,w,h,vw,vh].every(Number.isFinite) || x<0 || y<0 || w<40 || h<1 || x+w>vw || y+h>vh) throw Error();
  const {id,windowId} = sender.tab!;
  async function check() {
    const [tab,win] = await Promise.all([chrome.tabs.get(id!),chrome.windows.get(windowId)]);
    if (!win.focused || !tab.active || tab.windowId!==windowId || tab.url!==sender.url) throw Error();
  }
  await check();
  if (Date.now()-lastCapture<550) throw Error();
  lastCapture=Date.now();
  const frame = await chrome.tabs.captureVisibleTab(windowId,{format:'png'});
  await check();
  const bitmap = await createImageBitmap(await (await fetch(frame)).blob());
  try {
    const sx=bitmap.width/vw, sy=bitmap.height/vh;
    if(Math.abs(sx-sy)>.02) throw Error();
    const scale=Math.min(sx,2,2048/w,2048/h);
    const tile=new OffscreenCanvas(Math.round(w*scale),Math.round(h*scale));
    tile.getContext('2d')!.drawImage(bitmap,x*sx,y*sy,w*sx,h*sy,0,0,tile.width,tile.height);
    const blob=await tile.convertToBlob({type:'image/png'});
    if(blob.size>4_000_000) throw Error();
    return new Promise<string>((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(String(reader.result));
      reader.onerror=()=>reject(reader.error);
      reader.readAsDataURL(blob);
    });
  } finally { bitmap.close(); }
}
