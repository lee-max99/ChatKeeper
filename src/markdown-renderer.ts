import MarkdownIt from 'markdown-it';
import katex from 'katex';
import {mathSpan} from './math-span';

const markdown = new MarkdownIt({ html: false, linkify: false, typographer: false });
markdown.inline.ruler.before('escape', 'chatkeeper_math', (state, silent) => {
  const span = mathSpan(state.src, state.pos);
  if (!span) return false;
  if (!silent) {
    const token = state.push('chatkeeper_math', '', 0);
    token.content = span.content;
    token.meta = { display: span.display };
  }
  state.pos = span.end;
  return true;
});
markdown.renderer.rules.chatkeeper_math = (tokens, index) => katex.renderToString(tokens[index].content, {
  output: 'mathml', displayMode: Boolean(tokens[index].meta?.display), throwOnError: false,
  trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 20,
});

export function markdownToHtml(source: string): string { return markdown.render(source); }
