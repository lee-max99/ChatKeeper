import { expect, it } from 'vitest';
import { captureRenderedUi } from '../src/rendered-ui';
import { normalizeConversation } from '../src/conversation-api';
import { renderHtml, renderMarkdown } from '../src/exporters';

const url = 'https://chatgpt.com/c/test';
const thumbnail = 'https://images.oaiusercontent.com/card.png';
function conversation(source: string) {
  return normalizeConversation({ current_node: 'a', mapping: { a: { parent: null, message: { id: 'a', author: { role: 'assistant' }, content: { parts: [source] } } } } }, url);
}

it('omits citation pills from HTML and keeps explicit source cards and Markdown links', () => {
  const data = conversation('双屏办公。<Citation url="https://example.test/source"/><SourceCard href="https://example.test/other" title="官方说明"/>');
  const doc = new DOMParser().parseFromString(renderHtml(data), 'text/html');
  expect(doc.querySelector('.body a[href="https://example.test/source"]')).toBeNull();
  expect(doc.querySelector('.body a[href="https://example.test/other"]')?.textContent).toBe('官方说明');
  expect(renderMarkdown(data)).toContain('https://example.test/source');
});

it('preserves a blank thumbnail column in a parsed card with an unavailable image', () => {
  const data = conversation(`<Row><ImageCard src="${thumbnail}" alt="缩略图标题"/><Column><Text>产品说明</Text></Column></Row>`);
  const doc = new DOMParser().parseFromString(renderHtml(data), 'text/html');
  expect(doc.querySelector('.ck-row > .ck-media')?.textContent).toBe('');
  expect(doc.querySelector('.ck-row > .ck-media')?.getAttribute('aria-hidden')).toBe('true');
  expect(doc.querySelector('.ck-column')?.textContent).toBe('产品说明');
  expect(renderMarkdown(data)).toContain('缩略图标题');
});

it('retains actual thumbnail, links and decorative SVG colors from a static rich answer', () => {
  document.body.innerHTML = `<div data-message-author-role="assistant" data-message-id="a"><div style="background-color: rgb(230, 245, 238)"><strong>P2P 直连</strong><svg aria-hidden="true" viewBox="0 0 24 24"><path stroke="#168840" d="M2 2L16 16"/></svg></div><div><img src="${thumbnail}" alt="软件缩略图"></div><button aria-label="来源"><a href="https://example.test/source">官方说明</a></button></div>`;
  const data = captureRenderedUi(conversation('<Box background="success-soft"><Icon name="arrow-up-down"/></Box><ImageCard/><Citation/>'), document);
  expect(data.messages[0].images?.[0].url).toBe(thumbnail);
  const html = renderHtml(data);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  expect(doc.querySelector('.body a[href="https://example.test/source"]')?.textContent).toBe('官方说明');
  expect(doc.querySelector('.body svg path')?.getAttribute('stroke')).toBe('#168840');
  expect(html).toContain('background-color:rgb(230, 245, 238)');
  expect(doc.querySelector('.body')?.textContent).not.toContain('无法完整离线还原');
});

it('keeps flow colors and bidirectional arrows even when the message is unloaded', () => {
  const doc = new DOMParser().parseFromString(renderHtml(conversation('<Box background="#e8effa"><Text>P2P 直连</Text><Icon name="arrow-up-down" color="success"/></Box>')), 'text/html');
  expect(doc.querySelector('.ck-box')?.className).toContain('ck-ui-paint-');
  expect(doc.querySelector('.ck-icon.ck-success')?.textContent).toContain('⇅');
  expect(doc.querySelector('style')?.textContent).toContain('#e8effa');
});

it('preserves a linked metric’s value and unit', () => {
  const data = conversation('<Metric label="温度" value={23} unit="℃" url="https://example.test/source"/>');
  expect(renderMarkdown(data)).toContain('23℃');
  expect(new DOMParser().parseFromString(renderHtml(data), 'text/html').querySelector('.body')?.textContent).toContain('23℃');
});

it('retains the destination of a linked thumbnail with or without embedded pixels', () => {
  document.body.innerHTML = `<div data-message-author-role="assistant" data-message-id="a"><p><a href="https://example.test/product"><img src="${thumbnail}" alt="产品详情"></a></p></div>`;
  const data = captureRenderedUi(conversation('<ImageCard/>'), document);
  const parse = () => new DOMParser().parseFromString(renderHtml(data), 'text/html');
  expect(parse().querySelector('a[href="https://example.test/product"]')?.textContent).toBe('产品详情');
  data.messages[0].images![0].dataUrl = 'data:image/png;base64,iVBORw0KGgo=';
  const doc = parse();
  expect(doc.querySelector('a[href="https://example.test/product"] .ck-captured-media img')).not.toBeNull();
  expect(doc.querySelector('.body a[download]')?.closest('.ck-captured-media')).toBeNull();
  expect(doc.querySelector('.body a[download]')).not.toBeNull();
});
