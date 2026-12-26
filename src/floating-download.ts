declare const CK_PACKAGED:boolean;
function loadExporters():Promise<typeof import('./exporters')>{
  return typeof CK_PACKAGED!=='undefined' && CK_PACKAGED ? import(chrome.runtime.getURL('offline-export.js')) : import('./exporters');
}
import { saveDownload,downloadSummary } from './download-client';
import { exportCompleted } from './support';
import { fetchExportImages } from './image-fetch';
import type { Conversation, ExportJob, PageInfo } from './types';
import {captureExportUi} from './rendered-ui';

function errorText(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : fallback;
  return /extension context invalidated/i.test(text) ? '扩展连接已失效，请刷新当前页面后再下载。' : text;
}

export function mountFloatingDownload(root: ShadowRoot, bridge: (type: string) => unknown, ready: (data: Conversation) => void, resized: () => void,
  lifecycle: { reuse?: () => boolean; started?: (purpose: 'outline' | 'download', source: 'new' | 'running' | 'cached') => void; failed?: (error: unknown) => void;
    prepareExport?: () => (data: Conversation) => Conversation; stateChanged?: () => void } = {}) {
  const button = root.getElementById('download') as HTMLButtonElement;
  const format = root.getElementById('download-format') as HTMLSelectElement;
  const read = root.getElementById('read-outline') as HTMLButtonElement;
  const cancel = root.getElementById('download-cancel') as HTMLButtonElement;
  const status = root.getElementById('download-status')!;
  const retry = root.getElementById('download-retry') as HTMLButtonElement | null;
  let busy = false; let run = 0; let timer: ReturnType<typeof setTimeout> | undefined;
  let imagesController: AbortController | undefined;
  let operation: 'outline' | 'download' | undefined;
  let exportData: ((data: Conversation) => Conversation) | undefined;
  let label = '导出本页'; let unavailable = false;
  let phase = '读取记录…';
  const request = <T>(type: string): T => {
    const result = bridge(type) as T & { ok: boolean; error?: string };
    if (!result?.ok) throw new Error(result?.error || '连接已断开，请刷新页面。');
    return result;
  };
  function message(text: string, error = false): void {
    if (retry) retry.hidden = !error || busy;
    status.textContent = text; status.className = error ? 'error' : '';
    status.parentElement!.hidden = !text && !busy; resized();
  }
  function setBusy(value: boolean): void {
    busy = value; button.disabled = unavailable || (value && operation === 'download'); format.disabled = value && operation === 'download'; read.disabled = value;
    button.textContent = value && operation === 'download' ? phase : label; button.setAttribute('aria-busy', String(value && operation === 'download'));
    cancel.hidden = !value || (operation === 'download' && phase === '等待保存…'); cancel.disabled = false;
    lifecycle.stateChanged?.();
  }
  async function poll(token: number, url: string): Promise<void> {
    if (token !== run || location.href !== url) return;
    try {
      const job = request<ExportJob>('CK_STATUS');
      if (job.state === 'running') { timer = setTimeout(() => void poll(token, url), 200); return; }
      if (job.state === 'error') throw new Error(job.error || '读取失败，请重试。');
      if (job.state !== 'done' || !job.data) throw new Error('记录尚未准备好，请重试。');
      request('CK_CHECK'); ready(job.data);
      if (operation === 'outline') { setBusy(false); message(''); return; }
      const selected = format.value === 'html' ? 'html' : 'md';
      imagesController = new AbortController();
      const active = imagesController;
      const current = () => !active.signal.aborted && token === run && location.href === url;
      const base=exportData ? exportData(job.data) : job.data;
      const selectedData = location.hostname!=="chatgpt.com" ? base : await captureExportUi(base, document, current, text => {phase = '补载图表…';setBusy(true);message(text);},selected==='html');
      if (!current()) return;
      if (selectedData.messages.some(item => item.images?.length)) {phase = '保存图片…';setBusy(true);}
      const data = await fetchExportImages({ ...selectedData, exportedAt: new Date().toISOString() }, () => token === run && location.href === url, message, imagesController.signal);
      if (!current()) return;
      phase = '生成文件…';setBusy(true);message('正在生成导出文件…');
      const {renderHtmlAsync,renderMarkdown,safeFilename}=await loadExporters();
      if(!current())return;
      const content = selected === 'html' ? await renderHtmlAsync(data,active.signal) : renderMarkdown(data);
      if(!current())return;
      imagesController=undefined;
      request('CK_CHECK');
      if (token !== run || location.href !== url) return;
      phase = '等待保存…';setBusy(true);
      const result = await saveDownload({ type: 'DOWNLOAD', format: selected,
        filename: safeFilename(`${data.title}_${new Date().toLocaleDateString('sv-SE')}`, selected), content }, message, () => token === run && location.href === url,
        () => exportCompleted(root.getElementById('panel')!, () => token === run && location.href === url && !busy));
      if (token !== run || location.href !== url) return;
      setBusy(false); message(downloadSummary(result,data));
    } catch (error) {
      if (token !== run || location.href !== url) return;
      setBusy(false); lifecycle.failed?.(error); message(errorText(error, '导出失败，请重试。'), true);
    }
  }
  function start(purpose: 'outline' | 'download'): void {
    if (purpose === 'download') {
      if (unavailable || (busy && operation === 'download')) return;
      try { exportData = lifecycle.prepareExport?.(); }
      catch (error) { message(errorText(error, '请选择至少一组问答。'), true); return; }
    }
    if (busy) {
      if (purpose === 'download' && operation === 'outline') {
        operation = 'download';phase = '读取记录…'; setBusy(true); message('正在读取聊天记录…');
      }
      return;
    }
    const token = ++run; const url = location.href;
    operation = purpose;phase = '读取记录…';
    setBusy(true); message(purpose === 'outline' ? '正在读取目录…' : '正在读取聊天记录…');
    try {
      const info = request<{ data: PageInfo }>('CK_INFO').data;
      if (info.generating) throw new Error('回答还在生成，请等待结束后重试。');
      const job = request<ExportJob>('CK_STATUS');
      const reuse = purpose === 'download' && job.state === 'done' && lifecycle.reuse?.();
      lifecycle.started?.(purpose, job.state === 'running' ? 'running' : reuse ? 'cached' : 'new');
      if (job.state !== 'running' && !reuse) request('CK_PREPARE');
      void poll(token, url);
    } catch (error) {
      setBusy(false); lifecycle.failed?.(error); message(errorText(error, '读取失败，请重试。'), true);
    }
  }
  retry?.addEventListener('click', () => start(operation || 'download'));
  button.addEventListener('click', () => start('download'));
  read.addEventListener('click', () => start('outline'));
  cancel.addEventListener('click', () => {
    if (imagesController) { imagesController.abort(); imagesController = undefined; run++; clearTimeout(timer); setBusy(false); message('导出已取消。'); }
    bridge('CK_CANCEL'); cancel.disabled = true;
    if (busy) message('正在取消…');
  });
  format.addEventListener('change', () => { void chrome.storage.local.set({ floatingFormat: format.value }); });
  void chrome.storage.local.get('floatingFormat').then(values => { if (!busy) format.value = values.floatingFormat === 'html' ? 'html' : 'md'; }).catch(() => {});
  return {
    start, message, get busy() { return busy; }, get downloading() { return busy && operation === 'download'; },
    availability(text: string, disabled: boolean) { label = text; unavailable = disabled; setBusy(busy); },
    reset() { imagesController?.abort(); imagesController = undefined; run++; clearTimeout(timer); operation = undefined; exportData = undefined; setBusy(false); message(''); },
  };
}
