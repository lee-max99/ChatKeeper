import {expect,it} from 'vitest';
import {normalizeConversation} from '../src/conversation-api';
import {renderHtml,renderMarkdown} from '../src/exporters';
import {expandUiTemplates} from '../src/ui-template';
import {uiExpression} from '../src/ui-expression';

const sourceData = (source:string) => normalizeConversation({current_node:'a',mapping:{a:{parent:null,message:{id:'a',author:{role:'assistant'},content:{parts:[source]}}}}},'https://chatgpt.com/c/diagram');
const html = (source:string) => new DOMParser().parseFromString(renderHtml(sourceData(source)),'text/html');

it('retains calculated SVG geometry outside loops instead of exporting only labels',() => {
  const doc = html('<svg viewBox="0 0 400 400"><polygon points={"200,40 338.56,120 338.56,280 200,360 61.44,280 61.44,120"} fill="none" stroke="#19a999"/><line x1={200} y1={200} x2={200 + 160 * Math.cos(0)} y2={200 + 160 * Math.sin(0)} stroke="#ddd"/><text x="200" y="30">机制导向</text></svg>');
  const line = doc.querySelector('.body svg line')!;
  expect(line.getAttribute('x2')).toBe('360');
  expect(line.getAttribute('y2')).toBe('200');
  expect(doc.querySelector('.body polygon')?.getAttribute('points')).toContain('338.56');
  expect(doc.querySelector('.body')?.textContent).toContain('机制导向');
});

it('expands local constant data and bounded geometry loops into all six radar spokes',() => {
  const source = '<box>{@const axes = ["机制导向","关键证据","反证搜索","动态更新","风险优先","时间意识"]}<svg viewBox="0 0 400 400">{#each axes as label,i}{@const angle = i * Math.PI / 3 - Math.PI / 2}<line x1="200" y1="200" x2={200 + 150 * Math.cos(angle)} y2={200 + 150 * Math.sin(angle)} stroke="#ddd"/><text x={200 + 180 * Math.cos(angle)} y={200 + 180 * Math.sin(angle)}>{label}</text>{/each}</svg></box>';
  const doc = html(source);
  const lines = [...doc.querySelectorAll('.body svg line')];
  expect(lines).toHaveLength(6);
  expect(Number(lines[0].getAttribute('x2'))).toBeCloseTo(200);
  expect(Number(lines[0].getAttribute('y2'))).toBeCloseTo(50);
  expect(Number(lines[3].getAttribute('y2'))).toBeCloseTo(350);
  expect(doc.querySelectorAll('.body svg text')).toHaveLength(6);
  expect(doc.querySelector('.body')?.textContent).not.toMatch(/动态模板|@const|Math\.|\{label\}/);
  expect(renderMarkdown(sourceData(source))).toContain('风险优先');
});

it('keeps loop constants local and protects literal template examples',() => {
  const source = '{@const n = 2}{#each [1,2] as v}{@const n = v + 2}<text>{n}</text>{/each}<text>{n}</text>';
  expect(expandUiTemplates(source,() => [],new Set()).replace(/\n/g,'')).toBe('<text>3</text><text>4</text><text>2</text>');
  const code = '```svelte\n<box>{@const n = 2}<text>{n}</text></box>\n```';
  expect(sourceData(code).messages[0].markdown).toBe(code);
});

it('does not substitute an outer value when a local constant cannot be recovered',() => {
  const output = expandUiTemplates('{@const n = 2}{#each [1] as item}{@const n = missingValue}<text>{n}</text>{/each}<text>{n}</text>',() => [],new Set());
  expect(output.match(/<text>2<\/text>/g)).toHaveLength(1);
  expect(output).toContain('动态模板无法静态还原');
});

it('bounds aliased constant data before serializing attributes or readable content',() => {
  const definitions = '{@const a = ["x"]}' + '{@const a = [a,a]}'.repeat(18);
  const output = expandUiTemplates(`前文${definitions}<Widget data={a}/><text>{a}</text>后文`,() => [],new Set());
  expect(output.length).toBeLessThan(20_000);
  expect(output).toContain('动态模板无法静态还原');
  expect(output.startsWith('前文')).toBe(true);
  expect(output.endsWith('后文')).toBe(true);
});

it('charges repeated root interpolations against the shared output budget',() => {
  const output = expandUiTemplates(`前文{@const value = "${'*'.repeat(3000)}"}${'<text>{value}</text>'.repeat(1000)}后文`,() => [],new Set());
  expect(output.length).toBeLessThan(2_050_000);
  expect(output).toContain('动态模板无法静态还原');
  expect(output.endsWith('后文')).toBe(true);
});

it.each([
  ['Math.cos(Math.PI)',-1],
  ['Math.round(12.45 * 10) / 10',12.5],
  ['[20, 40].join(",")','20,40'],
  ['`M ${20 + 5},${Math.max(30,40)} L 50,60`','M 25,40 L 50,60'],
])('reads only data computations for diagram expression %s',(source,value) => {
  expect(uiExpression(source,new Map())).toEqual({ok:true,value});
});

it.each(['Math.random()','Math.constructor("return globalThis")()','Math["sin"](0)','fetch("https://evil.test")','Math.max(...rows)','Math.sqrt(-1)','[{}].join(",")','`x${globalThis}`'])('does not execute diagram expression %s',source => {
  expect(uiExpression(source,new Map()).ok).toBe(false);
});

it('renders a numeric radar chart without replacing its shape with a table',() => {
  const model = {chartType:'radar',xKey:'axis',yAxisMin:0,yAxisMax:5,series:[{dataKey:'expert',label:'资深专家',color:'#19a999'},{dataKey:'junior',label:'低年资医生',color:'#e5a13d'}],data:[{axis:'机制导向',expert:5,junior:3},{axis:'关键证据',expert:5,junior:4},{axis:'反证搜索',expert:4,junior:2},{axis:'动态更新',expert:5,junior:2},{axis:'风险优先',expert:4,junior:3},{axis:'时间意识',expert:5,junior:3}]};
  const doc = html('<Chart content={'+JSON.stringify(model)+'}/>');
  expect(doc.querySelectorAll('.body .ck-chart .ck-chart-radar')).toHaveLength(2);
  expect(doc.querySelectorAll('.body .ck-chart .ck-chart-radar')[0].getAttribute('data-values')).toBe('5,5,4,5,4,5');
  expect(doc.querySelector('.body .ck-chart-data table')?.textContent).toContain('机制导向');
  expect(doc.querySelector('.body .ck-chart')?.textContent).toContain('低年资医生');
});

it('normalizes very large finite radar values before multiplying by the radius',() => {
  const model = {chartType:'radar',xKey:'axis',yAxisMax:1e308,series:[{dataKey:'v'}],data:[{axis:'A',v:1e308},{axis:'B',v:5e307},{axis:'C',v:1e308}]};
  const shape = html('<Chart content={'+JSON.stringify(model)+'}/>').querySelector('.body .ck-chart-radar')!;
  expect(shape).not.toBeNull();
  expect(shape.getAttribute('points')).not.toMatch(/Infinity|NaN/);
});

it.each([
  {rows:[{axis:'A',v:1},{axis:'B',v:null},{axis:'C',v:3}]},
  {rows:[{axis:'A',v:1},{axis:'B',v:-1},{axis:'C',v:3}]},
  {rows:[{axis:'A',v:1},{axis:'B',v:'2'},{axis:'C',v:3}]},
])('preserves unsupported radar data without inventing a plotted value: $rows',({rows}) => {
  const doc = html('<Chart content={'+JSON.stringify({chartType:'radar',xKey:'axis',series:[{dataKey:'v',label:'测量'}],data:rows})+'}/>');
  expect(doc.querySelector('.body .ck-chart svg')).toBeNull();
  expect(doc.querySelector('.body table')?.textContent).toContain('测量');
});
