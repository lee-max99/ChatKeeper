import {expect,it} from 'vitest';
import {captureExportUi,captureRenderedUi} from '../src/rendered-ui';
import {renderHtml} from '../src/exporters';
import {convertUiMarkup} from '../src/rich-content';
import type {Conversation} from '../src/types';
import {expandUiTemplates} from '../src/ui-template';

it('keeps encoded DIL SVG plots and input state without allowing active SVG content', () => {
 const svg = '<svg viewBox="0 0 340 210"><script>bad()</script><polygon fill="#ff2200" points="1,2 3,4 5,6"/><image href="https://bad.test"/><text x="15" y="30">周一</text></svg>';
 document.body.innerHTML = '<div data-message-author-role="assistant" data-message-id="a"><img data-d-component="svg" src="data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg)+'"><textarea data-d-component="textarea">备注</textarea><button role="radio" aria-checked="true">本年度</button></div>';
 const data:Conversation = {title:'快照',url:'https://chatgpt.com/c/test',exportedAt:'2026-12-13',warnings:[],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const x=0}<Card><Slider value={x}/></Card>'}]};
 const doc = new DOMParser().parseFromString(renderHtml(captureRenderedUi(data,document)),'text/html');
 expect(doc.querySelector('.body svg polygon')?.getAttribute('fill')).toBe('#ff2200');
 expect(doc.querySelector('.body')?.textContent).toMatch(/周一.*备注.*◉.*本年度/s);
 expect(doc.querySelector('.body')?.innerHTML).not.toMatch(/bad|script|<image/);
});

it('retains static controls and text around an isolated embedded map in a long answer', () => {
 document.body.innerHTML = '<div data-message-author-role="assistant" data-message-id="a"><p>开头</p><input type="range" value="37"><iframe title="交互地图"></iframe><button role="checkbox" aria-checked="true">归档</button><p>结尾</p></div>';
 const data:Conversation = {title:'混排',url:'https://chatgpt.com/c/test',exportedAt:'2026-12-13',warnings:[],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const x=0}<Card><Slider value={x}/></Card>'}]};
 const doc = new DOMParser().parseFromString(renderHtml(captureRenderedUi(data,document)),'text/html');
 expect(doc.querySelector('.body')!.textContent).toMatch(/开头.*37.*交互地图.*☑.*归档.*结尾/s);
 expect(doc.querySelector('iframe,.body input,.body button')).toBeNull();
});

it('keeps map markers without the gesture overlay if the map bitmap is unavailable',()=>{
 document.body.innerHTML='<div data-message-author-role="assistant" data-message-id="a"><div data-d-component="card"><div data-client-defined-widget="map"><span class="mapboxgl-marker">📍北京</span><div>Use two fingers</div></div><p>坐标</p></div></div>';
 const data:Conversation={title:'地图',url:'https://chatgpt.com/c/test',exportedAt:'2026-12-13',warnings:[],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const a=1}<Card><Map/></Card>'}]};
 const doc=new DOMParser().parseFromString(renderHtml(captureRenderedUi(data,document)),'text/html');
 expect(doc.querySelector('.body')?.textContent).toBe('📍北京坐标');
});

it('captures large panels with repeated elements and uses the MathML without hidden KaTeX duplicates', () => {
 document.body.innerHTML = '<div data-message-author-role="assistant" data-message-id="a"><span class="katex"><span class="katex-mathml" style="position:absolute;width:1px;height:1px"><math><semantics><mi>x</mi><annotation encoding="application/x-tex">x</annotation></semantics></math></span><span class="katex-html" aria-hidden="true">duplicate</span></span><input type="range" value="42"><svg viewBox="0 0 800 200">'+ '<circle cx="10" cy="10" r="1"/>'.repeat(2510)+'</svg><p>结尾</p></div>';
 const data:Conversation = {title:'长卡片',url:'https://chatgpt.com/c/test',exportedAt:'2026-12-13',warnings:[],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const x=0}<Card><Slider value={x}/></Card>'}]};
 const doc = new DOMParser().parseFromString(renderHtml(captureRenderedUi(data,document)),'text/html');
 expect(doc.querySelectorAll('.body circle')).toHaveLength(2510);
 expect(doc.querySelector('math')?.textContent).toBe('x');
 expect(doc.querySelector('.body')?.textContent).toMatch(/^x42结尾$/);
},15000);

it('uses the real DIL message markers when the page no longer exposes assistant roles', () => {
 const panel = `<div data-dil-response data-dil-message-id="alias"><h1>GRPO 奖励函数模拟器</h1><p>格式奖励权重 0.80</p><input type="range" value="0.8"><svg viewBox="0 0 10 10"><rect width="8" height="5"/></svg></div>`;
 document.body.innerHTML = `<div data-turn-key="turn"><div class="MarkdownRoot-test"><p>上文说明</p><div data-dil-source-message-id="alias">${panel}</div><p>下文说明</p></div><button>复制</button></div><div hidden>${panel}</div>`;
 const data:Conversation = {title:'测试',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-28',warnings:[],sourceMessageIds:[['a','alias']],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const [w,setW]=DIL.useState(1)}<Text>{w}</Text>'}]};
 const captured = captureRenderedUi(data,document);
 const doc = new DOMParser().parseFromString(renderHtml(captured),'text/html');
 expect(doc.querySelector('.body')?.textContent).toContain('格式奖励权重 0.80');
 expect(doc.querySelector('.body')?.textContent).toContain('上文说明');
 expect(doc.querySelector('.body')?.textContent).toContain('下文说明');
 expect(doc.querySelectorAll('.body svg rect')).toHaveLength(1);
 expect(doc.querySelector('.body')?.textContent).not.toContain('复制');
});

it('loads incomplete cards even when initially no rich renderer is mounted', async () => {
 document.body.innerHTML = '<main style="overflow-y:auto"></main>';
 const root = document.querySelector('main')!;
 Object.defineProperties(root,{clientHeight:{value:500},scrollHeight:{value:2000}});
 root.scrollTop = 1500;
 root.innerHTML = '<div data-virtualized-turn><p>当前载入的普通消息</p></div>';
 root.scrollTo = (({top}:ScrollToOptions) => {
  root.scrollTop = top!;
  if (top! >= 500 && top! <= 999) root.innerHTML = '<div data-virtualized-turn><div data-dil-source-message-id="old"><div data-dil-response data-dil-message-id="old"><a href="https://example.com/source">旧消息来源</a></div></div></div>';
 }) as typeof root.scrollTo;
 const uiSource = '<Box><Text>旧消息</Text><Citation/></Box>';
 const data:Conversation = {title:'历史',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-28',warnings:[],messages:[
  {id:'old',stable:true,role:'assistant',html:'',uiSource,markdown:convertUiMarkup(uiSource,new Set())},
 ]};
 const result=await captureExportUi(data,document,()=>true);
 const doc = new DOMParser().parseFromString(renderHtml(result),'text/html');
 expect(doc.querySelector('.body a')?.textContent).toBe('旧消息来源');
 expect(doc.querySelector('.body')?.textContent).not.toContain('无法完整离线还原');
 expect(root.scrollTop).toBe(1500);
});

it('retains the complete saved SVG when the page only has an unreadable chart image', () => {
 document.body.innerHTML = '<div class="MarkdownRoot-test"><div data-dil-source-message-id="radar"><div data-dil-response data-dil-message-id="radar"><svg viewBox="0 0 16 16"><path d="M1 1L2 2"/></svg><img src="blob:https://chatgpt.com/chart"/></div></div></div>';
 const data:Conversation = {title:'雷达图',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-28',warnings:[],messages:[
  {id:'radar',stable:true,role:'assistant',html:'',uiSource:'<Box>\n<svg viewBox="0 0 100 100"><polygon points="10,20 90,30 50,90" fill="#19a999"/><text x="20" y="20">体验评分</text></svg>\n</Box>'},
 ]};
 const doc = new DOMParser().parseFromString(renderHtml(captureRenderedUi(data,document)),'text/html');
 expect(doc.querySelector('.body svg polygon')?.getAttribute('points')).toBe('10,20 90,30 50,90');
 expect(doc.querySelector('.body svg text')?.textContent).toBe('体验评分');
});

it('combines snapshots from mutually exclusive mounted history and restores the scroll position', async () => {
 document.body.innerHTML = '<main style="overflow-y:auto"></main>';
 const root = document.querySelector('main')!;
 const mount = (id:string) => {root.innerHTML = `<div data-dil-source-message-id="${id}"><div data-dil-response data-dil-message-id="${id}"><svg><rect width="10" height="10"/></svg><p>已渲染 ${id}</p></div></div>`;};
 Object.defineProperties(root,{clientHeight:{value:500},scrollHeight:{value:2000}});
 root.scrollTop = 1500;
 mount('new');
 root.scrollTo = ((options:ScrollToOptions) => {root.scrollTop=options.top!;mount(root.scrollTop < 1200 ? 'old' : 'new');}) as typeof root.scrollTo;
 const data:Conversation = {title:'历史',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-28',warnings:[],messages:['old','new'].map(id => ({id,stable:true,role:'assistant',html:'',uiSource:'{@body const x=1}<Text>{x}</Text>'}))};
 const result=await captureExportUi(data,document,()=>true);
 expect(result.messages.map(m=>m.renderedUi?.html)).toEqual([expect.stringContaining('已渲染 old'),expect.stringContaining('已渲染 new')]);
 expect(root.scrollTop).toBe(1500);
});
it('reaches the oldest rich answer when virtual history repeatedly reanchors scrolling', async () => {
 document.body.innerHTML = '<main style="overflow-y:auto"><div data-virtualized-turn>当前对话</div></main>';
 const root = document.querySelector('main')!;
 Object.defineProperties(root,{clientHeight:{value:500},scrollHeight:{value:2000}});
 root.scrollTop = 1500;
 const positions: number[] = [];
 root.scrollTo = (({top}:ScrollToOptions) => {
  positions.push(top!);
  root.scrollTop = top === 0 ? 0 : positions.length < 4 ? 1500 : top!;
  if (root.scrollTop <= 200) root.innerHTML = '<div data-dil-source-message-id="old"><div data-dil-response data-dil-message-id="old"><p>旧图表</p><svg><rect width="10" height="10"/></svg></div></div>';
 }) as typeof root.scrollTo;
 const data:Conversation = {title:'滚动定位',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-28',warnings:[],messages:[
  {id:'old',stable:true,role:'assistant',html:'',uiSource:'{@body const score=1}<Text>{score}</Text>'},
 ]};
 const result = await captureExportUi(data,document,()=>positions.length < 4);
 expect(result.messages[0].renderedUi?.html).toContain('旧图表');
 expect(positions).toEqual([1075,0,1500]);
});
it('saves the rendered current message instead of executing or printing dynamic source',()=>{
 document.body.innerHTML='<div data-message-id="a" data-message-author-role="assistant"><div style="border:1px solid red"><h2>奖励</h2><span>1.599</span><input type="range" value="0.8" min="0" max="2"><svg viewBox="0 0 100 100"><rect x="5" y="5" width="30" height="80" fill="blue"/></svg><button>重置</button><script>window.BAD=true</script></div></div>';
 const data:Conversation={title:'测试',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-27',warnings:[],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const [x,setX]=DIL.useState(1)}<text>{x.toFixed(3)}</text>'}]};
 const result=captureRenderedUi(data,document);const doc=new DOMParser().parseFromString(renderHtml(result),'text/html');
 expect(doc.querySelector('.body')?.textContent).toContain('1.599');
 expect(doc.querySelector('.body svg rect')?.getAttribute('height')).toBe('80');
 expect(doc.querySelector('.body')?.textContent).not.toMatch(/@body|toFixed|DIL/);
 expect(doc.querySelector('.body input,.body button,.body script')).toBeNull();
 expect(doc.querySelector('.ck-snapshot-slider')?.textContent).toContain('0.8');
 expect(data.messages[0].renderedUi).toBeUndefined();
});
it('does not match a different message or pretend unloaded content was captured',()=>{
 document.body.innerHTML='<div data-message-id="other" data-message-author-role="assistant"><svg></svg><p>错误回答</p></div>';
 const data:Conversation={title:'测试',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-27',warnings:[],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const x=1}<text>{x}</text>'}]};
 expect(captureRenderedUi(data,document).messages[0].renderedUi).toBeUndefined();
});
it('never converts sensitive control values into visible export text',()=>{
 document.body.innerHTML='<div data-message-id="a" data-message-author-role="assistant"><input type="range" value="1"><input type="password" value="secret-password"><input type="hidden" value="secret-token"><input type="file"></div>';
 const data:Conversation={title:'测试',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-27',warnings:[],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const x=1}<text>{x}</text>'}]};
 expect(JSON.stringify(captureRenderedUi(data,document))).not.toMatch(/secret-password|secret-token/);
});
it('retains local SVG references and CSS dimensions in captured graphics',()=>{
 document.body.innerHTML='<div data-message-id="a" data-message-author-role="assistant"><input type="range"><div style="width:80px;height:120px;background:blue"></div><svg><defs><rect id="shape" width="80" height="60"/></defs><use href="#shape"/></svg></div>';
 const data:Conversation={title:'测试',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-27',warnings:[],messages:[{id:'a',stable:true,role:'assistant',html:'',uiSource:'{@body const x=1}<text>{x}</text>'}]};
 const captured=captureRenderedUi(data,document);const doc=new DOMParser().parseFromString(renderHtml(captured),'text/html');
 expect(doc.querySelector('.body use')?.getAttribute('href')).toBe('#'+doc.querySelector('.body defs rect')?.id);
 expect(Object.values(captured.messages[0].renderedUi!.styles).some(style=>style.includes('width:80px')&&style.includes('height:120px'))).toBe(true);
});
it.each(['{@body const x=1; /* } */ const internal="implementation";}<text>{x}</text>','{@body const clean=value=>value.replace(/}/g,"");const internal="implementation";}<text>{x}</text>','{@body function validate(){if(true) /}/.test("x");} const internal="implementation";}<text>{x}</text>','{@body const re=typeof /}/;const internal="implementation";}<text>{x}</text>'])('does not print dynamic program source with comments or regex',source=>{
 expect(expandUiTemplates(source,()=>[],new Set())).not.toMatch(/implementation|@body|const internal|value.replace/);
});
