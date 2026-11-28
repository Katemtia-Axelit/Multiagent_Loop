# Compare only extension state shape/flags. Never print provider IDs, URLs, emails, account data, tokens or contents.
import sqlite3,json,pathlib,hashlib
home=pathlib.Path.home();root=home/'.cursor'/'controller-loop'
dirs={'PRIMARY':home/'AppData'/'Roaming'/'Cursor'/'User','A':root/'cursor-cdp-isolated-profile'/'User','B':root/'cursor-cdp-isolated-profile-B'/'User'}
out=[]
def shape(obj,depth=0):
 if depth>2:return 'nested'
 if isinstance(obj,dict):
  o={}
  for k,v in list(obj.items())[:50]:
   lk=str(k).lower()
   if any(z in lk for z in ['secret','token','api_key','apikey','password','cookie','auth','email','account','credential','refresh','access']):
    o[str(k)]='REDACTED'
   elif isinstance(v,bool) and any(z in lk for z in ['enabled','proxy','active','on','route','patch']):
    o[str(k)]=v
   elif isinstance(v,(dict,list)):
    o[str(k)]=shape(v,depth+1)
   else:o[str(k)]=type(v).__name__
  return o
 if isinstance(obj,list):return {'type':'list','items':len(obj),'first_item_schema':shape(obj[0],depth+1) if obj else None}
 return type(obj).__name__
for key,folder in dirs.items():
 db=folder/'globalStorage'/'state.vscdb'
 o={'scope':key}
 try:
  con=sqlite3.connect(db.as_uri()+'?mode=ro',uri=True,timeout=1)
  row=con.execute("SELECT value FROM ItemTable WHERE key='jg.cursor-free'").fetchone()
  con.close()
  if row:
   v=row[0];s=v.decode('utf-8') if isinstance(v,bytes) else str(v)
   o['stored_bytes']=len(s.encode());o['sha_prefix']=hashlib.sha256(s.encode()).hexdigest()[:12]
   try:o['schema']=shape(json.loads(s))
   except:o['schema']='non-json-extension-state'
  else:o['entry']='MISSING'
 except Exception as ex:o['error']=type(ex).__name__
 out.append(o)
print(json.dumps({'read_only':True,'values_never_printed':True,'profiles':out},ensure_ascii=False))
