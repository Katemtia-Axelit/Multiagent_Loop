'use strict';

const crypto = require('node:crypto');
const { DATA_ROOT } = require('../core/paths.js');
const { ingestEnvelope } = require('./message-store.js');
const { publishSystemEvent } = require('./system-event-outbox.js');

function publish(item, file, options = {}) {
  const root = options.dataRoot || DATA_ROOT;
  const evidence = require('../core/cursor-quota-evidence.js');
  if (file !== evidence.observationPath(root,item) || !evidence.verify(root,item,options))
    return {ok:false,code:'QUOTA_EVIDENCE_NOT_VERIFIED_NO_SEND'};
  const bytes=crypto.createHash('sha256').update('cursor-quota:'+item.task_token+':'+item.generation_id).digest().subarray(0,16);
  bytes[6]=(bytes[6]&15)|0x50; bytes[8]=(bytes[8]&63)|0x80;
  const h=bytes.toString('hex');
  const id=h.slice(0,8)+'-'+h.slice(8,12)+'-'+h.slice(12,16)+'-'+h.slice(16,20)+'-'+h.slice(20);
  const accepted=ingestEnvelope({schema_version:1,message_id:id,kind:'system_event',
    source:{role:'runner',id:'cursor-quota-observer'},target:{role:'dot',id:'main-controller'},
    project_id:'Multiagent_Loop',task_id:item.task_id,body:JSON.stringify(item)}, {dataRoot:root});
  if(!accepted.ok)return accepted;
  return publishSystemEvent(id,'Katemtia-Axelit/Multiagent_Loop',125,{...options,dataRoot:root});
}
module.exports={publish};