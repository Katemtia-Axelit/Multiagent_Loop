'use strict';
const assert=require('node:assert/strict');
const {resolveResourceTarget,resolveTargetForWorkspace,validateTargets,browserIdentity,
 targetKeyHash}=require('../../src/core/worker-resource-target.js');

const WS={one:'D:\\ws\\one',two:'D:\\ws\\two',three:'D:\\ws\\three'};
const reg={workspacePath:id=>WS[id]||null,toolPath:id=>id==='cursor'?'C:\\Program Files\\Cursor\\Cursor.exe':null};
const resource=(worker_id,workspace_id,extra={})=>({worker_id,workspace_id,
 workspace_path:WS[workspace_id],controller_id:extra.controller_id||('ctrl-'+worker_id),
 ...extra});

// Default single-slot compatibility: one authorized original browser identity.
const single=validateTargets({resources:[resource('solo','one')]},reg);
assert.equal(single.resources.length,1);
assert.equal(single.browser.cdp_host,'127.0.0.1');
assert.equal(single.browser.cdp_port,41383);
assert.equal(single.resources[0].browser_key,single.browser.browser_key);

// Dynamic 3-resource resolution: shared browser_key, distinct target keys and windows/pages.
const config={resources:[
 resource('infra-worker','one',{window_id:'1001',cdp_page_id:'PAGE-A'}),
 resource('learning-worker','two',{window_id:'2002',cdp_page_id:'PAGE-B'}),
 resource('third-worker','three',{window_id:'3003',cdp_page_id:'PAGE-C'})]};
const targets=validateTargets(config,reg).resources;
assert.equal(new Set(targets.map(t=>t.browser_key)).size,1);
assert.equal(new Set(targets.map(t=>t.target_key)).size,3);
assert.equal(new Set(targets.map(t=>t.window_id)).size,3);
assert.equal(new Set(targets.map(t=>t.cdp_page_id)).size,3);
assert.equal(resolveTargetForWorkspace(config,WS.two,reg).worker_id,'learning-worker');
for(const t of targets)assert.equal(t.identity_sha256||targetKeyHash(t),targetKeyHash(t));

// Registry-backed rejection of unknown and duplicate slots.
assert.throws(()=>validateTargets({resources:[resource('worker-x','missing')]},reg),/POOL_TARGET_NOT_REGISTERED/);
assert.throws(()=>resolveResourceTarget(resource('worker-x','one',{workspace_path:'D:\\foreign'}),reg),/POOL_TARGET_WORKSPACE_MISMATCH/);
assert.throws(()=>validateTargets({resources:[resource('worker-a','one'),resource('worker-b','one')]},reg),/POOL_TARGET_DUPLICATE_WORKSPACE/);
assert.throws(()=>validateTargets({resources:[resource('worker-a','one',{controller_id:'same'}),
 resource('worker-b','two',{controller_id:'same'})]},reg),/POOL_TARGET_DUPLICATE_CONTROLLER/);
assert.throws(()=>validateTargets({resources:[resource('worker-a','one'),
 resource('worker-a','two',{controller_id:'ctrl-other'})]},reg),/POOL_TARGET_DUPLICATE_SLOT/);
assert.throws(()=>resolveTargetForWorkspace(config,'D:\\unknown',reg),/POOL_TARGET_NOT_REGISTERED/);

// Optional distinct-port/profile extension validates port range and profile authorization.
const distinct=validateTargets({resources:[resource('worker-a','one',{cdp_port:41384}),
 resource('worker-b','two',{cdp_port:41385})]},reg).resources;
assert.equal(new Set(distinct.map(t=>t.browser_key)).size,2);
assert.throws(()=>browserIdentity(reg,{cdp_port:80}),/POOL_TARGET_PORT_INVALID/);
assert.throws(()=>browserIdentity(reg,{profile_path:'D:\\copied-profile'}),/POOL_TARGET_UNAUTHORIZED_PROFILE/);
assert.equal(resolveResourceTarget(resource('worker-a','one'),reg).identity_sha256.length,64);
console.log(JSON.stringify({ok:true,checks:17,synthetic_only:true,shared_browser_distinct_targets:true,
 dynamic_resources:3,no_real_cursor:true}));
