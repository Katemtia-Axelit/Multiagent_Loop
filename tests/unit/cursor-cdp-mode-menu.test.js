'use strict';
/**
 * cursor-cdp-mode-menu.test.js
 *
 * Inspects the REAL Cursor composer mode menu through the isolated CDP
 * target on port 41381. Requires a live isolated Cursor instance; without
 * it the test reports an EXPLICIT SKIP with the reason - never a pass.
 */
const test=require('node:test');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
const {isolatedCursorReady}=require('./helpers/environment-capability.js');
const PORT=41381;
test('real Cursor composer mode menu is inspectable',async(t)=>{
 const ready=await isolatedCursorReady(PORT);
 if(!ready.ready){t.skip(ready.reason);return}
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:'+PORT});
 try{
 const pages=await b.pages();if(pages.length!==1)throw Error('PAGE_AMBIGUOUS');
 const p=pages[0];
 const opened=await p.evaluate(()=>{
  if((document.querySelector('.aislash-editor-input')?.innerText||'').trim())throw Error('DRAFT_NOT_EMPTY');
  const q=document.querySelectorAll('.composer-unified-dropdown[data-mode="agent"]');
  if(q.length!==1)throw Error('DROPDOWN_NOT_UNIQUE');
  q[0].click();return true
 });
 await new Promise(r=>setTimeout(r,450));
 const menu=await p.evaluate(()=>({
  items:[...document.querySelectorAll('[id*=composer-mode-],[role=menuitem],[data-mode]')].filter(x=>x.id?.includes('composer-mode-')||x.getAttribute('role')==='menuitem').slice(0,32).map(x=>({
    id:x.id?.slice(0,125),tag:x.tagName,role:x.getAttribute('role'),
    label:(x.innerText||'').trim().slice(0,70)})),
  dropdownMode:document.querySelector('.composer-unified-dropdown')?.getAttribute('data-mode')
 }));
 // Clicking the already-open dropdown or document's Escape closes a menu without selecting a mode.
 await p.evaluate(()=>document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true})));
 console.log(JSON.stringify({ok:opened,code:'MODE_MENU_INSPECTED',menu},null,2));
 }finally{b.disconnect()}
});
