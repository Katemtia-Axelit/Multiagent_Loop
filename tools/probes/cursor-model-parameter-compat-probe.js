'use strict';
const cp=require('child_process');
const {findPuppeteer}=require('../../src/transport/focus-free-transport.js');
(async()=>{
 const v=JSON.parse(cp.execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',__dirname+'\\cursor-primary-cdp-cutover.ps1','-Stage','Verify'],{encoding:'utf8',timeout:15000}).trim());
 if(!v.ok||!v.loopback_only||!v.cdp_owner_matches)throw Error('CDP_BOUNDARY_FAILED');
 const browser=await findPuppeteer().connect({browserURL:'http://127.0.0.1:41383'});
 try{
  const pages=await browser.pages();if(pages.length!==1)throw Error('NOT_ONE_PAGE');
  const p=pages[0];const ids=['model-item-grok-4.7','model-item-claude-opus-5-5','model-item-gemini-4-argon','model-item-muse-wonder-1.0','model-item-gpt-5.6-sol'];
  const output=[];
  for(const id of ids){
   await p.keyboard.press('Escape');await p.keyboard.press('Escape');
   await p.evaluate(()=>{const b=[...document.querySelectorAll('button')].filter(x=>x.querySelector('.vscode-model-picker__trigger-text'));if(b.length!==1)throw Error('PICKER_NOT_ONE');b[0].click();});
   await new Promise(r=>setTimeout(r,180));
   const choice=await p.evaluate(id=>{const x=document.querySelector('li[data-testid="'+id+'"]');if(!x)return {ok:false,reason:'NOT_VISIBLE'};const edit=[...x.querySelectorAll('button')].filter(b=>b.innerText.trim()==='Edit');if(edit.length!==1)return {ok:false,reason:'NO_UNIQUE_EDIT',count:edit.length};edit[0].click();return {ok:true}},id);
   await new Promise(r=>setTimeout(r,210));
   const data=await p.evaluate(()=>[...document.querySelectorAll('[role="menu"]')].filter(x=>x.getBoundingClientRect().width>0).map(x=>({text:(x.innerText||'').slice(0,1150),items:[...x.querySelectorAll('li[role="menuitem"],li[role="menuitemcheckbox"]')].map(v=>({text:(v.innerText||'').trim(),role:v.getAttribute('role'),checked:v.getAttribute('aria-checked'),selected:!!v.querySelector('.ui-model-picker__param-check')}))})));
   output.push({id,choice,menus:data});
  }
  await p.keyboard.press('Escape');await p.keyboard.press('Escape');
  console.log(JSON.stringify({ok:true,primary:true,results:output.map(x=>({id:x.id,choice:x.choice,parameters:x.id.includes('gemini')?x.menus.map(m=>m.text.slice(0,500)):x.menus.filter(m=>m.text.startsWith('Context')).slice(-1)}))},null,2));
 }finally{browser.disconnect()}
})().catch(e=>{console.log(JSON.stringify({ok:false,error:String(e.message||e)}));process.exitCode=1});
