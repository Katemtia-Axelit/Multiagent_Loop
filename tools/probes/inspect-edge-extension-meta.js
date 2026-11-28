'use strict';
const fs=require('fs'),path=require('path'),os=require('os');
const root=path.join(os.homedir(),'AppData','Local','Microsoft','Edge','User Data','Default');
let found=[];
for(const f of ['Preferences','Secure Preferences']){
 const file=path.join(root,f);if(!fs.existsSync(file))continue;
 const p=JSON.parse(fs.readFileSync(file,'utf8'));
 const sets=p.extensions?.settings||{};
 for(const item of Object.values(sets)){
  if(!String(item?.path||'').endsWith('edge-visible-extension'))continue;
  const json=item.manifest||{};
  found.push({metadata_file:f,registered:true,state:item.state??null,disable_reasons:item.disable_reasons??null,
    location:item.location??null,install_time_exists:!!item.install_time,
    manifest_present:!!item.manifest,script_matches:json.content_scripts?.[0]?.matches?.length??null,
    script_files:json.content_scripts?.[0]?.js?.length??null,
    worker_path:json.background?.service_worker??null,
    manifest_version:json.manifest_version??null,
    service_worker_version:item.service_worker_registration_info?.version??null,
    has_active_permissions:!!item.active_permissions,
    has_granted_permissions:!!item.granted_permissions
  });
 }
}
console.log(JSON.stringify({ok:true,extensions:found}));
