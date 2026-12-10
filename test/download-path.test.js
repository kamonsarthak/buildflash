'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {spawnSync}=require('node:child_process');
const {capture,locate}=require('../lib/process');
const CLI=path.resolve(__dirname,'../bin/bflash.js');

test('cold CLI provisions an absent Python, installs with real pip, launches and resumes offline',
  {skip:process.platform==='win32',timeout:60000},t=>{
    const hostPython=locate('python3',process.env);
    if(!hostPython||!capture([hostPython,'-c','import ensurepip,venv; print(1)'],process.env,os.tmpdir()).trim())return t.skip('fixture needs a host Python to act as a downloaded runtime');
    const base=fs.mkdtempSync(path.join(os.tmpdir(),'bflash cold ')),dir=path.join(base,'app'),cache=path.join(base,'cache');
    t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
    fs.cpSync(path.join(__dirname,'fixtures/python'),dir,{recursive:true});
    const log=path.join(base,'requests');
    // Substitute the network boundary only. The downloaded executable receives
    // the real create/run arguments and exposes a real interpreter to Buildflash.
    const script='#!'+process.execPath+'\n'+[
      "const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process');",
      "const args=process.argv.slice(2).filter((a,n,all)=>a!=='--no-rc'||n>all.indexOf('-p')), i=args.indexOf('-p'), prefix=args[i+1], bin=path.join(prefix,'bin');",
      "if(args[0]==='create'){if(!args.includes('python')||!args.includes('pip'))process.exit(7);fs.mkdirSync(bin,{recursive:true});fs.symlinkSync("+JSON.stringify(hostPython)+",path.join(bin,'python'));}",
      "else if(args[0]==='run'){const node=args[i+2];const r=cp.spawnSync(node,args.slice(i+3),{env:{...process.env,PATH:bin},stdio:'inherit'});process.exit(r.status??1);}",
      "else process.exit(4);"
    ].join('\n');
    const preload=path.join(base,'transport.cjs');
    fs.writeFileSync(preload,[
      "const fs=require('node:fs'),crypto=require('node:crypto');",
      'const body='+JSON.stringify(script)+';',
      "global.fetch=async url=>{fs.appendFileSync("+JSON.stringify(log)+",url+'\\n');",
      "if(!url.startsWith('https://github.com/mamba-org/micromamba-releases/releases/download/'))throw Error('unexpected URL');",
      "const result=new Response(url.endsWith('.sha256')?crypto.createHash('sha256').update(body).digest('hex'):body);Object.defineProperty(result,'url',{value:url});return result;};"
    ].join('\n'));
    for(let attempt=0;attempt<2;attempt++){
      const r=spawnSync(process.execPath,['--require',preload,CLI,'run'],{cwd:dir,env:{...process.env,PATH:'',BUILDFLASH_HOME:cache,PIP_NO_INDEX:'1'},encoding:'utf8',timeout:25000});
      assert.equal(r.status,0,r.stdout+r.stderr);assert.match(r.stdout,/python fixture hello/);
    }
    assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,2);
});
