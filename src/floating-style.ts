export const floatingStyle = `
:host{all:initial;position:fixed;z-index:2147483000;display:block;font:13px/1.5 "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);color-scheme:light;--ink:#172334;--accent:#086be5;--muted:#617287;--hover:#edf4fb;--sel:#dfedff;--border:#a6bbd44f;--panel:#ffffffed;--solid:white;--on:white;--shadow:0 16px 38px #33568420,0 2px 6px #2444630a}
:host-context(.dark),:host-context([data-theme=dark]){color-scheme:dark;--ink:#f1f6fd;--accent:#72b5ff;--muted:#adbfd5;--hover:#2b3c52;--sel:#24466b;--panel:#182436f5;--solid:#1e2d41;--on:#10213a;--shadow:0 16px 38px #0004}
:host([hidden]),[hidden]{display:none!important}*{box-sizing:border-box}button,input,select{font:inherit;color:inherit}button{cursor:pointer;background:none;border:0;padding:0;transition:background .15s}button:disabled{opacity:.55;cursor:default}:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}svg{display:block;width:17px;height:17px}
#launcher,#panel{border:1px solid var(--border);background:var(--panel);backdrop-filter:blur(22px);box-shadow:var(--shadow)}
#launcher{width:36px;height:36px;border-radius:13px;color:var(--accent);display:grid;place-items:center;touch-action:none;box-shadow:0 4px 16px #33568422}#launcher svg{width:20px;height:20px}
#panel{width:290px;max-width:calc(100vw - 24px);max-height:calc(100vh - 24px);display:flex;flex-direction:column;border-radius:23px;overflow:hidden}
#panel:has(ck-support){position:relative;min-height:min(308px,calc(100vh - 24px))}
#drag-handle{padding:13px 11px 9px 17px;display:flex;align-items:center;gap:2px;cursor:grab;touch-action:none;user-select:none}#drag-handle:active{cursor:grabbing}
#title{margin:0 auto 0 0;font-size:15px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#minimize,#select-mode{display:flex;align-items:center;justify-content:center;flex:none;width:29px;height:29px;border-radius:10px;color:var(--muted);font-size:0}
#select-mode::before{content:"";width:17px;height:17px;background:currentColor;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9 5H4v15h15V12M10 10l3 3 8-9'/%3E%3C/svg%3E") center/contain no-repeat}
#select-mode[aria-pressed=true]{background:var(--sel);color:var(--accent)}
.summary{padding:0 13px 8px;flex:none}.search-row{position:relative}.search-row svg{position:absolute;left:11px;top:10px;width:15px;height:15px;color:var(--muted);pointer-events:none}
#question-search{width:100%;height:35px;padding:0 10px 0 33px;border:0;border-radius:13px;background:var(--hover)}#question-search::placeholder{color:var(--muted)}
.outline{min-height:0;max-height:360px;overflow-y:auto;overscroll-behavior:contain;padding:0 8px 9px;scrollbar-width:thin;scrollbar-color:var(--border) transparent}
#questions.long-list li{content-visibility:auto;contain-intrinsic-block-size:auto 32px}
#questions{margin:0;padding:0;list-style:none}#questions li{display:grid;grid-template-columns:minmax(0,1fr);align-items:center;border-radius:13px}
.question-button{display:flex;align-items:center;gap:9px;padding:0 10px;height:32px;min-width:0;border-radius:13px;text-align:left}
#launcher:hover,#drag-handle button:hover,#questions button:hover{background:var(--hover)}
#questions button[aria-current="location"],.selecting #questions li:has(input:checked){background:var(--sel);color:var(--accent);font-weight:600}
.number{flex:none;color:var(--muted);font:12px Consolas,monospace}button[aria-current] .number{color:inherit}.question-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1}
#empty,#search-empty{padding:6px 10px;font-size:12px;color:var(--muted)}#empty p{margin:0 0 7px}
.downloads{flex:none;display:flex;align-items:center;gap:9px;flex-wrap:wrap;padding:13px 14px;border-top:1px solid var(--border)}
#download-format{width:105px;padding:0 7px;height:37px;border:1px solid var(--border);border-radius:13px;font-size:12px;background:var(--solid);cursor:pointer}
#download{flex:1;min-height:37px;border-radius:22px;background:var(--accent);color:var(--on);font-weight:600;font-size:12px}#download:hover{filter:brightness(1.08)}
.download-status{width:100%;display:flex;gap:8px;justify-content:space-between;line-height:1.65;font-size:11px;color:var(--muted)}#download-status{overflow-wrap:anywhere}#download-status.error{color:#d95353}
#download-retry,#download-cancel,#read-outline,#selection-tools button{white-space:nowrap;color:var(--accent)}
#selection-tools{display:flex;flex-wrap:wrap;align-items:center;gap:5px;justify-content:space-between;margin-top:9px;color:var(--muted);font-size:12px}#selection-tools>div{display:flex;gap:12px}
#selection-range{width:100%}#selection-range summary{cursor:pointer;width:max-content}.range-row{display:flex;align-items:center;gap:7px;margin-top:6px}.range-row input{width:70px;min-width:0;padding:5px 7px;border:1px solid var(--border);border-radius:8px;background:var(--solid)}
.selecting #questions li{grid-template-columns:24px minmax(0,1fr) 28px}.selecting #questions input{width:14px;height:14px;margin:0 0 0 9px;accent-color:var(--accent)}.selecting #questions .question-button{background:none;color:inherit}.selecting:not(:has(#selection-range[open])) .number{display:none}
.question-jump{padding:5px;color:var(--muted);border-radius:9px}.question-status{position:absolute;width:1px;height:1px;clip-path:inset(50%);overflow:hidden;white-space:nowrap}
#questions .question-button[data-unmounted]:not(:hover,:focus-visible,[aria-current],[aria-busy=true]){color:var(--muted)}
#questions .question-button[aria-current=location]{background:var(--sel);color:var(--ink);font-weight:650}
#questions .question-button[aria-busy=true]{color:var(--accent)}
.question-button[data-retry]::after{content:"↻";color:var(--muted);font-size:16px}
.nav-spinner{display:none;flex:0 0 11px;height:11px;border:1.5px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:nav-spin .8s linear infinite}button[aria-busy=true] .nav-spinner{display:block}@keyframes nav-spin{to{transform:rotate(360deg)}}#download::before{content:"";display:inline-block;vertical-align:-3px;margin-right:6px;width:15px;height:15px;background:currentColor;mask:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.8' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4'/%3E%3C/svg%3E") center/contain no-repeat}
@media(prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;
