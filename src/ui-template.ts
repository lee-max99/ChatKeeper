import { uiData, uiEscape, uiScalar } from './ui-data';
import { readUiTag } from './ui-markup';
import { uiExpression, type UiBindings } from './ui-expression';

type Range = readonly [number, number];
interface Control {start:number;end:number;kind:string;expression:string;}
const fallback = '【动态模板无法静态还原，请在原对话查看】';

// Template boundaries are balanced; newlines and quoted braces remain data.
function braced(source: string, start: number): number | undefined {
  let depth = 0;let quote = '';
  const body=source.slice(start+1,start+12).trimStart().startsWith('@body');
  let operand=true;let word='';const parens:boolean[]=[];
  for (let pos = start;pos < source.length;pos++) {
    const char = source[pos];
    if (quote) {if (char === '\\') pos++;else if (char === quote) {quote = '';operand=false;}continue;}
    if(body && char==='/' && source[pos+1]==='*'){const end=source.indexOf('*/',pos+2);if(end<0)return;pos=end+1;continue;}
    if(body && char==='/' && source[pos+1]==='/'){const end=source.indexOf('\n',pos+2);if(end<0)return;pos=end;continue;}
    if(body && char==='/' && operand){
      let bracket=false;let closed=false;
      for(pos++;pos<source.length;pos++){const c=source[pos];if(c==='\\'){pos++;continue;}if(c==='[')bracket=true;else if(c===']')bracket=false;else if(c==='/'&&!bracket){closed=true;break;}}
      if(!closed)return;operand=false;continue;
    }
    if(body && /[A-Za-z_$]/.test(char)){const token=source.slice(pos).match(/^[\w$]+/)![0];word=token;pos+=token.length-1;operand=/^(return|throw|case|typeof|void|delete|new|yield|await|in|instanceof|else|do)$/.test(token);continue;}
    if(body && /\d/.test(char)){const token=source.slice(pos).match(/^[\d.eExXa-fA-F]+/)![0];pos+=token.length-1;operand=false;continue;}
    if(body && char==='('){parens.push(/^(if|while|for|with|switch|catch)$/.test(word));word='';operand=true;continue;}
    if(body && char===')'){operand=parens.pop()||false;word='';continue;}
    if ('"\'`'.includes(char)) quote = char;
    else if (char === '{') {depth++;operand=true;word='';}
    else if (char === '}') {if(--depth===0)return pos+1;operand=true;word='';}
    else if(body && !/\s/.test(char)){operand=char!==']';word='';}
  }
}
export function expandUiTemplates(source: string, protectedRanges: (text: string) => Range[], warnings: Set<string>): string {
  const ranges = protectedRanges(source);const codeAt = (pos:number) => ranges.some(([a,b]) => a <= pos && pos < b);
  const controls: Control[] = [];const attributes: Range[] = [];
  for (let pos = 0;pos < source.length;pos++) {
    if (codeAt(pos)) continue;
    if (source[pos] === '<') {const tag = readUiTag(source,pos);if (tag) attributes.push([pos,tag.end]);}
    if (source[pos] !== '{') continue;
    const end = braced(source,pos);if (!end) {if(source.slice(pos+1,pos+12).trimStart().startsWith('@body')){controls.push({start:pos,end:source.length,kind:'@body',expression:''});break;}continue;}
    const token = source.slice(pos + 1,end - 1).trim();const match = token.match(/^(#each|#if|:else|\/each|\/if|@const|@body)(?:\s+([\s\S]*))?$/);
    if (match) controls.push({start:pos,end,kind:match[1],expression:match[2] || ''});
    pos = end - 1;
  }
  const pairs = new Map<Control,{close:Control;alternate?:Control;unsupported:boolean}>();
  const dynamicBody=controls.some(token=>token.kind==='@body');
  const stack: {open:Control;alternate?:Control;unsupported:boolean}[] = [];
  for (const token of controls) {
    if (token.kind.startsWith('#')) stack.push({open:token,unsupported:false});
    else if (token.kind === ':else') {const top = stack.at(-1);if (top) {if (top.alternate || token.expression) top.unsupported = true;top.alternate = token;}}
    else if (token.kind.startsWith('/')) {const top = stack.at(-1);if (top?.open.kind.slice(1) === token.kind.slice(1)) {stack.pop();pairs.set(top.open,{close:token,alternate:top.alternate,unsupported:top.unsupported});}else stack.length = 0;}
  }
  const inAttribute = (pos:number) => attributes.some(([a,b]) => a <= pos && pos < b);
  let work = 50_000;
  let remaining = 2_000_000;
  let rootLimited = false;
  const exhausted = Symbol('template expansion budget');
  // Charge each generated fragment once, including nested/sibling blocks.
  // A failed block rolls back its own budget so surrounding prose survives.
  const take = (text:string,generated:boolean) => {
    if (generated) {if (text.length > remaining) throw exhausted;remaining -= text.length;}
    return text;
  };
  const interpolate = (start:number,end:number,bindings:UiBindings,generated:boolean) => {
    let result = '';let from = start;let notice = '';
    for (let pos = start;pos < end;pos++) {
      if (source[pos] !== '{' || codeAt(pos)) continue;
      const close = braced(source,pos);if (!close || close > end) continue;
      if (!dynamicBody && !bindings.size && !inAttribute(pos)) {pos = close - 1;continue;}
      if (!generated && (remaining === 0 || --work < 0)) {
        if (!rootLimited) {notice = fallback;rootLimited = true;}
        result += source.slice(from,pos) + (inAttribute(pos) ? '{null}' : '');from = close;pos = close - 1;continue;
      }
      const value = uiExpression(source.slice(pos + 1,close - 1),bindings);
      if (value.ok) {
        const text = inAttribute(pos) ? `{${JSON.stringify(value.value)}}` : uiScalar(value.value) ? uiEscape(value.value) : value.value === null ? '' : uiData(value.value);
        result += take(source.slice(from,pos),generated);
        try {result += take(text,true);}
        catch (error) {
          if (error !== exhausted || generated) throw error;
          remaining = 0;if (!rootLimited) {notice = fallback;rootLimited = true;}
          if (inAttribute(pos)) result += '{null}';
        }
        from = close;
      } else if(dynamicBody && /^[\w$(]/.test(source.slice(pos+1,close-1).trim())) {
        result += take(source.slice(from,pos),generated)+take(inAttribute(pos)?'{null}':'—',generated);from=close;
      }
      pos = close - 1;
    }
    if (notice) warnings.add('交互组件已保存为静态内容；动态行为请在原对话使用。');
    return result + notice + take(source.slice(from,end),generated);
  };
  function render(start:number,end:number,bindings:UiBindings,depth:number): string {
    if (depth > 12 || --work < 0) return take(fallback,depth > 0);
    const local = new Map(bindings);bindings = local;
    let result = '';let from = start;
    for (const token of controls) {
      if (token.start < from || token.start >= end) continue;
      if(token.kind==='@body'){result+=interpolate(from,token.start,bindings,depth>0);from=token.end;continue;}
      if (token.kind === '@const') {
        result += interpolate(from,token.start,bindings,depth > 0);
        const spec = token.expression.match(/^([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+)$/);
        const value = spec && --work >= 0 ? uiExpression(spec[2],bindings) : {ok:false as const};
        if (spec && !['__proto__','prototype','constructor','Math'].includes(spec[1]) && value.ok) local.set(spec[1],value.value);
        else {if (spec) local.delete(spec[1]);result += take(fallback,depth > 0);warnings.add('交互组件已保存为静态内容；动态行为请在原对话使用。');}
        from = token.end;continue;
      }
      if (!token.kind.startsWith('#')) continue;
      const pair = pairs.get(token);if (!pair || pair.close.end > end) continue;
      result += interpolate(from,token.start,bindings,depth > 0);
      const before = remaining;
      let output: string | undefined;const bodyEnd = pair.alternate?.start ?? pair.close.start;
      try {
        if (!pair.unsupported && token.kind === '#each') {
          const spec = token.expression.match(/^([\s\S]+)\s+as\s+([A-Za-z_$][\w$]*)(?:\s*,\s*([A-Za-z_$][\w$]*))?$/);
          const input = spec ? uiExpression(spec[1],bindings) : {ok:false as const};
          const items = input.ok ? input.value : undefined;
          if (spec && spec[2] !== spec[3] && !['__proto__','prototype','constructor'].includes(spec[2]) && Array.isArray(items) && items.length <= 256) {
            output = '';
            for (let i = 0;i < items.length;i++) {
              if (--work < 0) throw exhausted;
              const scope = new Map(bindings);scope.set(spec[2],items[i]);if (spec[3]) scope.set(spec[3],i);
              output += render(token.end,bodyEnd,scope,depth + 1) + take('\n',true);
            }
            if (!items.length && pair.alternate) output = render(pair.alternate.end,pair.close.start,bindings,depth + 1);
          }
        } else if (!pair.unsupported && token.kind === '#if') {
          const condition = uiExpression(token.expression,bindings);
          if (condition.ok) output = condition.value ? render(token.end,bodyEnd,bindings,depth + 1) : pair.alternate ? render(pair.alternate.end,pair.close.start,bindings,depth + 1) : '';
        }
        output ??= take(fallback,depth > 0);
      } catch (error) {
        if (error !== exhausted) throw error;
        remaining = before;output = take(fallback,depth > 0);
      }
      warnings.add('交互组件已保存为静态内容；动态行为请在原对话使用。');
      result += output;from = pair.close.end;
    }
    return result + interpolate(from,end,bindings,depth > 0);
  }
  return render(0,source.length,new Map(),0);
}
