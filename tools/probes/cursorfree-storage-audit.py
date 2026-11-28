# Read-only metadata audit. No secret, token, user address or value content is printed.
import sqlite3,os,json,pathlib
home=pathlib.Path.home()
root=home/'.cursor'/'controller-loop'
scopes={
 'PRIMARY':home/'AppData'/'Roaming'/'Cursor'/'User',
 'A':root/'cursor-cdp-isolated-profile'/'User',
 'B':root/'cursor-cdp-isolated-profile-B'/'User',
}
out=[]
for scope,user in scopes.items():
 db=user/'globalStorage'/'state.vscdb'
 row={'scope':scope,'db_exists':db.is_file(),'cursorfree_keys':[],
      'cursor_related_key_count':0,'proxy_related_key_count':0,
      'extension_storage_directory_exists':(user/'globalStorage'/'jg.cursor-free').is_dir()}
 try:
  con=sqlite3.connect(db.as_uri()+'?mode=ro',uri=True,timeout=1)
  cur=con.cursor()
  tables=[r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()]
  if 'ItemTable' in tables:
   keys=[r[0] for r in cur.execute("SELECT key FROM ItemTable").fetchall()]
   for k in keys:
    s=str(k)
    if 'cursor-free' in s.lower() or 'cursorfree' in s.lower():
     row['cursorfree_keys'].append(s[:110])
    if any(a in s.lower() for a in ['cursor','cursorfree']):
     row['cursor_related_key_count']+=1
    if any(a in s.lower() for a in ['proxy','route']):
     row['proxy_related_key_count']+=1
  con.close()
 except Exception as ex:
  row['error_type']=type(ex).__name__
 out.append(row)
print(json.dumps({'read_only':True,'no_values_read_or_printed':True,'scopes':out},ensure_ascii=False))
