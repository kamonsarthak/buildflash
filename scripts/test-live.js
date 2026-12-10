'use strict';
// Live acceptance suite. A disposable clean host exercises the real upstream services.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const all=['node','python','go','rust','ruby','php','deno','bun','java','gradle','dotnet','elixir'];
const targets=process.argv.length>2?process.argv.slice(2):all;
const cli=path.resolve(__dirname,'../bin/bflash.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'buildflash-live-'));
try{
  for(const name of targets){
    if(!all.includes(name))throw Error('Unknown fixture: '+name);
    const dir=path.join(root,name);
    fs.cpSync(path.join(__dirname,'../test/fixtures',name),dir,{recursive:true});
    const result=spawnSync(process.execPath,[cli,'run'],{cwd:dir,env:{...process.env,BUILDFLASH_HOME:path.join(root,'cache')},encoding:'utf8',timeout:15*60*1000,maxBuffer:32*1024*1024});
    process.stdout.write(result.stdout||'');process.stderr.write(result.stderr||'');
    if(result.error||result.status!==0||!result.stdout.includes(name+' fixture'))throw Error('Live run failed for '+name);
  }
}finally{fs.rmSync(root,{recursive:true,force:true,maxRetries:3});}
