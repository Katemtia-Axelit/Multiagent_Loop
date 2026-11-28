'use strict';
// Read only Edge extension metadata, never browsing history, credentials or cookies.
const fs=require('fs'),path=require('path'),os=require('os');
const wanted=path.resolve(path.join(os.homedir(),'.cursor','controller-loop','edge-visible-extension')).toLowerCase();
const dataRoot=path.join(os.homedir(),'AppData','Local','Microsoft','Edge','User Data');
const profiles=fs.existsSync(dataRoot)?fs.readdirSync(dataRoot)
 .filter(n=>n==='Default'||/^Profile \d+$/.test(n)):[];
let matches=[];
for(const profile of profiles){
 for(const filename of ['Secure Preferences','Preferences']){
  const full=path.join(dataRoot,profile,filename);
  if(!fs.existsSync(full))continue;
  try{
   const p=JSON.parse(fs.readFileSync(full,'utf8'));
   for(const record of Object.values(p.extensions?.settings||{})){
    if(typeof record?.path!=='string')continue;
    const installed=path.resolve(record.path).toLowerCase()===wanted;
    if(installed)matches.push({profile,source:filename,registered:true,
      location:record.location??null,
      service_worker_version:record.service_worker_registration_info?.version??null});
   }
  }catch{}
 }
}
console.log(JSON.stringify({ok:true,checked_profiles:profiles.length,
 extension_registered:matches.length>0,matching_records:matches.length,matches}));
