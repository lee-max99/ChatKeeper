import { jumpToQuestion, type OutlineEntry } from './question-outline';

// Move continuously between document checks. Read the live position on each
// frame so ChatGPT's scroll anchoring can prepend history without a snap back.
function glide(container:HTMLElement,direction:number,current:() => boolean,duration:number):Promise<void> {
  return new Promise(resolve => {
    let frame = 0;let previous: number | undefined;
    const finish = () => {cancelAnimationFrame(frame);clearTimeout(timer);resolve();};
    const timer = setTimeout(finish,duration);
    const tick = (now:number) => {
      if (!current() || !container.isConnected) {finish();return;}
      const elapsed = previous === undefined ? 16 : Math.max(0,Math.min(32,now - previous));previous = now;
      if (!elapsed) {frame = requestAnimationFrame(tick);return;}
      const top = container.scrollTop;const max = container.scrollHeight - container.clientHeight;
      const next = Math.max(0,Math.min(max,top + direction * Math.max(200,container.clientHeight * 1.4) * elapsed / 1000));
      if (next === top) {finish();return;}
      container.scrollTo({top:next,behavior:'instant'});
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  });
}

export type QuestionPosition = { offset: number; height: number };

export function chatScroller(initial: OutlineEntry[]) {
  const doc = document;
  const origins = [initial.find(item => item.target?.isConnected)?.target, doc.querySelector<HTMLElement>('main article, main [data-message-id], main [data-turn], main [data-testid^="conversation-turn-"], main [role="region"]'),
    doc.querySelector<HTMLElement>('main, [role="main"]')];
  let container: HTMLElement | undefined;
  for (const origin of origins) {
    for (let node = origin; node; node = node.parentElement) {
      if (node.scrollHeight > node.clientHeight && /auto|scroll/.test(getComputedStyle(node).overflowY)) { container = node; break; }
    }
    if (container) break;
  }
  container ??= doc.scrollingElement as HTMLElement | undefined;
  return container;
}

// Store only coordinates, never detached elements or message bodies.
export function rememberPositions(items: OutlineEntry[], positions: Map<string, QuestionPosition>) {
  const mounted = items.filter(item => item.identity && item.target?.isConnected);
  if (!mounted.length) return;
  const scroller = chatScroller(mounted);
  if (!scroller || scroller.scrollHeight <= scroller.clientHeight) return;
  const origin = scroller === document.scrollingElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop;
  const height = scroller.scrollHeight;
  const top = scroller.scrollTop;
  for (const item of mounted) {
    const rect = item.target!.getBoundingClientRect();
    if (rect.height > 0) positions.set(item.identity, { offset: top + rect.top - origin, height });
  }
}

// Page scrolling asks ChatGPT itself to mount history; saved API data is not a page node.
export async function navigateQuestion(entry: OutlineEntry, read: () => OutlineEntry[], current: () => boolean,
  progress: (text: string) => void, memory?: QuestionPosition): Promise<'found' | 'cancelled' | 'unavailable'> {
  const same = (item: OutlineEntry) => entry.identity ? item.identity === entry.identity : item.element === entry.element && item.target === entry.target;
  let initial = read(); const target = initial.find(same);
  if (!current()) return 'cancelled';
  if (target && jumpToQuestion(target)) return 'found';
  if (!target) return 'unavailable';
  const loadDirection = (items: OutlineEntry[]): number => {
    const index = items.findIndex(same);
    const mounted = items.flatMap((item, offset) => item.target?.isConnected ? [offset] : []);
    if (index < 0) return 0;
    // Without an anchor only the endpoints have an unambiguous direction.
    if (!mounted.length) return items.length < 2 ? 0 : index === 0 ? -1 : index === items.length - 1 ? 1 : 0;
    if (index < mounted[0]) return -1;
    if (index > mounted[mounted.length - 1]) return 1;
    // A missing match inside the loaded range is not evidence of unloaded history above it.
    return 0;
  };
  let direction = loadDirection(initial);
  if (!direction && (!memory || initial.some(item=>item.target?.isConnected))) return 'unavailable';
  const container = chatScroller(initial);
  if (!container || container.scrollHeight <= container.clientHeight) return 'unavailable';
  const originalTop = container.scrollTop; const deadline = Date.now() + 60_000;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let lastState = '';
  let first = true;
  let lastProgress = Date.now();
  let seekPending = true;
  progress('正在加载并定位提问…滚动聊天页可停止。');
  if (memory && memory.height > 0) {
    const height = container.scrollHeight;
    const distanceFromEnd = memory.height - memory.offset;
    const estimate = distanceFromEnd < Math.min(memory.height / 2, container.clientHeight * 2)
      ? height - distanceFromEnd : memory.offset * height / memory.height;
    const top = Math.max(0, Math.min(height - container.clientHeight, estimate - 80));
    if (!direction || (top - originalTop) * direction > 0) {
      container.scrollTo({top, behavior: 'instant'});
      first = false;
      seekPending = false;
      await new Promise<void>(resolve => setTimeout(resolve, 350));
    }
  }
  while (current() && container.isConnected && Date.now() < deadline) {
    if (!first) initial = read();
    if(!current()||Date.now()>=deadline)break;
    first = false;const index = initial.findIndex(same);
    if (index < 0) break;
    if (jumpToQuestion(initial[index])) return 'found';
    direction = loadDirection(initial);
    if (!direction) {
      if (!memory || Date.now() - lastProgress >= 5000) break;
      await new Promise<void>(resolve => setTimeout(resolve, 350));
      continue;
    }
    const mounted = initial.flatMap((item, offset) => item.target?.isConnected ? [offset] : []);
    const top = container.scrollTop; const max = container.scrollHeight - container.clientHeight;
    const state = `${top}:${max}:${mounted.join(',')}`;
    const boundary = (direction < 0 && top <= 1) || (direction > 0 && top >= max - 1);
    if (state !== lastState) lastProgress = Date.now();
    if (Date.now() - lastProgress >= 5000) break;
    lastState = state;
    // A coarse seek is only a hint. Never treat the estimated position as a match.
    const viewport = container.clientHeight;
    if (seekPending && !boundary && viewport > 0 && (max > viewport * 6 || !mounted.length)) {
      seekPending = false;
      const edge = direction < 0 ? index < 3 : index >= initial.length - 3;
      const estimate = edge ? (direction < 0 ? 0 : max) : max * index / (initial.length - 1);
      const gap = !mounted.length ? 0 : direction < 0 ? mounted[0] - index : index - mounted[mounted.length - 1];
      if ((edge || gap >= 5) && (estimate - top) * direction > (mounted.length ? viewport * 3 : 0)) {
        container.scrollTo({top: estimate, behavior: 'instant'});
        await new Promise<void>(resolve => setTimeout(resolve, 450));
        continue;
      }
    }
    if (boundary) {
      await new Promise<void>(resolve => setTimeout(resolve,Math.min(350,Math.max(0,deadline - Date.now()))));
    } else if (reducedMotion) {
      // Respect reduced motion while retaining overlapping windows for loading.
      container.scrollTo({top:Math.max(0,Math.min(max,top + direction * Math.max(100,container.clientHeight * .7))),behavior:'instant'});
      await new Promise<void>(resolve => setTimeout(resolve,Math.min(500,Math.max(0,deadline - Date.now()))));
    } else {
      await glide(container,direction,current,Math.min(350,Math.max(0,deadline - Date.now())));
    }
  }
  if (!current()) return 'cancelled';
  if (container.isConnected) container.scrollTo({ top: originalTop, behavior: 'instant' });
  return 'unavailable';
}
