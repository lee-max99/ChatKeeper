import {isGemini,readGemini,geminiNodes,stableGemini} from './gemini';
import {isDeepSeek,readDeepSeek,readCurrentDeepSeek} from './deepseek';
import {mountBatch} from './batch-source';
import { readConversation } from './conversation-api';
import { pageInfo, validatePage } from './page-info';
import { mountFloating } from './floating';
import type { ExportJob } from './types';
import { fetchExportImages } from './image-fetch';
import {captureExportUi} from './rendered-ui';

const state = window as Window & { __chatKeeperReaderV3?: boolean };
if (!state.__chatKeeperReaderV3) {
  state.__chatKeeperReaderV3 = true;
  mountBatch();
  let controller: AbortController | undefined;
  let imagesController: AbortController | undefined;
  let job: ExportJob = { ok: true, state: 'idle' };
  let jobUrl = '';
  const cancelPreparation = (error: string): void => {
    if (!controller) return;
    controller.abort(); controller = undefined;
    job = { ok: true, state: 'error', error };
  };
  const request = (type: string): unknown => {
    if (type === 'CK_CANCEL') { imagesController?.abort(); cancelPreparation('导出已取消。'); return { ok: true }; }
    if (type === 'CK_STATUS') {
      if (jobUrl && jobUrl !== location.href) {
        cancelPreparation('对话已切换，请重新打开 ChatKeeper。');
        job = { ok: true, state: 'error', error: '对话已切换，请重新打开 ChatKeeper。' };
      }
      return job;
    }
    try {
      if(isDeepSeek()||isGemini()){
        const {data,generating}=isGemini()?readGemini(false):readDeepSeek(false);
        if(type==='CK_INFO')return {ok:true,data:{title:data.title,url:data.url,visibleIds:[],generating}};
        if(generating)throw Error('请等待回答生成完成。');
        if(type==='CK_CHECK'){
          if(job.data?.url!==location.href)throw Error('对话已切换');
        }else if(type==='CK_PREPARE'){
          if(controller)throw Error('正在读取对话');
          jobUrl=data.url;
          job={ok:true,state:'running'};
          const active=controller=new AbortController();
          void (isGemini()?(geminiNodes(document).length?Promise.resolve().then(()=>readGemini(true).data):stableGemini(location.pathname,active.signal)):readCurrentDeepSeek(active.signal)).then(full=>{
            if(controller===active)job={ok:true,state:'done',data:full};
          }).catch(error=>{
            if(controller===active)job={ok:true,state:'error',error:error.message};
          }).finally(()=>{if(controller===active)controller=undefined});
        }
        return {ok:true};
      }
      const info = pageInfo(document, location.href);
      if (type === 'CK_INFO') return { ok: true, data: info };
      if (info.generating) throw new Error('回答还在生成，请等待结束后重试。');
      if (type === 'CK_CHECK') {
        if (!job.data) throw new Error('文件尚未准备好，请重试。');
        validatePage(job.data, info); return { ok: true };
      }
      if (controller) throw new Error('正在准备文件，请稍候。');
      controller = new AbortController(); const active = controller; const signal = active.signal;
      job = { ok: true, state: 'running' }; jobUrl = info.url;
      void readConversation(info.url, info.visibleIds, signal,true).then(data => {
        if (controller !== active) return;
        if (signal.aborted) throw new Error('导出已取消。');
        validatePage(data, pageInfo(document, location.href));
        job = { ok: true, state: 'done', data };
      }).catch(error => {
        if (controller !== active) return;
        job = { ok: true, state: 'error', error: error instanceof Error ? error.message : '读取对话失败，请重试。' };
      }).finally(() => { if (controller === active) controller = undefined; });
      return { ok: true };
    } catch (error) { return { ok: false, error: error instanceof Error ? error.message : String(error) }; }
  };
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id === chrome.runtime.id && message?.type === 'CK_IMAGES') {
      const data = job.data; const url = location.href;
      const knownIds=new Set(data?.messages.map(m=>m.id));
      if (!data || data.url !== url || !Array.isArray(message.ids) || !message.ids.length || message.ids.some((id: unknown) => typeof id !== 'string' || !knownIds.has(id))) {
        respond({ok:false,error:'对话已变化，请重新导出。'}); return false;
      }
      const chosen=new Set(message.ids);
      const selected = {...data, messages:data.messages.filter(item => chosen.has(item.id))};
      if(isGemini()){respond({ok:true,data:selected});return false}
      imagesController?.abort(); const active = new AbortController(); imagesController = active;
      const current = () => !active.signal.aborted && location.href === url && job.data === data;
      void captureExportUi(selected, document, current, undefined, message.visuals===true).then(snapshot => {
        if (!current()) throw new Error('导出已取消或对话已切换。');
        return fetchExportImages(snapshot, current, () => {}, active.signal);
      }).then(result => respond({ok:true,data:result}), () => respond({ok:false,error:'导出已取消或对话已切换。'})).finally(() => {if (imagesController === active) imagesController = undefined;});
      return true;
    }
    if (sender.id !== chrome.runtime.id || !['CK_INFO', 'CK_PREPARE', 'CK_STATUS', 'CK_CANCEL', 'CK_CHECK'].includes(message?.type)) return false;
    if(message.type==='CK_STATUS' && message.summary){
      const state=request('CK_STATUS') as ExportJob;
      respond({ok:state.ok,state:state.state,error:state.error,count:state.data?.messages.length});
      return false;
    }
    respond(request(message.type)); return false;
  });
  if (chrome.storage?.local) mountFloating(request);
}
