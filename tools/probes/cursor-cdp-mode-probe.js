'use strict';
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41381'});try{
 const ps=await b.pages();if(ps.length!==1)throw Error('PAGE_AMBIGUOUS');
 const d=await ps[0].evaluate(()=>{
 const result=[];
 for(const e of document.querySelectorAll('[data-mode],[id*=unifieddropdown],[id*=composer-mode],[class*=unifieddropdown],.send-with-mode')){
  if(result.length>=40)break;
  result.push({tag:e.tagName,cls:(typeof e.className==='string'?e.className:'').slice(0,110),id:e.id||null,
   dataMode:e.getAttribute('data-mode'),role:e.getAttribute('role'),aid:e.getAttribute('automationid'),
   outerHTML:e.outerHTML.slice(0,850)});
 }
 return {result,editorEmpty:!(document.querySelector('.aislash-editor-input')?.innerText||'').trim()};
 });
 console.log(JSON.stringify({ok:true,code:'MODE_DOM_READONLY',...d},null,2));
 }finally{b.disconnect()}})().catch(e=>{console.log(JSON.stringify({ok:false,code:String(e)}));process.exitCode=1});
