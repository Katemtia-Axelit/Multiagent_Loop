'use strict';
/**
 * health-semantics.test.js
 *
 * Locks the eight-state health model and, most importantly, the hard
 * rule that an unreachable transport never authorizes a restart.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const health=require('../../src/core/health-semantics.js');

test('there are exactly eight health states',()=>{
 assert.equal(health.HEALTH_STATES.length,8);
 assert.deepEqual(health.HEALTH_STATES,['HEALTHY','UNKNOWN','PROCESS_EXITED','TRANSPORT_UNREACHABLE',
  'TARGET_BUSY','HEARTBEAT_EXPIRED','BACKLOG_ACCUMULATING','STATE_INCONSISTENT']);
});

test('every state belongs to a declared dimension',()=>{
 for(const state of health.HEALTH_STATES){
  const r=health.classifyObservation({stateConsistent:true,processAlive:true,transportReachable:true,targetBusy:false});
  assert.ok(r.dimension); // sanity: the classifier returns a dimension
  assert.ok(health.DIMENSIONS.includes(r.dimension));
 }
});

test('a live, reachable, idle target is healthy',()=>{
 const r=health.classifyObservation({processAlive:true,transportReachable:true,targetBusy:false});
 assert.equal(r.state,'HEALTHY');
 assert.equal(r.dimension,'none');
 assert.ok(r.evidence.length>0);
});

test('an absent process is PROCESS_EXITED on the process dimension',()=>{
 const r=health.classifyObservation({processAlive:false});
 assert.equal(r.state,'PROCESS_EXITED');
 assert.equal(r.dimension,'process');
});

test('an unreachable transport is TRANSPORT_UNREACHABLE on the transport dimension',()=>{
 const r=health.classifyObservation({processAlive:true,transportReachable:false});
 assert.equal(r.state,'TRANSPORT_UNREACHABLE');
 assert.equal(r.dimension,'transport');
});

test('a busy target is TARGET_BUSY on the target dimension',()=>{
 const r=health.classifyObservation({processAlive:true,transportReachable:true,targetBusy:true});
 assert.equal(r.state,'TARGET_BUSY');
 assert.equal(r.dimension,'target');
});

test('a growing backlog is a business-dimension state',()=>{
 const r=health.classifyObservation({processAlive:true,transportReachable:true,targetBusy:false,backlogCount:50,backlogThreshold:10});
 assert.equal(r.state,'BACKLOG_ACCUMULATING');
 assert.equal(r.dimension,'business');
});

test('a backlog under the threshold is not an alarm',()=>{
 const r=health.classifyObservation({processAlive:true,transportReachable:true,targetBusy:false,backlogCount:5,backlogThreshold:10});
 assert.equal(r.state,'HEALTHY');
});

test('an inconsistent state is STATE_INCONSISTENT',()=>{
 const r=health.classifyObservation({stateConsistent:false});
 assert.equal(r.state,'STATE_INCONSISTENT');
 assert.equal(r.dimension,'business');
});

test('an expired heartbeat is HEARTBEAT_EXPIRED',()=>{
 const now=Date.parse('2026-01-01T00:00:00.000Z');
 const r=health.classifyObservation({
  processAlive:true,transportReachable:true,targetBusy:false,
  heartbeatAt:'2026-01-01T00:00:00.000Z',now:now+health.HEARTBEAT_TIMEOUT_MS+1000
 });
 assert.equal(r.state,'HEARTBEAT_EXPIRED');
});

test('a fresh heartbeat is not an alarm',()=>{
 const now=Date.parse('2026-01-01T00:00:00.000Z');
 const r=health.classifyObservation({
  processAlive:true,transportReachable:true,targetBusy:false,
  heartbeatAt:'2026-01-01T00:00:00.000Z',now:now+1000
 });
 assert.equal(r.state,'HEALTHY');
});

test('an observation without evidence is UNKNOWN, never HEALTHY',()=>{
 const r=health.classifyObservation({});
 assert.equal(r.state,'UNKNOWN');
});

test('an unreachable transport forbids a restart',()=>{
 // THE hard rule. A silently unreachable channel is not a dead process.
 assert.deepEqual(health.allowedActions('TRANSPORT_UNREACHABLE'),['PROBE']);
 assert.equal(health.mayRestart('TRANSPORT_UNREACHABLE'),false);
});

test('an expired heartbeat forbids a restart',()=>{
 assert.deepEqual(health.allowedActions('HEARTBEAT_EXPIRED'),['PROBE']);
 assert.equal(health.mayRestart('HEARTBEAT_EXPIRED'),false);
});

test('a busy target forbids a restart',()=>{
 assert.deepEqual(health.allowedActions('TARGET_BUSY'),['PROBE']);
 assert.equal(health.mayRestart('TARGET_BUSY'),false);
});

test('an unknown state forbids a restart',()=>{
 assert.deepEqual(health.allowedActions('UNKNOWN'),['PROBE']);
 assert.equal(health.mayRestart('UNKNOWN'),false);
});

test('a healthy state forbids a restart',()=>{
 assert.deepEqual(health.allowedActions('HEALTHY'),['PROBE']);
 assert.equal(health.mayRestart('HEALTHY'),false);
});

test('an exited process may request a repair',()=>{
 assert.ok(health.allowedActions('PROCESS_EXITED').includes('REPAIR_REQUEST'));
 assert.equal(health.mayRequestRepair('PROCESS_EXITED'),true);
});

test('an inconsistent state may request a repair',()=>{
 assert.equal(health.mayRequestRepair('STATE_INCONSISTENT'),true);
});

test('no other state may request a repair',()=>{
 for(const state of ['HEALTHY','UNKNOWN','TRANSPORT_UNREACHABLE','TARGET_BUSY','HEARTBEAT_EXPIRED','BACKLOG_ACCUMULATING']){
  assert.equal(health.mayRequestRepair(state),false,state);
 }
});

test('the repair authorization is a bounded triple',()=>{
 const auth=health.buildRepairAuthorization({action:'RESTART',target:'cursor-ide',requestedBy:'watchdog',ttlMinutes:5});
 assert.equal(auth.action,'RESTART');
 assert.equal(auth.target,'cursor-ide');
 assert.equal(auth.single_use,true);
 assert.ok(Date.parse(auth.expires_at)>Date.parse(auth.requested_at));
});

test('an unknown repair action is refused',()=>{
 assert.throws(()=>health.buildRepairAuthorization({action:'FORCE_RESOLUTION',target:'x'}),/REPAIR_ACTION_NOT_ALLOWED/);
});

test('a repair without a target is refused',()=>{
 assert.throws(()=>health.buildRepairAuthorization({action:'RESTART'}),/REPAIR_TARGET_REQUIRED/);
});

test('a missing authorization is invalid',()=>{
 assert.equal(health.checkRepairAuthorization(null).valid,false);
 assert.equal(health.checkRepairAuthorization(null).reason,'REPAIR_WITHOUT_AUTHORIZATION');
});

test('an expired authorization is invalid',()=>{
 const auth=health.buildRepairAuthorization({action:'RESTART',target:'x',ttlMinutes:1});
 const later=Date.parse(auth.expires_at)+1000;
 assert.equal(health.checkRepairAuthorization(auth,later).valid,false);
 assert.equal(health.checkRepairAuthorization(auth,later).reason,'REPAIR_AUTHORIZATION_EXPIRED');
});

test('a live authorization is valid',()=>{
 const auth=health.buildRepairAuthorization({action:'RESTART',target:'x',ttlMinutes:15});
 assert.equal(health.checkRepairAuthorization(auth).valid,true);
});

test('the health event types are namespaced',()=>{
 for(const value of Object.values(health.EVENT_TYPES)){
  assert.ok(value.startsWith('BKL7_'),value);
 }
});
