'use strict';
const {fs,path,home,mkdir,hash,atomic,spec,semver,fail} = require('./shared');
const {run,capture,prepend,win,locate}=require('./process');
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
  git:[['git','--version'],/^git version (\d+\.\d+\.\d+)/m]
};
function suitable(name,range,env,cwd,aliases) {
  const [argv,re]=probe[name];
  const match=capture(argv,env,cwd,aliases).match(re);
  return match && semver.satisfies(semver.coerce(match[1]),range);
}
function matchSpec(name,range) {
  const pkg=({node:'nodejs'})[name]||name;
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
    }catch(e){fs.rmSync(prefix,{recursive:true,force:true});throw e;}
  });
  // Activation sets platform-specific library paths and compiler variables.
  const output=ops.capture([exe,'run','--no-rc','-p',prefix,process.execPath,'-e','process.stdout.write(JSON.stringify(process.env))'],managerEnv,cwd);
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
function osTmp(){return require('node:os').tmpdir();}
async function prepare(plan,cwd) {
  mkdir(home());
  let env=prepend({...process.env},[path.dirname(process.execPath)]), aliases={};
  if(!win && !env.npm_config_script_shell && !env.NPM_CONFIG_SCRIPT_SHELL)env.npm_config_script_shell='/bin/sh';
  env.npm_config_cache ||= path.join(home(),'npm-cache');
  env.npm_config_audit ||= 'false';
  env.npm_config_fund ||= 'false';
  env.PIP_DISABLE_PIP_VERSION_CHECK ||= '1';
  const tools=plan.tools.map(spec), base=tools.filter(t=>Object.hasOwn(probe,t.name));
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
    for(const t of base)if(!suitable(t.name,t.range,env,cwd,aliases))fail('Managed toolchain could not satisfy '+t.name+' '+t.range);
  }
  if(names.has('node')) {
    aliases.npm=npmAlias(env,cwd);
    if(!aliases.npm)fail('The selected Node distribution did not provide npm.');
    for(const t of tools.filter(t=>['npm','pnpm','yarn'].includes(t.name)))env=await jsManager(t,env,cwd,aliases);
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
  return {env,aliases};
}
module.exports={prepare,managed,matchSpec,mamba};
