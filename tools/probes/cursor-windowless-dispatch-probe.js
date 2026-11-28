'use strict';
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const {acquireSharedCursorLock}=require('../../src/core/cursor-shared-lock.js');
const wait=ms=>new Promise(res=>setTimeout(res,ms));
const root=__dirname,workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
(async()=>{
 const driver=new PrimaryCursorCDPDriver({workspace,root});
 let checks=0,locks=0;
 for(let i=0;i<5;i++){
  const x=driver.osGuard();
  if(x.ok!==true)throw Error('PRIMARY_GUARD_FAIL');
  checks++;
  const lock=await acquireSharedCursorLock(root,'HEADLESS_WINDOW_WITNESS_'+i,{waitMs:800});
  try{locks++;await wait(300)}finally{await lock.release()}
  await wait(250);
 }
 console.log(JSON.stringify({ok:true,guard_calls:checks,lock_acquired:locks,submitted_tasks:0,interface_modified:false}));
})().catch(e=>{console.error(JSON.stringify({ok:false,error:String(e.message||e)}));process.exitCode=1});
