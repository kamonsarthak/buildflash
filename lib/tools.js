'use strict';
const {fs,path,home,mkdir,hash,atomic,spec,semver,fail} = require('./shared');
const {run,capture,prepend,win,locate,pathKey}=require('./process');
const {locked,download}=require('./cache');
const mambaVersion='2.10.0-0';
const platforms={'linux-x64':'linux-64','linux-arm64':'linux-aarch64','darwin-x64':'osx-64','darwin-arm64':'osx-arm64','win32-x64':'win-64','win32-arm64':'win-arm64'};
async function mamba() {
  const platform=platforms[process.platform+'-'+process.arch];
  if(!platform)fail('No managed toolchain build for '+process.platform+'/'+process.arch);
  const base='https://github.com/mamba-org/micromamba-releases/releases/download/'+mambaVersion+'/micromamba-'+platform;
  const file=path.join(home(),'bootstrap',mambaVersion,platform,win?'micromamba.exe':'micromamba');
  return locked(file,async()=>{
    if(!fs.existsSync(file)) {
      const sum=await fetch(base+'.sha256',{signal:AbortSignal.timeout(30000)});
      if(!sum.ok || !sum.url.startsWith('https:'))fail('Could not get the published micromamba checksum (HTTP '+sum.status+').');
      await download(base,file,(await sum.text()).trim().split(/\s/)[0]);
    }
    return file;
  });
}
const probe={
  node:[['node','--version'],/^v(\d+\.\d+\.\d+)/m],
  python:[['python','--version'],/^Python (\d+\.\d+\.\d+)/m],
  go:[['go','version'],/^go version go(\d+\.\d+(?:\.\d+)?)/m],
  rust:[['rustc','--version'],/^rustc (\d+\.\d+\.\d+)/m],
  ruby:[['ruby','--version'],/^ruby (\d+\.\d+\.\d+)/m],
  php:[['php','--version'],/^PHP (\d+\.\d+\.\d+)/m],
  uv:[['uv','--version'],/^uv (\d+\.\d+\.\d+)/m],
  poetry:[['poetry','--version'],/Poetry \(version (\d+\.\d+\.\d+)/i],
  git:[['git','--version'],/^git version (\d+\.\d+\.\d+)/m],
  bun:[['bun','--version'],/^(\d+\.\d+\.\d+)/m],
  deno:[['deno','--version'],/^deno (\d+\.\d+\.\d+)/m],
  // Java 8 and earlier report 1.x version strings.
  java:[['java','-version'],/version "(?:1\.)?(\d+(?:\.\d+)*)/m],
  maven:[['mvn','-v'],/Apache Maven (\d+\.\d+\.\d+)/m,30000],
  gradle:[['gradle','--version'],/^Gradle (\d+\.\d+(?:\.\d+)?)/m,60000],
  elixir:[['elixir','--version'],/^Elixir (\d+\.\d+\.\d+)/m,20000]
};
function suitable(name,range,env,cwd,aliases,minTimeout=0) {
  const [argv,re,timeout=6500]=probe[name];
  const match=capture(argv,env,cwd,aliases,Math.max(timeout,minTimeout)).match(re);
  return match && semver.satisfies(semver.coerce(match[1]),range);
}
function matchSpec(name,range) {
  const pkg=({node:'nodejs',java:'openjdk'})[name]||name;
  const sets=new semver.Range(range).set.map(cs=>cs.map(c=>{
    if(!c.value)return '';
    return c.value.replace(/-0$/,'').replace(/^(\d)/,'==$1');
  }).filter(Boolean).join(','));
  return sets[0]?pkg+' '+sets.join('|'):pkg;
}
async function managed(specs,cwd,env,ops={mamba,run,capture}) {
  const id=hash(JSON.stringify([process.platform,process.arch,...specs.sort()]));
  const prefix=path.join(home(),'toolchains',id), ready=path.join(prefix,'.buildflash-ready');
  const exe=await ops.mamba();
  const managerEnv={...env,MAMBA_ROOT_PREFIX:path.join(home(),'mamba')};
  await locked(prefix,async()=>{
    if(fs.existsSync(ready))return;
    fs.rmSync(prefix,{recursive:true,force:true});mkdir(path.dirname(prefix));
    console.log('Provisioning '+specs.join(', ')+' in the Buildflash cache…');
    try {
      await ops.run([exe,'create','--no-rc','-y','--override-channels','-c','https://conda.anaconda.org/conda-forge','-p',prefix,...specs],managerEnv,cwd);
      atomic(ready,'1\n');
    }catch(e){
      fs.rmSync(prefix,{recursive:true,force:true});
      const err=new Error('Could not install '+specs.join(', ')+' ('+e.message+'). The installer messages above give the reason; a full disk, low memory or a network problem are the usual causes. Run bflash again to retry.');
      err.status=e.status;throw err;
    }
  });
  // Activation sets platform-specific library paths and compiler variables.
  // `run` treats its first unknown argument as the command, so --no-rc must come first.
  const output=ops.capture([exe,'--no-rc','run','-p',prefix,process.execPath,'-e','process.stdout.write(JSON.stringify(process.env))'],managerEnv,cwd);
  try{return JSON.parse(output.trim().split('\n')[0]);}catch{fail('Could not activate managed toolchain '+prefix);}
}
function pythonAlias(env) {
  for(const name of ['python','python3']) {
    const exe=locate(name,env);
    if(exe && /^Python 3\./.test(capture([exe,'--version'],env,home())))return [exe];
  }
}
function npmAlias(env,cwd) {
  const node=locate('node',env);
  if(!node)return;
  const dir=path.dirname(node);
  for(const f of [path.join(dir,'node_modules/npm/bin/npm-cli.js'),path.resolve(dir,'../lib/node_modules/npm/bin/npm-cli.js'),path.resolve(dir,'../share/nodejs/npm/bin/npm-cli.js')])
    if(fs.existsSync(f))return [node,f];
  if(capture(['npm','--version'],env,cwd).trim().match(/^\d+\.\d+/))return [locate('npm',env)];
}
async function jsManager(tool,env,cwd,aliases) {
  const {name,range}=tool;
  const version=capture([name,'--version'],env,cwd,aliases).trim().split('\n')[0];
  if(semver.valid(version)&&semver.satisfies(version,range))return env;
  if(!aliases.npm)fail('The managed Node distribution did not provide npm.');
  const modern=name==='yarn' && range!=='*' && semver.minVersion(range)?.major>=2;
  const pkg=modern?'@yarnpkg/cli-dist':name;
  const dir=path.join(home(),'managers',hash([pkg,range,process.platform,process.arch,env.PATH||env.Path].join('|')));
  const bin=path.join(dir,'node_modules',pkg,modern?'bin/yarn.js':name==='pnpm'?'bin/pnpm.cjs':name==='yarn'?'bin/yarn.js':'bin/npm-cli.js');
  await locked(dir,async()=>{
    const ready=path.join(dir,'.ready');
    if(fs.existsSync(bin)&&fs.existsSync(ready))return;
    fs.rmSync(dir,{recursive:true,force:true});mkdir(dir);
    await run(['npm','install','--prefix',dir,'--ignore-scripts','--no-audit','--no-fund',pkg+'@'+(range==='*'?'latest':range)],env,osTmp(),aliases);
    if(!fs.existsSync(bin))fail('Missing executable from '+pkg);
    atomic(ready,'1');
  });
  aliases[name]=[locate('node',env),bin];
  return prepend(env,[path.join(dir,'node_modules','.bin')]);
}
// .NET SDKs come from Microsoft's checksummed release archives. The conda-forge
// build has paths too deep to extract on Windows without long path support.
const rids={'win32-x64':'win-x64','win32-arm64':'win-arm64','linux-x64':'linux-x64','linux-arm64':'linux-arm64','darwin-x64':'osx-x64','darwin-arm64':'osx-arm64'};
const dotnetMeta='https://builds.dotnet.microsoft.com/dotnet/release-metadata/';
async function metadata(url) {
  const res=await fetch(url,{signal:AbortSignal.timeout(60000)});
  if(!res.ok||(res.url&&!res.url.startsWith('https:')))fail('Could not read .NET release information (HTTP '+res.status+').');
  return res.json();
}
function dotnetHost(range,env,cwd) {
  const sdks=capture(['dotnet','--list-sdks'],env,cwd,{},20000).split('\n').map(l=>l.trim().split(/\s+/)[0]).filter(v=>semver.valid(v));
  return sdks.some(v=>semver.satisfies(v,range,{includePrerelease:false}));
}
async function dotnetInstall(range,env) {
  const rid=rids[process.platform+'-'+process.arch];
  if(!rid)fail('No .NET SDK build for '+process.platform+'/'+process.arch);
  const channels=(await metadata(dotnetMeta+'releases-index.json'))['releases-index']
    .filter(c=>c['release-type']!=='preview'&&!/preview|go-live/.test(c['support-phase']))
    .sort((a,b)=>parseFloat(b['channel-version'])-parseFloat(a['channel-version']));
  let found;
  for(const c of channels) {
    const major=+c['channel-version'].split('.')[0];
    if(!semver.intersects(range,'>='+major+'.0.0 <'+(major+1)+'.0.0'))continue;
    const releases=(await metadata(dotnetMeta+c['channel-version']+'/releases.json')).releases;
    const sdks=releases.flatMap(r=>r.sdks||[r.sdk]).filter(s=>s&&semver.valid(s.version)&&semver.satisfies(s.version,range));
    found=sdks.sort((a,b)=>semver.rcompare(a.version,b.version))[0];
    if(found)break;
  }
  if(!found)fail('No released .NET SDK satisfies '+range);
  const ext=win?'.zip':'.tar.gz';
  const file=found.files.find(f=>f.rid===rid&&f.name.endsWith(ext));
  if(!file)fail('.NET SDK '+found.version+' has no '+rid+' archive.');
  const dir=path.join(home(),'dotnet',found.version+'-'+rid), ready=path.join(dir,'.buildflash-ready');
  await locked(dir,async()=>{
    if(fs.existsSync(ready))return;
    fs.rmSync(dir,{recursive:true,force:true});mkdir(dir);
    console.log('Downloading .NET SDK '+found.version+' into the Buildflash cache…');
    const archive=dir+ext;
    try{
      await download(file.url,archive,file.hash,fetch,1024*1024*1024);
      const tar=win?path.join(process.env.SystemRoot||'C:\\Windows','System32','tar.exe'):'tar';
      await run([tar,'-xf',archive,'-C',dir],env,dir);
      atomic(ready,'1\n');
    }catch(e){fs.rmSync(dir,{recursive:true,force:true});throw e;}
    finally{fs.rmSync(archive,{force:true});}
  });
  return prepend({...env,DOTNET_ROOT:dir,DOTNET_MULTILEVEL_LOOKUP:'0'},[dir]);
}
// .NET on Linux needs the ICU library, which minimal systems and containers omit.
function hostIcu(env) {
  const ldconfig=['/sbin/ldconfig','/usr/sbin/ldconfig'].find(f=>fs.existsSync(f));
  if(ldconfig&&/libicuuc\.so/.test(capture([ldconfig,'-p'],env,home())))return true;
  const triplet=(process.arch==='arm64'?'aarch64':'x86_64')+'-linux-gnu';
  return ['/usr/lib','/usr/lib64','/lib','/lib64','/usr/local/lib','/usr/lib/'+triplet,'/lib/'+triplet]
    .some(dir=>{try{return fs.readdirSync(dir).some(f=>/^libicuuc\.so/.test(f));}catch{return false;}});
}
function osTmp(){return require('node:os').tmpdir();}
async function prepare(plan,cwd) {
  mkdir(home());
  const tools=plan.tools.map(spec);
  let env=prepend({...process.env},[path.dirname(process.execPath)]), aliases={};
  if(!win && !env.npm_config_script_shell && !env.NPM_CONFIG_SCRIPT_SHELL)env.npm_config_script_shell='/bin/sh';
  env.npm_config_cache ||= path.join(home(),'npm-cache');
  env.npm_config_audit ||= 'false';
  env.npm_config_fund ||= 'false';
  env.npm_config_update_notifier ||= 'false';
  env.PIP_DISABLE_PIP_VERSION_CHECK ||= '1';
  env.PIPENV_VERBOSITY ||= '-1';
  env.PIPENV_NOSPIN ||= '1';
  env.PIPENV_YES ||= '1';
  // A Gradle daemon would outlive the run. Projects can still opt in through gradle.properties.
  if(tools.some(t=>t.name==='gradle')||plan.install.some(c=>c.some(x=>/gradlew/.test(x))))env.GRADLE_OPTS ||= '-Dorg.gradle.daemon=false';
  env.DOTNET_CLI_TELEMETRY_OPTOUT ||= '1';
  env.DOTNET_NOLOGO ||= '1';
  env.DOTNET_SKIP_FIRST_TIME_EXPERIENCE ||= '1';
  if(tools.some(t=>t.name==='dotnet')){
    // Build servers would outlive the run.
    env.MSBUILDDISABLENODEREUSE ||= '1';
    env.DOTNET_CLI_USE_MSBUILD_SERVER ||= '0';
    env.UseSharedCompilation ||= 'false';
  }
  // git is provisioned on its own so it never pulls the project's main toolchain into conda.
  const base=tools.filter(t=>Object.hasOwn(probe,t.name)&&t.name!=='git');
  const py=base.some(t=>t.name==='python') && pythonAlias(env);if(py)aliases.python=py;
  const needed=base.filter(t=>!suitable(t.name,t.range,env,cwd,aliases));
  const names=new Set(tools.map(t=>t.name));
  const nodeNeeded=names.has('node')&&!npmAlias(env,cwd);
  const needPip=names.has('pip');
  const pyBroken=needPip&&!capture(['python','-c','import ensurepip, venv; print("ok")'],env,cwd,aliases).includes('ok');
  const rustBroken=names.has('rust')&&!/^cargo \d/m.test(capture(['cargo','--version'],env,cwd));
  const compiler=names.has('c-compiler') || (names.has('rust')&&!win&&!locate('cc',env)&&!locate('gcc',env)&&!locate('clang',env));
  if(needed.length||nodeNeeded||pyBroken||rustBroken||compiler) {
    const packages=base.map(t=>matchSpec(t.name,t.range));
    if(needPip)packages.push('pip');
    if(compiler)packages.push('c-compiler');
    env=await managed(packages,cwd,env);
    aliases={};
    if(names.has('python'))aliases.python=pythonAlias(env)||['python'];
    // The first launch of freshly installed executables can be slow while antivirus software scans them.
    for(const t of base)if(!suitable(t.name,t.range,env,cwd,aliases,120000))fail('Managed toolchain could not satisfy '+t.name+' '+t.range);
  }
  if(names.has('node')) {
    aliases.npm=npmAlias(env,cwd);
    if(!aliases.npm)fail('The selected Node distribution did not provide npm.');
    for(const t of tools.filter(t=>['npm','pnpm','yarn'].includes(t.name)))env=await jsManager(t,env,cwd,aliases);
  }
  const git=tools.find(t=>t.name==='git');
  if(git&&!suitable('git',git.range,env,cwd,aliases)) {
    const gitEnv=await managed([matchSpec('git',git.range)],cwd,env), prefix=gitEnv.CONDA_PREFIX;
    const dirs=String(gitEnv[pathKey(gitEnv)]||'').split(path.delimiter).filter(d=>prefix&&d.startsWith(prefix));
    if(!dirs.length)fail('Could not provision git. Install git with your package manager and run bflash again.');
    env=prepend(env,dirs);
    if(!suitable('git',git.range,env,cwd,aliases,120000))fail('Managed toolchain could not satisfy git '+git.range);
  }
  const dotnet=tools.find(t=>t.name==='dotnet');
  if(dotnet&&!dotnetHost(dotnet.range,env,cwd)) {
    env=await dotnetInstall(dotnet.range,env);
    if(!dotnetHost(dotnet.range,env,cwd))fail('The downloaded .NET SDK does not satisfy '+dotnet.range);
  }
  if(dotnet&&process.platform==='linux'&&!env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT&&!hostIcu(env)) {
    console.log('This system has no ICU library, which .NET needs. Adding a private copy to the Buildflash cache…');
    const icu=await managed(['icu'],cwd,env);
    if(!icu.CONDA_PREFIX)fail('Could not provision ICU for .NET. Install libicu with your package manager, or set DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1.');
    env={...env,LD_LIBRARY_PATH:[path.join(icu.CONDA_PREFIX,'lib'),env.LD_LIBRARY_PATH].filter(Boolean).join(':')};
  }
  if(names.has('python')) {
    const python=aliases.python?.[0]||locate('python',env);
    if(needPip) {
      const dir=path.join(home(),'venvs',hash([cwd,python,capture([python,'--version'],env,cwd)].join('|')));
      const bin=path.join(dir,win?'Scripts':'bin');
      await locked(dir,async()=>{
        if(fs.existsSync(path.join(dir,'.ready')))return;
        fs.rmSync(dir,{recursive:true,force:true});mkdir(path.dirname(dir));
        await run([python,'-m','venv',dir],env,cwd);atomic(path.join(dir,'.ready'),'1');
      });
      env=prepend({...env,VIRTUAL_ENV:dir},[bin]);
      aliases.python=[path.join(bin,win?'python.exe':'python')];aliases.pip=[...aliases.python,'-m','pip'];
    }else if(names.has('uv'))env={...env,UV_PYTHON:python,UV_PROJECT_ENVIRONMENT:path.join(home(),'uv-envs',hash(cwd+python))};
    else if(names.has('poetry'))env={...env,POETRY_VIRTUALENVS_PATH:path.join(home(),'poetry-envs'),POETRY_NO_INTERACTION:'1'};
  }
  if(names.has('php')&&names.has('composer')&&!/Composer version 2\./i.test(capture(['composer','--version'],env,cwd))) {
    const file=path.join(home(),'bootstrap','composer-2.11.3.phar');
    await locked(file,async()=>{if(!fs.existsSync(file))await download('https://getcomposer.org/download/2.11.3/composer.phar',file,'04f8b003da4e3a2459056591fbfebd02b4dc3e5adeb158616b90cf55a65113ec');});
    aliases.composer=[locate('php',env),file];
  }
  if(names.has('ruby')&&names.has('bundler')){
    const range=tools.find(t=>t.name==='bundler').range;
    const gemHome=path.join(home(),'gems',hash(cwd+capture(['ruby','--version'],env,cwd)));
    env=prepend({...env,GEM_HOME:gemHome,BUNDLE_PATH:path.join(gemHome,'bundle')},[path.join(gemHome,'bin')]);
    const v=capture(['bundle','--version'],env,cwd).match(/Bundler version (\d+\.\d+\.\d+)/i)?.[1];
    if(!v||!semver.satisfies(v,range))await locked(gemHome,()=>run(['gem','install','bundler','--no-document',...(range==='*'?[]:['--version',range])],env,cwd));
  }
  if(names.has('rust')&&env.CC&&!env.RUSTFLAGS)env.RUSTFLAGS='-C linker='+env.CC;
  if(names.has('elixir')){
    env.MIX_HOME ||= path.join(home(),'mix');
    env.HEX_HOME ||= path.join(home(),'hex');
  }
  // Built-in static file server for plain HTML sites.
  aliases['bflash-serve']=[process.execPath,path.join(__dirname,'serve.js')];
  return {env,aliases};
}
module.exports={prepare,managed,matchSpec,mamba,dotnetHost};
