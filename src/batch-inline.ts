import markup from '../batch.html?raw';
import style from './batch.css?raw';
import {geminiList,geminiProjects,notebookPath} from './gemini';
import type {Entry,Project} from './batch-source';

export function mountInline(){
 const host=document.createElement('ck-batch-modal');
 const root=host.attachShadow({mode:'closed'});
 const dialog=document.createElement('dialog');
 const css=document.createElement('style');
 css.textContent=style.replace(/\bbody\{/g,'dialog{')+
 'dialog{width:min(740px,96vw);height:min(570px,92dvh);min-height:0;max-width:none;max-height:none;margin:auto;padding:0;border:0;border-radius:20px;position:fixed;inset:0;box-shadow:0 18px 80px #091a3438}dialog::backdrop{background:#10192c44}main{height:100%}';
 dialog.innerHTML=markup.slice(markup.indexOf('<main>'),markup.indexOf('</main>')+7);
 root.append(css,dialog);
 document.body.append(host);
 dialog.showModal();
 return {root,dialog,close(){dialog.close();host.remove()},project:notebookPath.test(location.pathname)?location.pathname:null};
}
export function localRows(kind:string):Entry[]|Project[]{
 return kind==='projects'?geminiProjects():geminiList();
}
