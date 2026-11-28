'use strict';
const assert=require('node:assert/strict');
const {PrimaryCursorCDPDriver}=require('../../src/driver/cursor-primary-cdp-driver.js');
const {requireReady}=require('../../src/driver/cursor-focus-free-core.js');
const workspace='D:\\Axelit\\.工作\\trae\\超级自动化学习工具';
let checks=0;
const passed=()=>{checks++};
function fake(windowState,viewOverrides={}){
  const d=new PrimaryCursorCDPDriver({root:__dirname,workspace});
  const state={ok:true,cdp_owner_matches:true,loopback_only:true,
    main_minimized:windowState.minimized,main_is_foreground:windowState.foreground};
  const view={editor_count:1,input_empty:true,new_agent_invokable:true,
    mode_dropdown_invokable:true,assistant_busy:false,selected_mode:'agent',
    ...viewOverrides};
  let identityGuards=0,modelGuards=0,evaluations=0;
  d.osGuard=()=>{identityGuards++;return state};
  d.guardModel=async()=>{modelGuards++;return 'Claude Opus 5.5 Medium'};
  d.getPage=async()=>({evaluate:async()=>{evaluations++;return view}});
  return {d,state,stats:()=>({identityGuards,modelGuards,evaluations})};
}
(async()=>{
  for(const w of [
    {minimized:true,foreground:false},
    {minimized:false,foreground:false},
    {minimized:false,foreground:true},
  ]){
    const x=fake(w);
    const report=await x.d.inspect(workspace);
    assert.equal(report.window_visibility_independent,true);
    assert.equal(report.main_minimized,w.minimized);
    assert.equal(report.main_is_foreground,w.foreground);
    assert.doesNotThrow(()=>requireReady(report));
    assert.equal(x.stats().identityGuards,1);
    assert.equal(x.stats().modelGuards,1);
    assert.equal(x.stats().evaluations,1);
    passed();
  }
  const draft=fake({minimized:false,foreground:true},{input_empty:false});
  const draftView=await draft.d.inspect(workspace);
  assert.throws(()=>requireReady(draftView),/COMPOSER_NOT_UNIQUELY_EMPTY/);
  passed();
  const busy=fake({minimized:false,foreground:true},{assistant_busy:true});
  const busyView=await busy.d.inspect(workspace);
  assert.throws(()=>requireReady(busyView),/CURSOR_AGENT_BUSY/);
  passed();
  const notUnique=fake({minimized:false,foreground:true},{editor_count:2});
  const notUniqueView=await notUnique.d.inspect(workspace);
  assert.throws(()=>requireReady(notUniqueView),/COMPOSER_NOT_UNIQUELY_EMPTY/);
  passed();
  const wrong=fake({minimized:false,foreground:true});
  await assert.rejects(wrong.d.inspect('C:\\other'),/PRIMARY_WORKSPACE_MISMATCH/);
  assert.equal(wrong.stats().identityGuards,0);
  passed();
  const identity=fake({minimized:false,foreground:true});
  identity.d.osGuard=()=>{throw new Error('ORIGINAL_PRIMARY_PROFILE_AND_CDP_NOT_VERIFIED')};
  await assert.rejects(identity.d.inspect(workspace),/ORIGINAL_PRIMARY_PROFILE_AND_CDP_NOT_VERIFIED/);
  passed();
  const model=fake({minimized:false,foreground:false});
  model.d.guardModel=async()=>{throw Error('CURSORFREE_HIGH_END_MODEL_NOT_SELECTED')};
  await assert.rejects(model.d.inspect(workspace),/CURSORFREE_HIGH_END_MODEL_NOT_SELECTED/);
  passed();
  const alias=fake({minimized:false,foreground:true});
  alias.d.assertStealthWindow();
  assert.equal(alias.stats().identityGuards,1);
  passed();
  console.log(JSON.stringify({ok:true,checks,synthetic_only:true,
    accepts_minimized_visible_and_foreground:true,
    maintains_workspace_model_identity_and_composer_guards:true,
    no_actual_cursor_mutation:true}));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
