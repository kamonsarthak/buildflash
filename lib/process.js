'use strict';
const {spawn,spawnSync} = require('node:child_process');
const {fs,path,os,fail} = require('./shared');
const win=process.platform==='win32';
const pathKey=env=> Object.keys(env).find(k=>k.toUpperCase()==='PATH') || 'PATH';
function prepend(env, dirs) {
  const key=pathKey(env);
  return {...env,[key]:[...dirs,env[key]].filter(Boolean).join(path.delimiter)};
}
function locate(name,env) {
  const absolute=path.isAbsolute(name);
  const dirs=absolute?['']:String(env[pathKey(env)]||'').split(path.delimiter).filter(d=>path.isAbsolute(d));
  const exts=win && !path.extname(name)?['.exe','.cmd','.bat','']:[''];
  for(const dir of dirs) for(const ext of exts) {
    const file=absolute?name+ext:path.join(dir,name+ext);
    try {fs.accessSync(file,win?fs.constants.F_OK:fs.constants.X_OK);if(fs.statSync(file).isFile())return file;} catch {}
  }
}
function invocation(argv,env,cwd,aliases={}) {
  let [name,...args]=argv;
  if(Object.hasOwn(aliases,name)){ const alias=aliases[name]; name=alias[0]; args=[...alias.slice(1),...args]; }
  const exe=locate(name.includes('/')||name.includes('\\')?path.resolve(cwd,name):name,env);
  if(!exe)fail('Command unavailable: '+name);
  if(win&&/\.(?:cmd|bat)$/i.test(exe)) {
    const words=[exe,...args];
    if(words.some(s=>/["%!&|<>()^\r\n]/.test(s.replace(/^([A-Z]:\\Program Files) \(x86\)/i,'$1')))) fail('Cannot pass these arguments to a Windows batch command safely: '+name);
    const cmd=path.join(process.env.SystemRoot||'C:\\Windows','System32','cmd.exe');
    return {exe:cmd,args:['/d','/v:off','/s','/c','"'+words.map(s=>'"'+s+'"').join(' ')+'"'],verbatim:true};
  }
  return {exe,args};
}
function capture(argv,env,cwd,aliases,timeout=6500) {
  try {
    const {exe,args,verbatim}=invocation(argv,env,cwd,aliases);
    const r=spawnSync(exe,args,{env,cwd,encoding:'utf8',timeout,windowsHide:true,windowsVerbatimArguments:verbatim,stdio:['ignore','pipe','pipe']});
    return r.status===0?r.stdout.trim()+'\n'+r.stderr.trim():'';
  } catch {return '';}
}
class ProcessError extends Error {constructor(msg,status){super(msg);this.status=status;}}
function run(argv,env,cwd,aliases={}) {
  const {exe,args,verbatim}=invocation(argv,env,cwd,aliases);
  return new Promise((resolve,reject)=>{
    // Use a foreground process group when a real terminal needs job control.
    const detached=!win&&!process.stdin.isTTY;
    const child=spawn(exe,args,{cwd,env,stdio:'inherit',detached,windowsHide:false,windowsVerbatimArguments:verbatim});
    const listeners=new Map();
    for(const sig of ['SIGINT','SIGTERM','SIGHUP']) {
      const fn=()=>{
        if(!child.pid)return;
        try {
          if(win) {
            spawnSync(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/pid',String(child.pid),'/t','/f'],{stdio:'ignore',windowsHide:true});
          } else if(detached)process.kill(-child.pid,sig);
          else child.kill(sig);
        }catch{}
      };
      listeners.set(sig,fn);process.on(sig,fn);
    }
    function clean(){for(const [s,f] of listeners)process.off(s,f);}
    child.once('error',e=>{clean();reject(e);});
    child.once('close',(code,sig)=>{
      clean();const status=code??128+(os.constants.signals[sig]||1);
      if(status===0)resolve();else reject(new ProcessError(argv[0]+(sig?' received '+sig:' exited with status '+status),status));
    });
  });
}
module.exports={win,locate,prepend,capture,invocation,run,ProcessError,pathKey};
