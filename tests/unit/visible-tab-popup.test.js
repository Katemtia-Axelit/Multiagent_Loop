'use strict';
// Synthetic, non-browser smoke test: verify the popup's explicit button and fail-closed messages.
const assert=require('assert'),fs=require('fs'),path=require('path'),vm=require('vm');
const elements={};
for(const id of ['relay','tab','mode','refresh','rebind','binding']){
 elements[id]={textContent:'',disabled:false,addEventListener(name,fn){this[name]=fn}};
}
const calls=[];
let bindResponse={ok:true,code:'REBIND_OK',changed:true};
const chrome={runtime:{async sendMessage(request){
 calls.push(request.tag);
 if(request.tag==='CONTROLLER_VISIBLE_DIAGNOSTIC_V1')
   return {ok:true,tab:{code:'TARGET_TAB_NOT_FOUND',project_chat_tabs:1,chatgpt_tabs:1},relay:{mode:'visible-extension'}};
 if(request.tag==='CONTROLLER_VISIBLE_REBIND_V1')return bindResponse;
 throw Error('Unexpected message');
}}};
const src=fs.readFileSync(path.join(require('../../src/core/paths.js').CODE_ROOT, 'extension', 'edge-visible', 'popup.js'),'utf8');
vm.runInNewContext(src,{document:{getElementById:id=>elements[id]},chrome,Date,Math,String}, {filename:'popup.js'});
(async()=>{
 await new Promise(resolve=>setImmediate(resolve));
 assert.ok(elements.tab.textContent.includes('本项目对话 1 个'));
 assert.strictEqual(typeof elements.rebind.click,'function');
 await elements.rebind.click();
 assert.ok(calls.includes('CONTROLLER_VISIBLE_REBIND_V1'));
 assert.ok(elements.binding.textContent.includes('已绑定当前项目对话'));
 assert.strictEqual(elements.rebind.disabled,false);
 bindResponse={ok:false,code:'QUEUE_NOT_EMPTY'};
 await elements.rebind.click();
 assert.ok(elements.binding.textContent.includes('事件队列非空'));
 assert.strictEqual(elements.rebind.disabled,false);
 console.log(JSON.stringify({ok:true,checks:6,popup_button:true,
   fail_closed_status:true,no_live_browser:true}));
})().catch(e=>{console.error(e);process.exitCode=1});
