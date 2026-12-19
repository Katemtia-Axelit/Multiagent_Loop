'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {selectTargetPage}=require('../../src/driver/cursor-cdp-isolated-driver.js');

function page({url='vscode-file://workbench',title,composerCount,modeCount}){
 return {
  url:()=>url,
  title:async()=>title,
  evaluate:async()=>({composer_count:composerCount,mode_control_count:modeCount})
 };
}

test('selects the sole Editor workbench matching the requested workspace',async()=>{
 const agents=page({title:'Cursor Agents',composerCount:0,modeCount:0});
 const editor=page({title:'Feature work - Multiagent_Loop - Cursor',composerCount:1,modeCount:1});
 const other=page({url:'devtools://devtools',title:'Developer Tools',composerCount:0,modeCount:0});
 assert.equal(await selectTargetPage([agents,editor,other],'D:/work/Multiagent_Loop'),editor);
});

test('rejects when two Editor workbenches match the requested workspace',async()=>{
 const first=page({title:'Plan - Multiagent_Loop - Cursor',composerCount:1,modeCount:1});
 const second=page({title:'Build - Multiagent_Loop - Cursor',composerCount:1,modeCount:1});
 await assert.rejects(selectTargetPage([first,second],'D:/work/Multiagent_Loop'),/CURSOR_TARGET_NOT_UNIQUE_2/);
});

test('rejects a matching title without an Editor composer and mode control',async()=>{
 const agents=page({title:'Multiagent_Loop - Cursor Agents',composerCount:0,modeCount:0});
 await assert.rejects(selectTargetPage([agents],'D:/work/Multiagent_Loop'),/CURSOR_TARGET_NOT_UNIQUE_0/);
});
