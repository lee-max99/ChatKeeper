import {expect,it} from 'vitest';
import {renderHtml,renderMarkdown} from '../src/exporters';
import type {Conversation} from '../src/types';
import {normalizeConversation} from '../src/conversation-api';
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4AWJiYGBgAAAAAP//XRcpzQAAAAZJREFUAwAADwADJDd96QAAAABJRU5ErkJggg==';
const data=(uiSource:string):Conversation=>({title:'软件清单',url:'https://chatgpt.com/c/test',exportedAt:'2026-11-27T00:00:00Z',warnings:[],messages:[{id:'u',stable:true,role:'user',html:'<p>需要什么软件？</p>'},{id:'a',stable:true,role:'assistant',html:'',uiSource}]});
it('keeps inline component titles bold without exposing Markdown delimiters',()=>{
 const doc=new DOMParser().parseFromString(renderHtml(data('<row><Image alt="软件截图"/><column><text>**1. <Entity label="Live2D Cubism Editor"/>**</text><badge color="success">核心软件</badge><text>负责模型绑定。</text></column></row>')),'text/html');
 expect(doc.querySelector('.body strong')?.textContent).toBe('1. Live2D Cubism Editor');
 expect(doc.querySelector('.body')?.textContent).not.toContain('**');
 expect(doc.querySelector('.ck-row > .ck-media')).not.toBeNull();
 expect(doc.querySelector('.body')?.textContent).not.toContain('交互内容无法完整离线还原');
});
it('keeps the same inline title intact in Markdown exports',()=>{
 const source='<text>**1. <Entity label="Live2D Cubism Editor"/>**</text>';
 const value=normalizeConversation({current_node:'a',mapping:{a:{parent:null,message:{id:'a',author:{role:'assistant'},content:{parts:[source]}}}}},'https://chatgpt.com/c/test');
 expect(renderMarkdown(value)).toContain('**1. Live2D Cubism Editor**');
});
it('preserves inline value props and authored media descriptions',()=>{
 const value=data('<text>**<Entity value="Live2D Cubism Editor"/>**</text><Image title="结构说明图" src="https://example.test/a.png"><text>这个示意图代表安全阀的连接顺序。</text></Image>');
 const doc=new DOMParser().parseFromString(renderHtml(value),'text/html');
 expect(doc.querySelector('strong')?.textContent).toBe('Live2D Cubism Editor');
 expect(doc.querySelector('.assistant .body')?.textContent).toContain('结构说明图');
 expect(doc.querySelector('.assistant .body')?.textContent).toContain('安全阀的连接顺序');
});
it('places a saved image back in its media row without appending a duplicate',()=>{
 const value=data('<row><Image src="https://example.test/software.png" alt="软件截图"/><column><text>Live2D</text></column></row>');
 value.messages[1].images=[{url:'https://example.test/software.png',alt:'软件截图',dataUrl:png}];
 const doc=new DOMParser().parseFromString(renderHtml(value),'text/html');
 expect(doc.querySelector('.ck-row > .ck-media img')?.getAttribute('src')).toBe(png);
 expect(doc.querySelectorAll('.body img')).toHaveLength(1);
 expect(doc.querySelector('.ck-media a[download]')).not.toBeNull();
});
it('does not guess which image belongs to repeated anonymous media labels',()=>{
 const value=data('<row><Image alt="截图"/><text>A</text></row><row><Image alt="截图"/><text>B</text></row>');
 value.messages[1].images=[{url:'https://example.test/a.png',alt:'截图',dataUrl:png},{url:'https://example.test/b.png',alt:'截图',dataUrl:png}];
 const doc=new DOMParser().parseFromString(renderHtml(value),'text/html');
 expect(doc.querySelectorAll('.ck-media img')).toHaveLength(0);
 expect(doc.querySelectorAll('.body > .saved-image')).toHaveLength(2);
});
it('embeds a repeated source image once within its prepared image budget',()=>{
 const value=data('<Image src="https://example.test/a.png" alt="A"/><Image src="https://example.test/a.png" alt="A"/>');
 value.messages[1].images=[{url:'https://example.test/a.png',alt:'A',dataUrl:png}];
 const doc=new DOMParser().parseFromString(renderHtml(value),'text/html');
 expect(doc.querySelectorAll('.body img')).toHaveLength(1);
 expect(doc.querySelector('.ck-media a[href="https://example.test/a.png"]')).not.toBeNull();
});
it('omits routine conversion chatter in both formats but retains actual loss notices',()=>{
 const value=data('<text>正文</text>');
 value.warnings=['已按此会话保存的当前版本导出。','交互组件已保存为静态内容；动态行为请在原对话使用。','部分交互或特殊内容已转为文字说明；完整界面及交互请在原对话查看。','1 张图片未能保存'];
 for(const result of [renderHtml(value),renderMarkdown(value)]){
 expect(result).not.toMatch(/已按此会话|交互组件已保存|部分交互或特殊内容已转/);
 expect(result).toContain('1 张图片未能保存');
 }
 const doc=new DOMParser().parseFromString(renderHtml(value),'text/html');
 expect(doc.querySelector('.outline .question a')?.textContent).toContain('需要什么软件');
});
