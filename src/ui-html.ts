import { convertUiMarkup } from './rich-content';
import { markdownToHtml } from './markdown-renderer';
import {isMediaTag, isSourceTag, type Tag} from './ui-markup';
import { uiScalar, uiUrl } from './ui-data';
import { staticSvg, monitorSvg } from './ui-svg';
import { readUiTag } from './ui-markup';
import { staticChart } from './ui-chart';

export function uiPaint(value: string): string {
  const tokens: Record<string,string> = {
    'info-soft':'#e8effa', 'accent-soft':'#e8effa', 'blue-soft':'#e8effa',
    'success-soft':'#e1f3eb', 'green-soft':'#e1f3eb',
    'warning-soft':'#faf0db', 'yellow-soft':'#faf0db',
    'danger-soft':'#fee9e9', 'error-soft':'#fee9e9',
  };
  if (Object.hasOwn(tokens,value)) return tokens[value];
  return /^#[\da-f]{3}(?:[\da-f]|[\da-f]{3}|[\da-f]{5})?$/i.test(value) ? value : '';
}

export function uiSourceToHtml(source: string): string {
  const placeholders = new Map<string, string>();
  const prefix = 'CKUI' + crypto.getRandomValues(new Uint32Array(2)).join('');
  const fragment = (text: string) => {
    let html = markdownToHtml(text).trim();
    for (const [key, replacement] of placeholders) html = html.split(`<p>${key}</p>`).join(replacement).split(key).join(replacement);
    return html;
  };
  const decorate = (tag: Tag, content: string) => {
    if (['tr','th','td','thead','tbody','tfoot','caption'].includes(tag.name)) return content;
    const prop = (name: string) => uiScalar(tag.props[name]);
    const classes = ['ck-ui', `ck-${['box','card','grid','row','column','stack','text','title','heading','badge','icon'].includes(tag.name) ? tag.name : 'component'}`];
    if (tag.props.border) classes.push('ck-border');
    if (['success', 'danger', 'error', 'warning', 'secondary', 'tertiary'].includes(prop('color'))) classes.push(`ck-${prop('color')}`);
    if (['xs','sm','lg','xl','2xl'].includes(prop('size'))) classes.push(`ck-size-${prop('size')}`);
    if (['md','base'].includes(prop('size'))) classes.push('ck-size-md');
    if (['bold','semibold','medium'].includes(prop('weight'))) classes.push('ck-bold');
    if (tag.props.align === 'center') classes.push('ck-center');
    if (['start','end','stretch'].includes(prop('align'))) classes.push(`ck-align-${prop('align')}`);
    if (prop('flex') === 'none' || prop('flex') === '0') classes.push('ck-flex-none');
    if (prop('grow') === '1' || tag.props.grow === true || prop('flex') === '1') classes.push('ck-grow');
    if (['surface-secondary','secondary','muted'].includes(prop('background'))) classes.push('ck-surface');
    for (const name of ['padding', 'gap', 'columns']) {
      const value = prop(name) ? Number(prop(name)) : NaN;
      if (Number.isInteger(value) && value >= 0 && value <= 6) classes.push(`ck-${name === 'columns' ? 'grid' : name}-${value}`);
    }
    const key = prefix + placeholders.size + 'END';
    if (isMediaTag(tag.name)) {
      const escape = (value:string) => value.replace(/[&<>"']/g,char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
      const href = uiUrl(prop('src') || prop('url'));
      const label = escape(prop('alt') || prop('label') || prop('title') || '图片未保存');
      const remaining = content.replace(/^[\s\S]*?（原图读取受限时请在原对话查看）/,'').trim();
      const notes = remaining ? `<div class="ck-media-note">${fragment(remaining)}</div>` : '';
      placeholders.set(key, `<div class="ck-media" data-ck-image-url="${escape(prop('src') || prop('url'))}" data-ck-image-alt="${escape(prop('alt') || prop('label'))}"><span>${href ? `<a href="${escape(href)}">${label}</a>` : label}</span>${notes}</div>`);
      return `\n\n${key}\n\n`;
    }
    if (['entity','a','link','span','strong','b','em','i'].includes(tag.name)) {
      const inline = fragment(content).replace(/^<p>([\s\S]*)<\/p>$/,'$1');
      const name = ['strong','b'].includes(tag.name) ? 'strong' : ['em','i'].includes(tag.name) ? 'em' : 'span';
      placeholders.set(key, `<${name} class="ck-inline">${inline}</${name}>`);
      return key;
    }
    const chart = tag.name === 'chart' ? staticChart(tag.props) : undefined;
    const vector = tag.svgSource ? staticSvg(tag.svgSource,readUiTag) : tag.name === 'icon' && ['monitor','computer','desktop','pc','laptop'].includes(prop('name')) ? monitorSvg : '';
    const escapeHtml = (text:string) => text.replace(/[&<>"']/g,char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
    const chartHtml = chart ? `<figure class="ck-chart">${chart.notes.map(note => `<p>${escapeHtml(note)}</p>`).join('')}<div class="ck-chart-scroll">${chart.svg}</div>${chart.footer ? `<figcaption>${escapeHtml(chart.footer)}</figcaption>` : ''}</figure><p class="ck-chart-hint">左右滑动查看图表</p><details class="ck-chart-data"><summary>查看图表数据</summary>${fragment(content)}</details>` : '';
    const bg=uiPaint(prop('background'));const ink=uiPaint(prop('color'));
    const paint = `${bg ? ` data-ck-ui-bg="${bg}"` : ''}${ink ? ` data-ck-ui-ink="${ink}"` : ''}`;
    if (isSourceTag(tag.name)) classes.push('ck-source');
    if (/^(citation|citations|citationgroup|sourcechip)$/.test(tag.name)) classes.push('ck-citation');
    placeholders.set(key, `<div class="${classes.join(' ')}"${paint}>${chartHtml || vector || fragment(content)}</div>`);
    return `\n\n${key}\n\n`;
  };
  return fragment(convertUiMarkup(source, new Set(), decorate));
}
