import sys,re,json
v=sys.argv[1]; root=sys.argv[2]
full=f"{v}.0.0"
def sub(path,pat,rep,count=1):
    s=open(path,encoding='utf-8').read(); n=re.sub(pat,rep,s,count=count,flags=re.M); open(path,'w',encoding='utf-8').write(n)
sub(f"{root}/package.json",r'"version": "[^"]+"',f'"version": "{full}"')
sub(f"{root}/src-tauri/tauri.conf.json",r'"version": "[^"]+"',f'"version": "{full}"')
sub(f"{root}/src-tauri/Cargo.toml",r'^version = "[^"]+"',f'version = "{full}"')
