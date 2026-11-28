'use strict';
const fs=require('fs'),path=require('path'),os=require('os');
const home=path.join(os.homedir(),'AppData','Local','Microsoft','Edge','User Data','Default');
const p=JSON.parse(fs.readFileSync(path.join(home,'Preferences'),'utf8'));
const s=JSON.parse(fs.readFileSync(path.join(home,'Secure Preferences'),'utf8'));
for(const [id,rec] of Object.entries(s.extensions?.settings||{})){
 if(!String(rec?.path||'').endsWith('edge-visible-extension'))continue;
 const entry=p.extensions?.settings?.[id]||{};
 console.log(JSON.stringify({found:true,secure_path:true,normal_pref_record:!!p.extensions?.settings?.[id],
 state:entry.state??rec.state??null,disable_reasons:entry.disable_reasons??rec.disable_reasons??null,
 manifest_from_pref:!!entry.manifest,manifest_from_secure:!!rec.manifest,
 install_location:rec.location,extension_worker_version:rec.service_worker_registration_info?.version,
 normal_keys:Object.keys(entry).filter(x=>/^(state|disable_reasons|path|manifest|install_time|location|active_permissions|service_worker_registration_info)$/.test(x))}));
}
