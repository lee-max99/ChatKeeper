import {validImageData} from './image-assets';

export const chartSelector='[data-w-component="chart"],[data-d-component="chart"],.recharts-wrapper,.recharts-responsive-container';
const widgets=chartSelector+',[data-client-defined-widget="visualization"],[data-client-defined-widget="map"],canvas,[data-d-component="card"],[data-w-component="card"]';
const wait=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));

function needsPixels(node:Element) {
 if(node.matches('[data-d-component="card"],[data-w-component="card"]'))
  return !!node.querySelector('iframe,[role="slider"]:not([aria-valuenow]),[data-d-component="unsupported"]');
 if(node.matches('canvas,[data-client-defined-widget="map"]'))return true;
 const svg=node.querySelector('svg.recharts-surface,svg[viewBox],svg[role="application"]');
 if(!svg || svg.getBoundingClientRect().width<50 || svg.querySelector('foreignObject,image'))return true;
 // Grid lines and legend swatches alone are not data series.
 return !svg.querySelector('.recharts-line-curve[d],.recharts-bar-rectangle path[d],.recharts-sector[d],.recharts-area-area[d],.recharts-radar-polygon path[d],polygon[points],polyline[points],path[d]:not(.recharts-surface *)');
}

export function visualCollector(doc:Document,current:()=>boolean,progress:(s:string)=>void) {
 const frames=new WeakMap<Element,string>();
 let changed=false;
 let next=0,bytes=0,denied=false;
 async function collect(root:Element,scroll:HTMLElement) {
  const view=doc.defaultView!;
  const targets=[...root.querySelectorAll(widgets)].filter(n=>needsPixels(n));
  for(const node of targets) {
   if(!current()||bytes>=5_000_000||doc.hidden)return;
   if(!node.isConnected||node.closest('[hidden]')||node.querySelector('input[type=password],input[type=file],textarea,[contenteditable=true]'))continue;
   if(targets.some(other=>other!==node&&other.contains(node)&&frames.has(other)))continue;
   const rect=node.getBoundingClientRect();
   if(rect.width<40||rect.height<20)continue;
   progress('正在保存图表与卡片…');
   const original=scroll.scrollTop;
   try {
    const bounds=()=>scroll===doc.scrollingElement?{top:0,bottom:view.innerHeight}:scroll.getBoundingClientRect();
    const top=Math.max(0,bounds().top)+64,bottom=Math.min(view.innerHeight,bounds().bottom)-120;
    if(bottom-top<70)continue;
    const move=(offset:number)=>{
     const delta=node.getBoundingClientRect().top+offset-top;
     if(Math.abs(delta)>1)scroll.scrollTo({top:scroll.scrollTop+delta,behavior:'instant'});
    };
    if(rect.top<top||rect.bottom>bottom)move(0);
    await wait(420);
    changed=true;
    if(!current()||!node.isConnected||!needsPixels(node)||denied)continue;
    const canvas=doc.createElement('canvas');
    const ctx=canvas.getContext('2d');
    if(!ctx)continue;
    const {width,height}=node.getBoundingClientRect();
    if(width<40||height<20||height>5000)continue;
    const scale=Math.min(2,view.devicePixelRatio,2048/width,5000/height);
    canvas.width=Math.round(width*scale);canvas.height=Math.round(height*scale);
    let offset=0;
    for(let part=0;part<10&&offset<height;part++){
     if(part)move(offset);
     await wait(Math.max(part?180:0,next-Date.now()));
     if(!current()||doc.hidden||!root.contains(node)||!node.isConnected)break;
     const r=node.getBoundingClientRect(),x=r.left,y=r.top+offset,h=Math.min(height-offset,bottom-y);
     if(x<0||x+width>view.innerWidth||y<top-1||h<1||r.width!==width||r.height!==height)break;
     const clear=()=>[.08,.5,.92].every(u=>[.06,.5,.94].every(v=>node.contains(doc.elementFromPoint(x+width*u,y+h*v))));
     if(!clear())break;
     const response=await chrome.runtime.sendMessage({type:'CK_CROP',x,y,w:width,h,vw:view.innerWidth,vh:view.innerHeight});
     next=Date.now()+580;
     if(!response?.ok){denied=true;break;}
     const after=node.getBoundingClientRect();
     if(!current()||!node.isConnected||!clear()||after.left!==x||after.top!==r.top||after.width!==width||after.height!==height)break;
     const img=new view.Image();img.src=response.dataUrl;await img.decode();
     const end=Math.round((offset+h)*scale);
     ctx.drawImage(img,0,Math.round(offset*scale),canvas.width,end-Math.round(offset*scale));
     offset+=h;
    }
    if(offset<height||!current())continue;
    const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
    if(!pixels.some((value,i)=>Math.abs(value-pixels[i%4])>16))continue;
    let url=canvas.toDataURL();
    if(url.length>750000)url=canvas.toDataURL('image/webp',.92);
    if(validImageData(url)&&bytes+url.length<=5_000_000){frames.set(node,url);bytes+=url.length;}
   }catch{ /* Preserve static DOM when capture is unavailable. */ }
   finally{if(current()&&scroll.isConnected&&scroll.scrollTop!==original)scroll.scrollTo({top:original,behavior:'instant'});}
  }
 }
 return {frames,collect,changed:()=>changed};
}
