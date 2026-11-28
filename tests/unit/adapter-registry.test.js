'use strict';
/**
 * adapter-registry.test.js
 *
 * Locks the capability contract: an adapter without `submit` or `collect`
 * cannot carry a formal worker, and selection fails closed rather than
 * silently moving a writing task onto a different carrier.
 */
const test=require('node:test'),assert=require('node:assert/strict');
const registry=require('../../src/core/adapter-registry.js');

function descriptor(id, caps, extra) {
 return registry.declare(Object.assign({ id, capabilities: caps }, extra || {}));
}

test('a descriptor without an id is refused',()=>{
 assert.throws(()=>registry.declare({capabilities:{submit:true,collect:true}}),/ADAPTER_ID_REQUIRED/);
});

test('a non-object descriptor is refused',()=>{
 assert.throws(()=>registry.declare(null),/ADAPTER_DESCRIPTOR_INVALID/);
 assert.throws(()=>registry.declare([]),/ADAPTER_DESCRIPTOR_INVALID/);
});

test('an adapter with submit and collect is usable',()=>{
 const d=descriptor('cursor-ide-cdp',{submit:true,collect:true});
 assert.equal(d.usable,true);
 assert.deepEqual(d.missing_capabilities,[]);
});

test('an adapter without submit is not usable',()=>{
 const d=descriptor('read-only-viewer',{collect:true});
 assert.equal(d.usable,false);
 assert.deepEqual(d.missing_capabilities,['submit']);
});

test('an adapter without collect is not usable',()=>{
 const d=descriptor('submit-only',{submit:true});
 assert.equal(d.usable,false);
 assert.deepEqual(d.missing_capabilities,['collect']);
});

test('unknown capabilities are dropped rather than trusted',()=>{
 const d=descriptor('x',{submit:true,collect:true,teleport:true});
 assert.equal(d.capabilities.teleport,undefined);
});

test('a ready probe makes an adapter available',()=>{
 const d=descriptor('a',{submit:true,collect:true});
 const agg=registry.aggregate([d],[{id:'a',ready:true,reason:'READY'}]);
 assert.equal(agg.available.length,1);
 assert.equal(agg.byId.a.usable,true);
 assert.equal(agg.byId.a.ready,true);
});

test('an adapter with no probe is degraded, not available',()=>{
 const d=descriptor('a',{submit:true,collect:true});
 const agg=registry.aggregate([d],[]);
 assert.equal(agg.available.length,0);
 assert.equal(agg.degraded.length,1);
 assert.equal(agg.byId.a.reason,'PROBE_FAILED');
});

test('an adapter missing a required capability is unavailable regardless of the probe',()=>{
 const d=descriptor('a',{collect:true});
 const agg=registry.aggregate([d],[{id:'a',ready:true,reason:'READY'}]);
 assert.equal(agg.unavailable.length,1);
 assert.match(agg.byId.a.reason,/^MISSING_REQUIRED_CAPABILITY:/);
});

test('an experimental adapter stays unavailable until it has evidence',()=>{
 const d=descriptor('a',{submit:true,collect:true},{experimental:true});
 const agg=registry.aggregate([d],[{id:'a',ready:true,reason:'READY'}]);
 assert.equal(agg.available.length,0);
 assert.equal(agg.unavailable.length,1);
 assert.equal(agg.byId.a.reason,'UNVERIFIED_NO_EXPERIMENT');
});

test('an experimental adapter with experiment evidence becomes available',()=>{
 const d=descriptor('a',{submit:true,collect:true},{experimental:true});
 const agg=registry.aggregate([d],[{id:'a',ready:true,reason:'READY',evidence_ref:'exp/001.json'}]);
 assert.equal(agg.available.length,1);
});

test('an adapter without a probe cannot carry a formal worker',()=>{
 const d=descriptor('a',{submit:true,collect:true});
 const agg=registry.aggregate([d],[]);
 assert.equal(registry.canCarryFormalWorker(agg.byId.a).ok,false);
});

test('a ready adapter can carry a formal worker',()=>{
 const d=descriptor('a',{submit:true,collect:true});
 const agg=registry.aggregate([d],[{id:'a',ready:true,reason:'READY'}]);
 assert.equal(registry.canCarryFormalWorker(agg.byId.a).ok,true);
});

test('an unknown adapter cannot carry a formal worker',()=>{
 assert.equal(registry.canCarryFormalWorker(null).ok,false);
 assert.equal(registry.canCarryFormalWorker(null).reason,'ADAPTER_UNKNOWN');
});

test('a ready requested adapter is selected',()=>{
 const d=descriptor('a',{submit:true,collect:true});
 const agg=registry.aggregate([d],[{id:'a',ready:true,reason:'READY'}]);
 const sel=registry.selectAdapter({requested:'a',aggregate:agg,mutation:'ALLOW'});
 assert.equal(sel.ok,true);
 assert.equal(sel.adapter.id,'a');
 assert.equal(sel.degradedToReadOnly,false);
});

test('a writing task is never silently moved to another carrier',()=>{
 const down=descriptor('a',{submit:true,collect:true});
 const other=descriptor('b',{submit:true,collect:true});
 const agg=registry.aggregate([down,other],[
  {id:'a',ready:false,reason:'NOT_AUTHENTICATED'},
  {id:'b',ready:true,reason:'READY'}
 ]);
 const sel=registry.selectAdapter({requested:'a',aggregate:agg,mutation:'ALLOW'});
 // The write capability is dropped, but the carrier is NOT swapped.
 assert.equal(sel.degradedToReadOnly,true);
 assert.equal(sel.adapter.id,'a');
 assert.match(sel.reason,/^DEGRADED_TO_READ_ONLY:/);
});

test('an adapter that cannot even collect is never selected',()=>{
 const unusable=descriptor('a',{submit:true});
 const other=descriptor('b',{submit:true,collect:true});
 const agg=registry.aggregate([unusable,other],[
  {id:'a',ready:false,reason:'PROBE_FAILED'},
  {id:'b',ready:true,reason:'READY'}
 ]);
 const sel=registry.selectAdapter({requested:'a',aggregate:agg,mutation:'ALLOW'});
 assert.equal(sel.ok,false);
 assert.equal(sel.adapter,null);
 assert.match(sel.reason,/^NO_ADAPTER_AVAILABLE/);
});

test('a read-only task may be substituted onto another adapter',()=>{
 const down=descriptor('a',{submit:true,collect:true});
 const other=descriptor('b',{submit:true,collect:true});
 const agg=registry.aggregate([down,other],[
  {id:'a',ready:false,reason:'CDP_PORT_CLOSED'},
  {id:'b',ready:true,reason:'READY'}
 ]);
 const sel=registry.selectAdapter({requested:'a',aggregate:agg,mutation:'READ_ONLY'});
 assert.equal(sel.ok,true);
 assert.equal(sel.adapter.id,'b');
 assert.match(sel.reason,/^SUBSTITUTED_READ_ONLY_ADAPTER:/);
});

test('an unusable requested adapter degrades to a read-only task',()=>{
 const d=descriptor('a',{submit:true,collect:true});
 const agg=registry.aggregate([d],[{id:'a',ready:false,reason:'WORKSPACE_NOT_BOUND'}]);
 const sel=registry.selectAdapter({requested:'a',aggregate:agg,mutation:'ALLOW'});
 assert.equal(sel.ok,true);
 assert.equal(sel.degradedToReadOnly,true);
 assert.match(sel.reason,/^DEGRADED_TO_READ_ONLY:/);
});

test('an unknown availability reason collapses to PROBE_FAILED',()=>{
 const a=registry.availability({id:'a',ready:true,reason:'WHATEVER'});
 assert.equal(a.reason,'PROBE_FAILED');
 assert.equal(a.ready,false);
});

test('a READY reason with a ready flag is ready',()=>{
 const a=registry.availability({id:'a',ready:true,reason:'READY'});
 assert.equal(a.ready,true);
});

test('the required capability set is submit and collect',()=>{
 assert.deepEqual(registry.REQUIRED_CAPABILITIES,['submit','collect']);
});
