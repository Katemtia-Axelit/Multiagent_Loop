'use strict';
const cp=require('child_process');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
  const raw=cp.execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',__dirname+'\\cursor-primary-cdp-cutover.ps1','-Stage','Verify'],{encoding:'utf8',timeout:15000});
  const verified=JSON.parse(raw.trim());
  if(!verified.ok||!verified.cdp_owner_matches||!verified.loopback_only)throw Error('PRIMARY_CDP_GUARD_FAILED');
  const b=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
  try{
    const pages=await b.pages();
    if(pages.length!==1)throw Error('WORKSPACE_PAGE_NOT_UNIQUE');
    const p=pages[0];
    const before=await p.evaluate(()=>({
      mode:[...document.querySelectorAll('.composer-unified-dropdown[data-mode]')].map(x=>x.getAttribute('data-mode')),
      model:[...document.querySelectorAll('button')].filter(x=>x.querySelector('.vscode-model-picker__trigger-text')).map(x=>x.innerText.trim()),
      busy:!!document.querySelector('[aria-label="Stop generating"],[title="Stop generating"]')
    }));
    if(before.busy)throw Error('AGENT_BUSY_DONT_OPEN_PICKER');
    const clicked=await p.evaluate(()=>{
      const btn=[...document.querySelectorAll('button')].filter(x=>x.querySelector('.vscode-model-picker__trigger-text'));
      if(btn.length!==1) return {ok:false,count:btn.length};
      btn[0].click();return {ok:true};
    });
    await new Promise(r=>setTimeout(r,420));
    const options=await p.evaluate(()=>({
      visibleModels:[...document.querySelectorAll('li[data-testid^="model-item-"]')].filter(x=>x.getBoundingClientRect().width>0).map(x=>({id:x.getAttribute('data-testid'),label:(x.innerText||'').trim().slice(0,130)})),
      visibleModelButtons:[...document.querySelectorAll('[role="option"],[role="menuitem"]')].filter(x=>x.getBoundingClientRect().width>0).slice(0,35).map(x=>({text:(x.innerText||'').trim().slice(0,100),testid:x.getAttribute('data-testid')}))
    }));
    await p.keyboard.press('Escape');
    console.log(JSON.stringify({ok:true,cursorVersion:'3.27.12',primaryVerified:true,previousSelection:before,clicked, ...options},null,2));
  }finally{b.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.message||e)}));process.exitCode=1});
