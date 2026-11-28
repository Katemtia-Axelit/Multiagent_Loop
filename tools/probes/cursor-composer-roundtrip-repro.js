'use strict';
// Diagnostic: only operate on an unoccupied Cursor composer; NEVER press submit.
const fs=require('fs');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const prompt=fs.readFileSync(`${require('../../src/core/paths.js').DATA_ROOT}/dispatch-prompts\LT_M02_S02_G01_W03_20261024.md`,'utf8').trim();
 const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
 try{
  const pages=(await b.pages()).filter(p=>p.url().startsWith('vscode-file://'));
  if(pages.length!==1)throw Error('AMBIGUOUS_PAGE');
  const page=pages[0];
  const before=await page.evaluate(()=>({count:document.querySelectorAll('.aislash-editor-input').length,empty:!(document.querySelector('.aislash-editor-input')?.innerText||'').trim(),busy:!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"]')}));
  if(before.count!==1||!before.empty||before.busy)throw Error('DIRTY_OR_BUSY_COMPOSER');
  const data=await page.evaluate(p=>{
   const e=document.querySelector('.aislash-editor-input');
   e.focus({preventScroll:true});
   const did=document.execCommand('insertText',false,p);
   const ins=e.innerText||'',tc=e.textContent||'',html=e.innerHTML||'';
   const first=(a,b)=>{for(let i=0;i<Math.min(a.length,b.length);i++)if(a[i]!==b[i])return i;return Math.min(a.length,b.length)};
   const i=first(p,ins);
   const info={did,promptLen:p.length,innerLen:ins.length,textLen:tc.length,equal:ins===p,equalNoWS:ins.replace(/\s+/g,'')===p.replace(/\s+/g,''),firstDiff:i,expectedNear:p.slice(Math.max(0,i-40),i+150),actualNear:ins.slice(Math.max(0,i-40),i+150),htmlTail:html.slice(-300),hasToken:ins.includes('LT_M02_S02_G01_W03_20261024')};
   const sel=window.getSelection();sel.removeAllRanges();const range=document.createRange();range.selectNodeContents(e);sel.addRange(range);document.execCommand('delete',false);sel.removeAllRanges();
   info.cleared=!(e.innerText||'').trim();
   return info;
  },prompt);
  console.log(JSON.stringify({ok:true,before,...data}));
 }finally{b.disconnect()}
})().catch(e=>{console.error(JSON.stringify({error:e.message}));process.exitCode=1});
