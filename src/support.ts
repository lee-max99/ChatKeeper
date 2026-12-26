import css from './support.css?raw';

const heart = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20.5 3.7 12A5.45 5.45 0 0 1 12 5a5.45 5.45 0 0 1 8.3 7Z"/></svg>';
const closeIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';
const backIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m11 6-6 6 6 6M5 12h14"/></svg>';

// Keep the invitation inside the initiating panel. Never block the chat page.
export function showSupport(container: HTMLElement, direct = false) {
  if (!container.isConnected || container.querySelector('ck-support')) return;
  const host = document.createElement('ck-support');
  const root = host.attachShadow({mode:'closed'});
  const style = document.createElement('style');
  style.textContent = css;
  const card = document.createElement('section');
  card.setAttribute('role','dialog');
  card.setAttribute('aria-labelledby','support-title');
  card.tabIndex = -1;
  root.append(style,card);
  const previous = (container.getRootNode() as Document | ShadowRoot).activeElement;
  const siblings = Array.from(container.children).filter((el): el is HTMLElement =>
    el instanceof HTMLElement && !el.inert && el.matches('main,header,footer,nav,.summary'));
  for (const el of siblings) el.inert = true;
  container.append(host);
  function close() {
    host.remove();
    for (const el of siblings) el.inert = false;
    if (previous instanceof HTMLElement && container.contains(previous)) previous.focus({preventScroll:true});
  }
  function tip() {
    host.setAttribute('data-direct','');
    card.className = 'tip';
    card.innerHTML = `<button class="exit" aria-label="返回">${backIcon}</button>
      <h2 id="support-title">微信赞赏</h2>
      <div class="frame"><div class="crop"><img alt="微信赞赏码"></div></div>
      <p>${heart}感谢你支持 ChatKeeper</p>`;
    const img = card.querySelector('img')!;
    const failed = () => { card.querySelector('.frame')!.textContent='暂时无法显示赞赏码'; };
    img.onerror = failed;
    if (location.protocol === 'chrome-extension:') img.src = chrome.runtime.getURL('wechat-tip.jpg');
    else void chrome.runtime.sendMessage({type:'CK_SUPPORT_IMAGE'}).then(result => {
      if (result?.image) img.src = result.image;
      else failed();
    }).catch(failed);
    card.focus({preventScroll:true});
  }
  host.addEventListener('click', close);
  card.onclick = event => {
    event.stopPropagation();
    const button = (event.target as Element).closest('button');
    if (!button) return;
    if (button.className === 'agree') return tip();
    if (button.className === 'mute') void chrome.runtime.sendMessage({type:'CK_SUPPORT_MUTE'}).catch(() => {});
    close();
  };
  card.onkeydown = event => {
    if (event.key === 'Escape') {
      event.preventDefault();event.stopPropagation();close();
    } else if (event.key === 'Tab') {
      const buttons = [...card.querySelectorAll('button')];
      const i = buttons.indexOf(root.activeElement as HTMLButtonElement);
      event.preventDefault();
      buttons[i < 0 ? (event.shiftKey ? buttons.length-1 : 0) :
        (i + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length].focus();
    }
  };
  if (direct) return tip();
  card.innerHTML = `<button class="exit" aria-label="关闭">${closeIcon}</button>
    <div class="seal">${heart}</div><h2 id="support-title">愿意赞助 ChatKeeper 吗？</h2>
    <p>你的支持会帮助我继续改进插件。</p>
    <div class="actions"><button>下次再说</button><button class="agree">愿意赞助</button></div>
    <button class="mute">不再提醒</button>`;
  card.focus({preventScroll:true});
}

export function exportCompleted(container: HTMLElement, current: () => boolean, blob?: string) {
  // Auxiliary UI must never change the result of a successful download.
  void (async () => {
    const reply = await chrome.runtime.sendMessage({type:'CK_SUPPORT_SUCCESS',blob});
    if (!reply?.invite) return;
    await new Promise(resolve => setTimeout(resolve, 600));
    if (!document.hidden && current() && container.getClientRects().length) showSupport(container);
  })().catch(() => {});
}
