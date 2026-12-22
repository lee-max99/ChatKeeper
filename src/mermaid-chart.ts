const colors=['#4087dc','#f08a50','#36a894','#9977da','#d35975','#d7aa31'];
const unquote=(s:string)=>s.trim().replace(/^"(.*)"$/,'$1');

// Only interpret complete numeric diagrams. Leave unsupported Mermaid intact.
function diagram(doc:Document,source:string){
 if(source.length>16000)return;
 const [kind,...lines]=source.split(/\r?\n/).map(s=>s.trim()).filter(s=>s&&!s.startsWith('%%'));
 const title=lines[0]?.startsWith('title ')?unquote(lines.shift()!.slice(6)):'';
 const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
 svg.setAttribute('class','ck-mermaid');
 svg.setAttribute('role','img');
 svg.setAttribute('aria-label',title||kind||'');
 function draw(tag:string,attrs:Record<string,string|number>,label?:string){
  const el=doc.createElementNS(svg.namespaceURI,tag);
  for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));
  if(label!==undefined)el.textContent=label;
  svg.append(el);
  return el;
 }
 function text(x:number,y:number,s:string,anchor='middle',size=15){
  return draw('text',{x,y,fill:'currentColor','text-anchor':anchor,'font-size':size},s);
 }
 if(/^pie(?:\s+showData)?$/i.test(kind)){
  const rows=lines.map(line=>line.match(/^"([^"]+)"\s*:\s*(\d+(?:\.\d+)?)$/));
  if(!rows.length||rows.length>16||rows.some(m=>!m))return;
  const sum=rows.reduce((n,m)=>n+Number(m![2]),0);
  if(!Number.isFinite(sum)||sum<=0)return;
  const h=Math.max(340,rows.length*30+70),cy=h/2+20;
  svg.setAttribute('viewBox','0 0 720 '+h);
  let a=-Math.PI/2;
  const point=(angle:number)=>[210+128*Math.cos(angle),cy+128*Math.sin(angle)].join(',');
  rows.forEach((m,i)=>{
   const fraction=Number(m![2])/sum,b=a+fraction*2*Math.PI,fill=colors[i%colors.length];
   if(fraction===1)draw('circle',{cx:210,cy,r:128,fill});
   else if(fraction>0)draw('path',{d:'M210,'+cy+' L'+point(a)+' A128 128 0 '+Number(fraction>.5)+' 1 '+point(b)+' Z',fill,stroke:'#fff'});
   const y=cy+(i-(rows.length-1)/2)*30;
   draw('circle',{cx:390,cy:y,r:6,fill});
   text(406,y+5,m![1]+'  '+m![2]+'  ('+Number((fraction*100).toFixed(1))+'%)','start');
   a=b;
  });
 }else if(/^xychart(?:-beta)?$/i.test(kind)){
  const x=lines.shift()?.match(/^x-axis\s+\[(.+)\]$/);
  const y=lines.shift()?.match(/^y-axis\s+(?:"([^"]*)"\s+)?(-?[\d.]+)\s*-->\s*(-?[\d.]+)$/);
  const series=lines.map(l=>l.match(/^(bar|line)\s+\[([\d.,\s-]+)\]$/));
  if(!x||!y||!series.length||series.length>6||series.some(m=>!m))return;
  const labels=x[1].split(',').map(unquote),lo=Number(y[2]),hi=Number(y[3]);
  if(!(hi>lo)||!Number.isFinite(hi-lo)||labels.length>48||labels.some(l=>!l))return;
  const width=Math.max(720,labels.length*74+108),step=(width-108)/labels.length;
  svg.setAttribute('viewBox','0 0 '+width+' 450');
  const py=(v:number)=>400-(v-lo)/(hi-lo)*340;
  const px=(i:number)=>88+(i+.5)*step;
  const ticks=(hi-lo)/10**Math.floor(Math.log10(hi-lo))===4?8:5;
  for(let i=0;i<=ticks;i++){
   const yy=400-i*340/ticks;
   draw('line',{x1:88,x2:width-20,y1:yy,y2:yy,stroke:'#d9dfe7'});
   text(79,yy+5,String(Number((lo+(hi-lo)*i/ticks).toPrecision(6))),'end');
  }
  if(y[1])text(20,230,y[1]).setAttribute('transform','rotate(-90 20 230)');
  labels.forEach((label,i)=>text(px(i),428,label));
  const bars=series.filter(m=>m![1]==='bar').length;
  let group=0;
  for(const [index,m] of series.entries()){
   const raw=m![2].split(',');
   const values=raw.map(Number),paint=colors[index];
   if(raw.some(s=>!s.trim())||values.length!==labels.length||values.some(v=>!Number.isFinite(v)||v<lo||v>hi))return;
   if(m![1]==='bar'){
    const base=py(Math.min(hi,Math.max(lo,0))),w=step*.62/bars;
    values.forEach((v,i)=>draw('rect',{x:px(i)-step*.31+group*w,y:Math.min(base,py(v)),width:w,height:Math.abs(base-py(v)),fill:paint,'data-value':v}));
    group++;
   }else{
    draw('polyline',{points:values.map((v,i)=>px(i)+','+py(v)).join(' '),stroke:paint,'stroke-width':3,fill:'none'});
    values.forEach((v,i)=>draw('circle',{cx:px(i),cy:py(v),r:4,fill:paint,'data-value':v}));
   }
  }
 }else return;
 if(title)text(Number(svg.getAttribute('viewBox')!.split(' ')[2])/2,30,title,'middle',21);
 return svg;
}

export function renderDiagrams(doc:Document){
 for(const code of doc.querySelectorAll('pre > code.language-mermaid')){
  const pre=code.parentElement!;
  if(pre.closest('.ck-diagram-source'))continue;
  const svg=diagram(doc,code.textContent||'');
  if(!svg)continue;
  const details=doc.createElement('details'),summary=doc.createElement('summary');
  details.className='ck-diagram-source';
  summary.textContent='查看图表源码';
  pre.replaceWith(svg,details);
  details.append(summary,pre);
 }
}
