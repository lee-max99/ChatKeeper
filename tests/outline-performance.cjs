const {build}=require('esbuild'),{chromium}=require('playwright'),fs=require('fs'),path=require('path');
(async()=>{
const bundle=await build({entryPoints:['src/floating.ts'],bundle:true,minify:true,write:false,format:'iife',globalName:'CK',plugins:[{name:"profile",setup(b){
b.onResolve({filter:/\?raw$/},a=>({path:path.resolve(a.resolveDir,a.path.slice(0,-4)),namespace:'raw'}));
b.onLoad({filter:/.*/,namespace:'raw'},a=>({contents:fs.readFileSync(a.path,'utf8'),loader:'text'}));
b.onLoad({filter:/question-outline\.ts$/},a=>{
let contents=fs.readFileSync(a.path,'utf8');
for(const fn of ['outlinePageFingerprint','savedQuestionOutline','collectQuestions']){
contents=contents.replace('export function '+fn+'(', 'export function '+fn+'(...args){const t=performance.now();try{return _'+fn+'(...args)}finally{window.stats.'+fn+'.push(performance.now()-t)}} function _'+fn+'(')
}
return {contents,loader:'ts'}
})
}}]});
const browser=await chromium.launch({channel:'chromium',headless:true});try{
const p=await browser.newPage();
await p.route('**/*',route=>route.fulfill({contentType:'text/html',body:'<!DOCTYPE html><main style="overflow:auto;height:560px"></main>'}));
await p.goto('https://chatgpt.com/c/local-fixture');
await p.addScriptTag({content:bundle.outputFiles[0].text});
const results=await p.evaluate(async ()=>{
const results={};
const reset=()=>window.stats={outlinePageFingerprint:[],savedQuestionOutline:[],collectQuestions:[],reads:0};
const summary=()=>Object.fromEntries(Object.entries(stats).map(([k,a])=>[k,Array.isArray(a)?[a.length,Math.round(a.reduce((a,b)=>a+b,0)*10)/10]:a]));
const sleep=n=>new Promise(r=>setTimeout(r,n));
const main=document.querySelector('main');
const count=28;
const data={url:location.href,title:"x",messages:Array.from({length:count},(_,i)=>[{id:"u"+i,role:"user",stable:true,markdown:"Question "+i,html:""},{id:"a"+i,role:"assistant",stable:true,markdown:"content ".repeat(400),html:""}]).flat(),warnings:[]};
main.innerHTML=Array.from({length:count},(_,i)=>'<article data-turn="user"><div data-message-author-role="user" data-message-id="u'+i+'">Question '+i+'</div></article><article data-turn="assistant"><div data-message-author-role="assistant">'+('<section><span><b>content</b></span></section>'.repeat(400))+'</div></article>').join('');
results.elements=document.querySelectorAll('*').length;
const bridge=type=>{if(type==='CK_PREPARE')stats.reads++;return type==='CK_STATUS'?{ok:true,state:'done',data}:type==='CK_INFO'?{ok:true,data:{generating:false}}:{ok:true}};
window.chrome.storage={local:{get:async()=>({}),set:async()=>{}},onChanged:{addListener:()=>{}}};
reset();CK.mountFloating(bridge);const root=document.querySelector('#chatkeeper-widget').shadowRoot; const click=id=>root.getElementById(id).click();
const first=main.querySelector('b');
const pulse=async()=>{for(let i=0;i<5;i++){first.textContent+='.';await sleep(225)}};
await pulse();results.collapsed=summary();
click('launcher');await sleep(300);
const jump=async()=>{let times=[];for(let i=0;i<7;i++){const start=performance.now();root.querySelectorAll('.question-button')[i+1].click();await Promise.resolve();times.push(Math.round(performance.now()-start));await sleep(120)}return [times.sort((a,b)=>a-b),summary()]};
reset();results.plain=await jump();
click('select-mode');await sleep(300);click('select-mode');await sleep(300);
reset();results.saved=await jump();
await sleep(400);reset();await pulse();await sleep(3800);results.changed=summary();
reset();await sleep(2100);results.idle=summary();return results;
});
console.log(JSON.stringify(results));
const assert=require('node:assert/strict');
assert.equal(results.saved[1].outlinePageFingerprint[0],0);
assert.equal(results.changed.reads,0);
assert.equal(results.changed.outlinePageFingerprint[0],0);
}finally{await browser.close()}})()