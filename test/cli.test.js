'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn,spawnSync} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout:delay} = require('node:timers/promises');
const {inspect,plan}=require('../lib/detect');
const {inspectEnv,setupEnv,entries}=require('../lib/env');
const {download,locked}=require('../lib/cache');
const {managed,matchSpec}=require('../lib/tools');
const {capture}=require('../lib/process');
const {crypto}=require('../lib/shared');
const {parseSource,same,explain,locateRef}=require('../lib/source');
const {serve}=require('../lib/serve');
const {withArgs}=require('../lib/cli');
const CLI=path.resolve(__dirname,'../bin/bflash.js'),fixtures=path.join(__dirname,'fixtures');
function temp(t, fixture) {
  const parent=fs.mkdtempSync(path.join(os.tmpdir(),'bflash test '));
  t.after(()=>fs.rmSync(parent,{recursive:true,force:true,maxRetries:3,retryDelay:200}));
  const dir=path.join(parent,'repo');
  if(fixture)fs.cpSync(path.join(fixtures,fixture),dir,{recursive:true});
  else fs.mkdirSync(dir);
  const env={...process.env,BUILDFLASH_HOME:path.join(parent,'cache'),npm_config_offline:'true',PIP_NO_INDEX:'1'};
  delete env.GREETING;delete env.BFLASH_TEST_SECRET;
  return {dir,env,parent,write:(f,text)=>{fs.mkdirSync(path.dirname(path.join(dir,f)),{recursive:true});fs.writeFileSync(path.join(dir,f),text);},
    cli:(args,input,override={})=>{
      const r=spawnSync(process.execPath,[CLI,...args],{cwd:dir,env:{...env,...override},encoding:'utf8',input:input??'',timeout:40000});
      if(r.error)throw r.error;
      return {code:r.status,out:r.stdout+r.stderr};
    }};
}
for(const [name,lang,start] of [
  ['node','Node','npm start'],['python','Python','python main.py'],['go','Go','go run .'],
  ['rust','Rust','cargo run'],['ruby','Ruby','bundle exec ruby main.rb'],['php','PHP','composer run-script start'],
  ['deno','Deno','deno task start'],['java','Java','mvn exec:java'],['gradle','Java','gradle run'],['dotnet','.NET','dotnet run'],
  ['elixir','Elixir','mix run -e Fixture.hello'],['static','Static','bflash-serve .'],['bun','Node','bun run start'],
  ['python-fastapi','Python','python -m uvicorn main:app']
]){
  test('check -y detects '+lang+' with no writes or prompts',t=>{
    const f=temp(t,name),r=f.cli(['check','-y']);
    assert.equal(r.code,0,r.out);assert.ok(r.out.includes('Start: '+start),r.out);
    assert.ok(r.out.includes('Language: '+lang));assert.doesNotMatch(r.out,/\[y\/N\]/);
    assert.ok(!fs.existsSync(path.join(f.parent,'cache')));assert.ok(!fs.existsSync(path.join(f.dir,'.env')));
  });
}
test('help, package version and bad arguments',t=>{
  const f=temp(t);
  assert.match(f.cli(['--help']).out,/check -y/);assert.equal(f.cli(['-v']).out.trim(),'0.2.0');
  assert.equal(f.cli(['run','--nope']).code,1);
});
test('unknown repo reports files and README commands without running them',t=>{
  const f=temp(t);f.write('README.md','## Run\n~~~sh\nmake serve\n~~~\n');
  const r=f.cli(['run']);assert.equal(r.code,1);assert.match(r.out,/Languages: unknown/);assert.match(r.out,/README.md/);assert.match(r.out,/make serve/);
  assert.ok(!fs.existsSync(path.join(f.env.BUILDFLASH_HOME,'toolchains')));
});
test('multi-language checkout and multiple entry points require an explicit choice',t=>{
  const f=temp(t,'python');f.write('package.json','{"scripts":{"start":"node server.js"}}');
  const r=f.cli(['check','-y']);assert.equal(r.code,1);assert.match(r.out,/Multiple languages/);assert.match(r.out,/npm start/);
  const init=f.cli(['init'],['Python','','','','','','y',''].join('\n'));assert.equal(init.code,0,init.out);
  assert.match(f.cli(['check','-y']).out,/Language: Python/);
});
test('two Go commands and Rust library-only detection',t=>{
  const f=temp(t,'go');fs.unlinkSync(path.join(f.dir,'main.go'));
  f.write('cmd/a/main.go','package main\nfunc main(){}');f.write('cmd/b/main.go','package main\nfunc main(){}');
  const r=f.cli(['check','-y']);assert.equal(r.code,1);assert.match(r.out,/cmd\/a/);assert.match(r.out,/cmd\/b/);
  const g=temp(t,'rust');fs.unlinkSync(path.join(g.dir,'src/main.rs'));assert.equal(g.cli(['run']).code,1);
});
test('README launch command and Docker evidence; unknown services block execution',t=>{
  const f=temp(t,'python');f.write('README.md','## Run\n~~~bash\npython -m myapp\n~~~\nRequires a Redis service.');
  f.write('Dockerfile','FROM python:3.12 AS app\nCMD ["python","main.py"]\n');
  f.write('compose.yml','services:\n  cache:\n    image: redis:7\n');
  const r=f.cli(['check','-y']);assert.equal(r.code,1);assert.match(r.out,/python -m myapp/);assert.match(r.out,/redis:7/);assert.match(r.out,/python:3.12/);
});
test('Docker JSON CMD can disambiguate an otherwise unknown Python entry point',t=>{
  const f=temp(t);f.write('requirements.txt','');f.write('worker.py','print("worker")');f.write('Dockerfile','FROM python:3.12\nCMD ["python", "worker.py"]');
  assert.match(f.cli(['check','-y']).out,/Start: python worker.py/);
});
test('lockfiles, common engine pins, uv console scripts and build steps',t=>{
  const f=temp(t,'node');f.write('package.json','{"packageManager":"pnpm@9.2.0","engines":{"node":"^20"},"scripts":{"build":"tsc","start":"node dist/server.js"}}');f.write('pnpm-lock.yaml','');
  const p=plan(inspect(f.dir),'Node');assert.deepEqual(p.install,[['pnpm','install','--frozen-lockfile']]);assert.deepEqual(p.tools,['node@^20','pnpm@9.2.0']);assert.deepEqual(p.setup,[['pnpm','run','build']]);
  f.write('yarn.lock','');assert.equal(f.cli(['check','-y']).code,1);
  const g=temp(t);g.write('pyproject.toml','[project]\nname="test-app"\nrequires-python=">=3.11,<3.14"\ndependencies=["demo"]\n[project.scripts]\nserve="demo:main"\n');g.write('uv.lock','');
  const py=plan(inspect(g.dir),'Python');assert.deepEqual(py.start,['uv','run','--no-sync','serve']);assert.deepEqual(py.install,[['uv','sync','--locked']]);assert.deepEqual(py.dependencies,['demo']);
});
test('init edits tools, dependencies, environment, setup and start without executing',t=>{
  const f=temp(t,'node');
  const inputs=['','["node@>=22","npm"]','[]','["BFLASH_TEST_SECRET"]','["node","-e","console.log(process.env.BFLASH_TEST_SECRET.length)"]','[]','y',''];
  const r=f.cli(['init'],inputs.join('\n'));assert.equal(r.code,0,r.out);
  assert.ok(!fs.existsSync(path.join(f.dir,'node_modules')));assert.ok(!fs.existsSync(path.join(f.dir,'.env')));
  assert.match(f.cli(['check','-y']).out,/BFLASH_TEST_SECRET \(value needed\)/);
  const app=f.cli(['run'],'',{BFLASH_TEST_SECRET:'never-print-prompt-value'});assert.equal(app.code,0,app.out);assert.match(app.out,/\n24\s*$/);
  assert.doesNotMatch(app.out,/never-print-prompt-value/);assert.doesNotMatch(fs.readFileSync(path.join(f.dir,'.env'),'utf8'),/never-print/);
});
test('cancelled init preserves the previous plan and interrupted review writes nothing',t=>{
  const f=temp(t,'node'), answers=['','','','','','','n',''].join('\n');
  assert.equal(f.cli(['init'],answers).code,0);assert.ok(!fs.existsSync(path.join(f.dir,'.buildflash.json')));
  assert.equal(f.cli(['init'],'\n').code,1);assert.ok(!fs.existsSync(path.join(f.dir,'.buildflash.json')));
});
test('unchanged accepted fields track later repository changes',t=>{
  const f=temp(t,'node');assert.equal(f.cli(['init'],['','','','','','','y',''].join('\n')).code,0);
  f.write('.env.example','ADDED=\n');assert.match(f.cli(['check','-y']).out,/ADDED \(value needed\)/);
});
test('real npm file dependency installs and starts twice, preserving existing .env',t=>{
  const f=temp(t,'node');f.write('.env','# user value\nGREETING="team #42"\n');
  for(let i=0;i<2;i++){const r=f.cli(['run']);assert.equal(r.code,0,r.out);assert.match(r.out,/node fixture team #42/);}
  assert.equal(fs.readFileSync(path.join(f.dir,'.env'),'utf8'),'# user value\nGREETING="team #42"\n');
});
test('missing or placeholder secrets block noninteractive run before install',t=>{
  const f=temp(t,'node');f.write('.env.example','BFLASH_TEST_SECRET=your-api-key\n');
  const r=f.cli(['run']);assert.equal(r.code,1);assert.match(r.out,/Missing environment values: BFLASH_TEST_SECRET/);
  assert.ok(!fs.existsSync(path.join(f.dir,'node_modules')));assert.ok(!fs.existsSync(path.join(f.dir,'.env')));
});
test('secret input is requested only for missing keys; .env is written only after every answer',async t=>{
  const f=temp(t);f.write('.env.example','# template\nA=\nB=<value>\nC="real # value"\n');
  const failAsk=async label=>{if(label.startsWith('B'))throw Error('EOF');return 'first';};
  await assert.rejects(setupEnv(f.dir,['A','B','C'],failAsk),/EOF/);
  assert.ok(!fs.existsSync(path.join(f.dir,'.env')));
  const asked=[];await setupEnv(f.dir,['A','B','C'],async(label,hidden)=>{assert.ok(hidden);asked.push(label);return 'v"#\\x';});
  assert.equal(asked.length,2);const result=inspectEnv(f.dir,['A','B','C']);assert.deepEqual(result.missing,[]);
  assert.equal(result.local.B,'v"#\\x');assert.equal(result.local.C,'real # value');
  assert.equal(entries('A="two\nlines"\n')[0].value,'two\nlines');
  if(process.platform!=='win32')assert.equal(fs.statSync(result.file).mode&0o077,0);
});
test('real Python virtual environment and pip run the sample',t=>{
  if(!capture(['python3','-c','import venv, ensurepip; print(1)'],process.env,os.tmpdir()).trim() &&
     !capture(['python','-c','import venv, ensurepip; print(1)'],process.env,os.tmpdir()).trim())return t.skip('Python with ensurepip unavailable');
  const f=temp(t,'python');f.write('main.py','import sys,os\nassert sys.prefix!=sys.base_prefix\nprint("isolated",os.environ["GREETING"])\n');
  const r=f.cli(['run']);assert.equal(r.code,0,r.out);assert.match(r.out,/isolated hello/);assert.ok(fs.existsSync(path.join(f.env.BUILDFLASH_HOME,'venvs')));
});
test('dependency failure stops startup and carries the child exit status',t=>{
  const f=temp(t,'node');f.write('.buildflash.json',JSON.stringify({version:1,language:'Node',overrides:{install:[['node','-e','process.exit(17)']],start:['node','-e','console.log("APP_EXECUTED")']}}));
  const r=f.cli(['run']);assert.equal(r.code,17);assert.doesNotMatch(r.out,/^APP_EXECUTED$/m);assert.ok(!fs.existsSync(path.join(f.dir,'.env')));
});
test('long-running app remains attached and receives SIGTERM',{skip:process.platform==='win32',timeout:60000},async t=>{
  const f=temp(t,'node');
  f.write('app.js','const fs=require("node:fs");console.log("ALIVE");process.on("SIGTERM",()=>{fs.writeFileSync("stopped","yes");process.exit(0)});setInterval(()=>{},5000)');
  const child=spawn(process.execPath,[CLI,'run'],{cwd:f.dir,env:f.env,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
  t.after(()=>{if(child.exitCode===null&&!child.signalCode)child.kill('SIGKILL');});
  const closed=once(child,'close');
  for(let i=0;i<400&&!output.includes('ALIVE')&&child.exitCode===null;i++)await delay(75);
  assert.match(output,/ALIVE/);assert.equal(child.exitCode,null);child.kill('SIGTERM');
  await closed;for(let i=0;i<10&&!fs.existsSync(path.join(f.dir,'stopped'));i++)await delay(30);
  assert.equal(fs.readFileSync(path.join(f.dir,'stopped'),'utf8'),'yes');
});
test('verified download commits only matching complete bytes',async t=>{
  const f=temp(t);const dest=path.join(f.parent,'download','tool');const data=Buffer.from('example tool');
  const sum=crypto.createHash('sha256').update(data).digest('hex');const transport=async()=>new Response(data);
  await assert.rejects(download('https://example.invalid/bin',dest,'0'.repeat(64),transport),/Checksum mismatch/);
  assert.ok(!fs.existsSync(dest));assert.deepEqual(fs.readdirSync(path.dirname(dest)),[]);
  await download('https://example.invalid/bin',dest,sum,transport);assert.deepEqual(fs.readFileSync(dest),data);
});
test('failed managed provisioning retries in place and successful installs are reused',async t=>{
  const f=temp(t);const old=process.env.BUILDFLASH_HOME;process.env.BUILDFLASH_HOME=f.env.BUILDFLASH_HOME;
  t.after(()=>{if(old)process.env.BUILDFLASH_HOME=old;else delete process.env.BUILDFLASH_HOME;});
  let attempts=0;
  const ops={mamba:async()=>'/fake/micromamba',capture:()=>JSON.stringify({PATH:'/managed/bin'}),run:async argv=>{
    const dir=argv[argv.indexOf('-p')+1];assert.ok(argv.includes('go >=1.21.0'));fs.mkdirSync(dir,{recursive:true});
    fs.writeFileSync(path.join(dir,'partial'),'');if(++attempts===1)throw Error('interrupted');
  }};
  const specs=[matchSpec('go','>=1.21')];
  await assert.rejects(managed(specs,f.dir,f.env,ops),/interrupted/);
  assert.deepEqual(fs.readdirSync(path.join(f.env.BUILDFLASH_HOME,'toolchains')),[]);
  const results=await Promise.all([managed(specs,f.dir,f.env,ops),managed(specs,f.dir,f.env,ops)]);
  assert.equal(attempts,2);assert.equal(results[1].PATH,'/managed/bin');
});
test('symlinked .env is refused', {skip:process.platform==='win32'},t=>{
  const f=temp(t,'node');const outside=path.join(f.parent,'other');fs.writeFileSync(outside,'do not touch');fs.symlinkSync(outside,path.join(f.dir,'.env'));
  assert.equal(f.cli(['run']).code,1);assert.equal(fs.readFileSync(outside,'utf8'),'do not touch');
});
test('dependency declarations are staged in init and applied only on run',t=>{
  const f=temp(t,'node');
  f.write('app.js','console.log("edited fixture")');
  const before=fs.readFileSync(path.join(f.dir,'package.json'),'utf8');
  const r=f.cli(['init'],['','','edit','{"dependencies":{}}','','','','','y',''].join('\n'));
  assert.equal(r.code,0,r.out);
  assert.equal(fs.readFileSync(path.join(f.dir,'package.json'),'utf8'),before);
  const result=f.cli(['run']);
  assert.equal(result.code,0,result.out);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.dir,'package.json'),'utf8')).dependencies,{});
});

test('Java wrappers, Spring Boot and the Gradle Java ceiling',t=>{
  const f=temp(t);
  f.write('pom.xml','<project><properties><java.version>21</java.version></properties><build><plugins><plugin><artifactId>spring-boot-maven-plugin</artifactId></plugin></plugins></build></project>');
  f.write('mvnw','#!/bin/sh\n');f.write('mvnw.cmd','@echo off\n');fs.chmodSync(path.join(f.dir,'mvnw'),0o755);
  const p=plan(inspect(f.dir),'Java');
  assert.deepEqual(p.start,['./mvnw','spring-boot:run']);assert.deepEqual(p.tools,['java@>=21']);
  const g=temp(t);
  g.write('settings.gradle.kts','rootProject.name = "demo"\ninclude("app")\n');
  g.write('app/build.gradle.kts','plugins { application }\njava { sourceCompatibility = JavaVersion.VERSION_11 }\n');
  g.write('gradle/wrapper/gradle-wrapper.properties','distributionUrl=https\\://services.gradle.org/distributions/gradle-7.4.2-bin.zip\n');
  g.write('gradlew','#!/bin/sh\n');g.write('gradlew.bat','@echo off\n');fs.chmodSync(path.join(g.dir,'gradlew'),0o755);
  const q=plan(inspect(g.dir),'Java');
  assert.deepEqual(q.start,['./gradlew','run']);assert.deepEqual(q.tools,['java@>=11 <18']);assert.deepEqual(q.install,[['./gradlew','classes']]);
});
test('.NET solutions select the runnable project and pin the SDK',t=>{
  const f=temp(t);
  f.write('App.sln','Project("{FAE04EC0}") = "App", "src\\App\\App.csproj", "{1}"\nEndProject\nProject("{FAE04EC0}") = "App.Tests", "tests\\App.Tests\\App.Tests.csproj", "{2}"\nEndProject\n');
  f.write('src/App/App.csproj','<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Serilog" Version="4.0.0" /></ItemGroup></Project>');
  f.write('tests/App.Tests/App.Tests.csproj','<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net9.0</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NET.Test.Sdk" /></ItemGroup></Project>');
  let p=plan(inspect(f.dir),'.NET');
  assert.deepEqual(p.start,['dotnet','run','--project','src/App/App.csproj']);assert.deepEqual(p.tools,['dotnet@9.x']);
  assert.deepEqual(p.install,[['dotnet','restore','src/App/App.csproj']]);assert.deepEqual(p.dependencies,['Serilog']);
  f.write('global.json','{ // pinned\n "sdk": { "version": "9.0.100" } }');
  assert.deepEqual(plan(inspect(f.dir),'.NET').tools,['dotnet@~9.0.100']);
});
test('Python frameworks, Pipfile, setup.py and Procfile entry points',t=>{
  const f=temp(t);f.write('app.py','from flask import Flask\napp = Flask(__name__)\n');f.write('requirements.txt','flask\n');
  assert.deepEqual(plan(inspect(f.dir),'Python').start,['python','-m','flask','--app','app:app','run']);
  f.write('app.py','import streamlit as st\nst.write("hi")\n');
  assert.deepEqual(plan(inspect(f.dir),'Python').start,['python','-m','streamlit','run','app.py']);
  f.write('Procfile','web: gunicorn app:server --workers 2\n');
  assert.deepEqual(plan(inspect(f.dir),'Python').start,['gunicorn','app:server','--workers','2']);
  const g=temp(t);g.write('Pipfile','[packages]\nrequests = "*"\n\n[requires]\npython_version = "3.11"\n');g.write('Pipfile.lock','{}');g.write('main.py','print(1)');
  const p=plan(inspect(g.dir),'Python');
  assert.deepEqual(p.tools,['python@3.11','pip']);assert.deepEqual(p.install,[['python','-m','pip','install','pipenv'],['python','-m','pipenv','sync']]);
  assert.deepEqual(p.dependencies,['requests']);
  const h=temp(t);h.write('setup.py','from setuptools import setup\nsetup(name="x")\n');h.write('main.py','print(1)');
  assert.deepEqual(plan(inspect(h.dir),'Python').install,[['python','-m','pip','install','-e','.']]);
});
test('Deno, Bun and Elixir plans',t=>{
  const f=temp(t,'deno');f.write('deno.lock','{}');
  assert.deepEqual(plan(inspect(f.dir),'Deno').install,[['deno','install','--frozen']]);
  const b=temp(t);b.write('package.json','{"name":"x","module":"index.ts"}');b.write('index.ts','');b.write('bun.lockb','');
  const p=plan(inspect(b.dir),'Node');assert.deepEqual(p.start,['bun','run','index.ts']);assert.deepEqual(p.issues,[]);
  const c=temp(t);c.write('package.json','{"scripts":{"dev":"bun run index.ts"},"dependencies":{"hono":"4"}}');
  assert.deepEqual(plan(inspect(c.dir),'Node').install,[['bun','install']]);
  c.write('package.json','{"scripts":{"dev":"vite"},"devDependencies":{"@types/bun":"1"}}');assert.deepEqual(plan(inspect(c.dir),'Node').tools,['node','bun']);
  c.write('package.json','{"scripts":{"start":"node bundle.js"}}');assert.deepEqual(plan(inspect(c.dir),'Node').tools,['node','npm']);
  const e=temp(t);e.write('mix.exs','defp deps do\n [{:phoenix, "~> 1.7"}]\nend\n elixir: "~> 1.15.2",');
  const q=plan(inspect(e.dir),'Elixir');assert.deepEqual(q.start,['mix','phx.server']);assert.deepEqual(q.tools,['elixir@~1.15.2']);
});
test('a lone language with a start command wins over auxiliary manifests',t=>{
  const f=temp(t,'python');f.write('package.json','{"devDependencies":{"prettier":"3"}}');
  const r=f.cli(['check','-y']);assert.equal(r.code,0,r.out);assert.match(r.out,/Using Python/);assert.match(r.out,/Start: python main.py/);
});
test('positional directory and a single nested project are used directly',t=>{
  const f=temp(t);fs.cpSync(path.join(fixtures,'go'),path.join(f.dir,'server'),{recursive:true});f.write('README.md','# Monorepo\n');
  const r=f.cli(['check','-y']);assert.equal(r.code,0,r.out);assert.match(r.out,/Using server/);assert.match(r.out,/Start: go run \./);
  const g=temp(t);const r2=g.cli(['check','-y',path.join(fixtures,'rust')]);assert.equal(r2.code,0,r2.out);assert.match(r2.out,/Start: cargo run/);
  assert.equal(g.cli(['check','-y','.','--dir','.']).code,1);
});
test('repository URLs are recognized and local paths are not',()=>{
  assert.deepEqual(parseSource('github.com/octocat/Spoon-Knife'),{url:'https://github.com/octocat/Spoon-Knife',name:'Spoon-Knife'});
  assert.deepEqual(parseSource('https://github.com/a/b/tree/main/src'),{url:'https://github.com/a/b',name:'b',rest:'main/src'});
  assert.deepEqual(locateRef('feature/x/api',['main','feature/x']),{branch:'feature/x',sub:'api'});
  assert.throws(()=>locateRef('nope/src',['main']),/Branch not found/);
  assert.equal(parseSource('git@gitlab.com:team/app.git').name,'app');
  for(const local of ['./app','app','C:\\code\\app','../x','--upload-pack=x','github.com/onlyowner','ext::sh -c x'])assert.equal(parseSource(local),null,local);
  assert.ok(same('git@github.com:a/b.git','https://github.com/a/b/'));
});
test('app arguments follow a separator where the launcher needs one',()=>{
  assert.deepEqual(withArgs(['npm','start'],['--port','3000']),['npm','start','--','--port','3000']);
  assert.deepEqual(withArgs(['cargo','run','--bin','x'],['-v']),['cargo','run','--bin','x','--','-v']);
  assert.deepEqual(withArgs(['python','main.py'],['-v']),['python','main.py','-v']);
});
test('static server serves files and refuses dotfiles and traversal',async t=>{
  const f=temp(t,'static');f.write('.env','SECRET=1');f.write('sub/index.html','nested');
  const server=await serve(f.dir);t.after(()=>server.close());
  const base='http://127.0.0.1:'+server.address().port;
  const home=await fetch(base+'/');assert.equal(home.status,200);assert.match(home.headers.get('content-type'),/text\/html/);assert.match(await home.text(),/static fixture/);
  assert.equal((await fetch(base+'/sub/')).status,200);
  for(const bad of ['/.env','/..%2f..%2fetc%2fpasswd','/missing.html'])assert.equal((await fetch(base+bad)).status,404,bad);
});

test('inaccessible repositories produce actionable messages',()=>{
  const gh='https://github.com/o/private';
  assert.match(explain(gh,"remote: Repository not found.\nfatal: repository 'https://github.com/o/private/' not found"),/does not exist, is private, or your account does not have access[\s\S]*gh auth login/);
  assert.match(explain(gh,"fatal: could not read Username for 'https://github.com': terminal prompts disabled"),/is private/);
  assert.match(explain('https://gitlab.com/g/p','fatal: Cannot prompt because user interactivity has been disabled.'),/glab auth login/);
  assert.match(explain('git@github.com:o/p.git','git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.'),/did not accept an SSH key/);
  assert.match(explain('git@github.com:o/p.git','Host key verification failed.'),/ssh -T git@github.com/);
  assert.match(explain('https://x.invalid/a/b',"fatal: unable to access 'https://x.invalid/a/b/': Could not resolve host: x.invalid"),/Cannot reach x.invalid/);
  assert.match(explain(gh,'fatal: something odd'),/git could not download[\s\S]*something odd/);
  assert.match(explain('git@github.com:o/p.git','error: cannot run ssh: No such file or directory\nfatal: unable to fork'),/no SSH client[\s\S]*https:\/\/github.com\/o\/p\)/);
  assert.match(explain('git@github.com:o/p.git','ERROR: Repository not found.\nfatal: Could not read from remote repository.'),/SSH key is added/);
});

test('git dependencies add git to the toolchain',t=>{
  const f=temp(t);
  f.write('mix.exs','defp deps do\n [{:phoenix, "~> 1.8"}, {:heroicons, github: "tailwindlabs/heroicons", tag: "v2.2.0", app: false}]\nend\n');
  assert.ok(plan(inspect(f.dir),'Elixir').tools.includes('git'));
  const n=temp(t);n.write('package.json','{"scripts":{"start":"node a.js"},"dependencies":{"lib":"github:o/lib","x":"^1"}}');
  assert.deepEqual(plan(inspect(n.dir),'Node').tools,['node','npm','git']);
  n.write('package.json','{"scripts":{"start":"node a.js"},"dependencies":{"x":"^1","@scope/y":"2"}}');
  assert.deepEqual(plan(inspect(n.dir),'Node').tools,['node','npm']);
  const p=temp(t);p.write('requirements.txt','flask\nmylib @ git+https://github.com/o/mylib.git\n');p.write('main.py','');
  assert.ok(plan(inspect(p.dir),'Python').tools.includes('git'));
  const r=temp(t,'rust');assert.ok(!plan(inspect(r.dir),'Rust').tools.includes('git'));
  r.write('Cargo.toml','[package]\nname="x"\nversion="0.1.0"\n[dependencies]\nfoo = { git = "https://github.com/o/foo" }\n');
  assert.ok(plan(inspect(r.dir),'Rust').tools.includes('git'));
});
