'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {locate}=require('../lib/process');
test('CLI reads a missing secret from a real terminal without echoing it', {skip:process.platform==='win32'},t=>{
  const python=locate('python3',process.env);
  if(!python)return t.skip('PTY driver needs Python');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bflash terminal '));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  fs.writeFileSync(path.join(dir,'package.json'),'{"scripts":{"start":"node app.js"}}');
  fs.writeFileSync(path.join(dir,'app.js'),'if(process.env.BFLASH_TEST_SECRET.length!==20)process.exit(5);console.log("SECRET_OK");');
  fs.writeFileSync(path.join(dir,'.env.example'),'BFLASH_TEST_SECRET=\n');
  const env={...process.env,BUILDFLASH_HOME:path.join(dir,'cache'),npm_config_offline:'true'};delete env.BFLASH_TEST_SECRET;
  const r=spawnSync(python,[path.join(__dirname,'secret-terminal.py'),process.execPath,path.resolve(__dirname,'../bin/bflash.js'),'run'],{cwd:dir,env,encoding:'utf8',timeout:21000});
  assert.equal(r.status,0,r.stdout+r.stderr);
  assert.match(fs.readFileSync(path.join(dir,'.env'),'utf8'),/secret-with-space 42/);
});
