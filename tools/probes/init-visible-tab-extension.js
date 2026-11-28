'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),os=require('os');
const { DATA_ROOT: root } = require('../../src/core/paths.js');
const secretFile=path.join(root,'visible-tab-secret.json');
const extDir=path.join(root,'edge-visible-extension');
const cfg=JSON.parse(fs.readFileSync(path.join(root,'bridge-config.json'),'utf8'));
const mode=JSON.parse(fs.readFileSync(path.join(root,'transport-mode.json'),'utf8'));
if(mode.mode!=='legacy')throw Error('INITIALIZE_REQUIRES_LEGACY_MODE');
const target=new URL(cfg.chat_url);
if(target.protocol!=='https:'||target.hostname!=='chatgpt.com'||!target.pathname.includes('/c/'))throw Error('INVALID_TARGET');
let secret;
if(fs.existsSync(secretFile)){secret=JSON.parse(fs.readFileSync(secretFile,'utf8')).key}
else{secret=crypto.randomBytes(32).toString('hex');fs.writeFileSync(secretFile,JSON.stringify({schema_version:1,key:secret},null,2)+'\n',{flag:'wx'})}
if(!/^[a-f0-9]{64}$/.test(secret))throw Error('SECRET_INVALID');
const settings='self.CONTROLLER_SETTINGS = Object.freeze('+JSON.stringify({targetChatUrl:target.href,secret})+');\n';
fs.writeFileSync(path.join(extDir,'settings.js'),settings,'utf8');
const manifestPath=path.join(extDir,'manifest.json');
const manifest=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
manifest.content_scripts[0].matches=[target.href];
fs.writeFileSync(manifestPath,JSON.stringify(manifest,null,2)+'\n','utf8');
console.log(JSON.stringify({ok:true,code:'VISIBLE_TAB_EXTENSION_CONFIGURED',target_host:target.hostname,
 target_chat_bound:true,secret_length:secret.length,mode:mode.mode,no_auth_data_copied:true}));
