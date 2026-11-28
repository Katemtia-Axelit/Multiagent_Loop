'use strict';
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
(async()=>{
 const d=new PrimaryCursorCDPDriver({root:__dirname,workspace:'D:\\Axelit\\.工作\\trae\\超级自动化学习工具'});
 try{
  d.osGuard(); const p=await d.getPage();
  const info=await p.evaluate(()=>{
   const els=[...document.querySelectorAll('.aislash-editor-input')];
   const drops=[...document.querySelectorAll('.composer-unified-dropdown[data-mode]')];
   return {
    viewport:[innerWidth,innerHeight],
    editors:els.map((e,i)=>{
     const r=e.getBoundingClientRect(),s=getComputedStyle(e);
     return {index:i,nonempty:!!(e.innerText||'').trim(),length:(e.innerText||'').trim().length,
      visible:r.width>0&&r.height>0,rect:[r.x,r.y,r.width,r.height].map(Math.round),
      display:s.display,visibility:s.visibility,
      ancestors:(()=>{const a=[];let n=e;for(let j=0;n&&j<9;j++,n=n.parentElement)a.push({tag:n.tagName,cls:String(n.className||'').slice(0,100),role:n.getAttribute('role'),testid:n.getAttribute('data-testid'),editable:n.getAttribute('contenteditable')});return a})()}
    }),
    dropdowns:drops.map((e,i)=>{const r=e.getBoundingClientRect();return {index:i,mode:e.getAttribute('data-mode'),rect:[r.x,r.y,r.width,r.height].map(Math.round)}})
   };
  });
  console.log(JSON.stringify(info,null,2));
 }finally{await d.close()}
})().catch(e=>{console.error(String(e.message||e));process.exitCode=1});
