import { readUiLiteral } from './ui-literal';

export type UiBindings = ReadonlyMap<string, unknown>;
const forbidden = new Set(['__proto__','prototype','constructor']);
const primitive = (value: unknown) => value === null || ['string','boolean','number'].includes(typeof value);
const math: Record<string,{arity:number;run:(...args:number[]) => number}> = {
  sin:{arity:1,run:Math.sin},cos:{arity:1,run:Math.cos},tan:{arity:1,run:Math.tan},
  abs:{arity:1,run:Math.abs},sqrt:{arity:1,run:Math.sqrt},round:{arity:1,run:Math.round},
  floor:{arity:1,run:Math.floor},ceil:{arity:1,run:Math.ceil},pow:{arity:2,run:Math.pow},
  min:{arity:-1,run:Math.min},max:{arity:-1,run:Math.max},
};

// Count repeated aliases again: serialization expands them again too. Stop
// before a compact expression can create an enormous JSON/Markdown fragment.
function boundedData(value:unknown): unknown {
  let nodes = 4096;let size = 16_384;
  const visit = (item:unknown,depth:number) => {
    if (--nodes < 0 || depth > 32) throw new Error();
    size -= typeof item === 'string' ? item.length + 2 : 8;
    if (size < 0) throw new Error();
    if (primitive(item)) {if (typeof item === 'number' && !Number.isFinite(item)) throw new Error();return;}
    if (!item || typeof item !== 'object') throw new Error();
    for (const [key,child] of Object.entries(item)) {size -= key.length;visit(child,depth + 1);}
  };
  visit(value,0);return value;
}

// Interpret data, never source JavaScript. Only the numeric operations above
// and primitive-array joining have call syntax; no source function is invoked.
export function uiExpression(source: string, bindings: UiBindings, nesting = 0): {ok:true;value:unknown} | {ok:false} {
  try {
    if (source.length > 4096 || nesting > 12) throw new Error();
    const literal = readUiLiteral(source);if (literal !== undefined) return {ok:true,value:boundedData(literal)};
    const tokens: string[] = [];
    const lexer = /\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[A-Za-z_$][\w$]*|===|!==|==|!=|<=|>=|&&|\|\||\+\+|--|[.\[\](),!+\-*/%<>?:])/y;
    let offset = 0;
    while (source.slice(offset).trim()) {
      lexer.lastIndex = offset;const token = lexer.exec(source);if (!token || tokens.length > 256) throw new Error();
      tokens.push(token[1]);offset = lexer.lastIndex;
    }
    let pos = 0;
    const precedence: Record<string,number> = {'||':1,'&&':2,'==':3,'!=':3,'===':3,'!==':3,'<':4,'>':4,'<=':4,'>=':4,'+':5,'-':5,'*':6,'/':6,'%':6};
    const expect = (value: string) => {if (tokens[pos++] !== value) throw new Error();};
    const bounded = (value:unknown) => {
      if (typeof value === 'number' && !Number.isFinite(value) || typeof value === 'string' && value.length > 8192) throw new Error();
      return value;
    };
    function template(token:string): string {
      let result = '';
      for (let i = 1;i < token.length - 1;i++) {
        if (token[i] === '\\') {
          const escaped = token[++i];
          if (!['\\','`','$','n','r','t'].includes(escaped)) throw new Error();
          result += ({n:'\n',r:'\r',t:'\t'} as Record<string,string>)[escaped] ?? escaped;
        } else if (token[i] === '$' && token[i + 1] === '{') {
          let end = i + 2;let quote = '';let depth = 1;
          for (;end < token.length - 1;end++) {
            const char = token[end];
            if (quote) {if (char === '\\') end++;else if (char === quote) quote = '';}
            else if ('"\''.includes(char)) quote = char;
            else if (char === '{') depth++;
            else if (char === '}' && --depth === 0) break;
          }
          if (depth) throw new Error();
          const part = uiExpression(token.slice(i + 2,end),bindings,nesting + 1);
          if (!part.ok || !primitive(part.value)) throw new Error();
          result += String(part.value);i = end;
        } else result += token[i];
        bounded(result);
      }
      return result;
    }
    function atom(depth: number): unknown {
      if (depth > 32) throw new Error();
      const token = tokens[pos++];let value: unknown;
      if (['!','-','+'].includes(token)) {
        const next = atom(depth + 1);
        if (token === '!') value = !next;
        else if (typeof next === 'number') value = token === '-' ? -next : next;
        else throw new Error();
      } else if (token === '(') {value = expression(0,depth + 1);expect(')');}
      else if (token === '[') {
        const items:unknown[] = [];
        while (tokens[pos] !== ']') {
          if (items.length >= 256) throw new Error();
          items.push(expression(0,depth + 1));
          if (tokens[pos] === ']') break;
          expect(',');
        }
        expect(']');value = items;
      } else if (token === 'Math') {
        expect('.');const name = tokens[pos++];
        if (name === 'PI' || name === 'E') value = name === 'PI' ? Math.PI : Math.E;
        else {
          const operation = Object.hasOwn(math,name) ? math[name] : undefined;
          if (!operation) throw new Error();
          expect('(');const args:number[] = [];
          while (tokens[pos] !== ')') {
            const arg = expression(0,depth + 1);
            if (args.length >= 32 || typeof arg !== 'number' || !Number.isFinite(arg)) throw new Error();
            args.push(arg);if (tokens[pos] === ')') break;expect(',');
          }
          expect(')');
          if (operation.arity < 0 ? !args.length : args.length !== operation.arity) throw new Error();
          value = operation.run(...args);
        }
      } else if (token?.startsWith('`')) value = template(token);
      else if (bindings.has(token) && !forbidden.has(token)) value = bindings.get(token);
      else {value = readUiLiteral(token || '');if (value === undefined) throw new Error();}
      while (tokens[pos] === '.' || tokens[pos] === '[') {
        let key: unknown;
        if (tokens[pos++] === '.') key = tokens[pos++];
        else {key = expression(0,depth + 1);expect(']');}
        if (!['string','number'].includes(typeof key) || forbidden.has(String(key)) || value === null || value === undefined) throw new Error();
        if (key === 'join' && Array.isArray(value) && tokens[pos] === '(') {
          expect('(');const separator = tokens[pos] === ')' ? ',' : expression(0,depth + 1);expect(')');
          if (typeof separator !== 'string' || separator.length > 32 || value.length > 256 || value.some(item => !primitive(item))) throw new Error();
          value = value.join(separator);
        } else if (typeof value === 'string' && key === 'length') value = value.length;
        else if (typeof value === 'object' && Object.hasOwn(value,String(key))) value = (value as Record<string,unknown>)[String(key)];
        else throw new Error();
      }
      return bounded(value);
    }
    function expression(min: number, depth: number): unknown {
      if (depth > 32) throw new Error();
      let left = atom(depth + 1);
      while ((precedence[tokens[pos]] || 0) > min) {
        const op = tokens[pos++];const right = expression(precedence[op],depth + 1);
        if (!primitive(left) || !primitive(right)) throw new Error();
        if (op === '===' || op === '==') left = op === '===' ? left === right : left == right;
        else if (op === '!==' || op === '!=') left = op === '!==' ? left !== right : left != right;
        else if (op === '&&') left = left && right;
        else if (op === '||') left = left || right;
        else if (typeof left === 'number' && typeof right === 'number') left = op === '+' ? left + right : op === '-' ? left - right : op === '*' ? left * right : op === '/' ? left / right : op === '%' ? left % right : op === '<' ? left < right : op === '>' ? left > right : op === '<=' ? left <= right : left >= right;
        else if (op === '+' && (typeof left === 'string' || typeof right === 'string')) left = String(left) + String(right);
        else throw new Error();
        bounded(left);
      }
      if (min === 0 && tokens[pos] === '?') {pos++;const yes = expression(0,depth + 1);expect(':');const no = expression(0,depth + 1);left = left ? yes : no;}
      return left;
    }
    const value = expression(0,0);if (pos !== tokens.length) throw new Error();
    return {ok:true,value:boundedData(value)};
  } catch {return {ok:false};}
}
