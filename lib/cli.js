'use strict';
const {createInterface}=require('node:readline');
const {Writable}=require('node:stream');
const {fs,path,read,json,atomic,plainTarget,fail,spec,command,show,splitCommand}=require('./shared');
const {inspect,plan,mainTool}=require('./detect');
const {inspectEnv,setupEnv,validKey,blank}=require('./env');
const {run}=require('./process');
const {locked}=require('./cache');
const {prepare,managed}=require('./tools');
const {parseSource,checkout}=require('./source');
const {manifestFile,applyEdit,editDependencies,unlockedInstall}=require('./dependencies');
const VERSION='0.2.0';
const HELP=['buildflash '+VERSION,'',
  'Usage: bflash <command> [PATH] [--dir PATH]',
  '       bflash run <GIT-URL> [--dir PATH] [-- APP ARGS]','',
  '  init       Review and edit the run plan, one field at a time',
  '  check -y   Check and accept the current plan without prompting',
  '  run        Provision tools, install dependencies and start the app','',
  '  PATH            Project directory (default: current directory)',
  '  GIT-URL         Clone a repository first, e.g. github.com/owner/repo',
  '  -- APP ARGS     Pass the remaining arguments to the app','',
  '  --help, -h       Show help',
  '  --version, -v    Show version',
  '',
  'Supports Node (npm, pnpm, Yarn, Bun), Deno, Python, Go, Rust, Ruby, PHP,',
  'Java (Maven, Gradle), .NET, Elixir and static HTML sites.',''].join('\n');
const configFile=dir=>path.join(dir,'.buildflash.json');
function prompts() {
  let hidden=false;
  const out=new Writable({write(chunk,enc,cb){if(!hidden)process.stdout.write(chunk);cb();}});
  const rl=createInterface({input:process.stdin,output:out,terminal:Boolean(process.stdin.isTTY&&process.stdout.isTTY),historySize:0});
  const it=rl[Symbol.asyncIterator]();
  let cancelled=false;
  rl.on('SIGINT',()=>{cancelled=true;rl.close();});
  return {close:()=>rl.close(),ask:async(label,secret=false)=>{
    process.stdout.write(label);hidden=secret;
    try{
      const next=await it.next();
      if(cancelled||next.done)fail('Review or input cancelled.');
      return next.value;
    }finally{hidden=false;if(secret)process.stdout.write('\n');}
  }};
}
function readConfig(dir) {
  const file=configFile(dir);plainTarget(file);
  if(!fs.existsSync(file))return {version:1,overrides:{}};
  const cfg=json(file);
  if(!cfg || cfg.version!==1 || !cfg.overrides || Array.isArray(cfg.overrides)||typeof cfg.overrides!=='object')fail('Unsupported .buildflash.json format.');
  if(Object.keys(cfg.overrides).some(k=>!['tools','install','required','start','setup'].includes(k)))fail('Unknown field in .buildflash.json overrides.');
  return cfg;
}
function evidence(repo) {
  console.log('Languages: '+(repo.languages.join(', ')||'unknown'));
  console.log('Files: '+(repo.files.filter(f=>f!=='.env').slice(0,75).join(', ')||'(none)'));
  if(repo.nested.length)console.log('Nested projects: '+repo.nested.join(', ')+' (select with --dir)');
  if(repo.images.length)console.log('Dockerfile images: '+repo.images.join(', '));
  if(repo.procfile)console.log('Procfile web: '+repo.procfile);
  if(repo.services.length)console.log('Service images: '+repo.services.join(', '));
  if(repo.commands.length)console.log('README commands:\n  '+repo.commands.join('\n  '));
  if(repo.notes.length)console.log('README setup notes:\n  '+repo.notes.slice(0,25).join('\n  '));
}
function select(repo,cfg) {
  if(cfg.language && repo.languages.includes(cfg.language))return cfg.language;
  if(repo.languages.length===1)return repo.languages[0];
  // Auxiliary manifests (formatters, asset tooling) rarely declare a start command.
  const startable=repo.languages.filter(l=>{try{const p=plan(repo,l);return p.start.length&&!p.issues.length;}catch{return false;}});
  if(startable.length===1){
    console.log('Multiple languages detected. Using '+startable[0]+', the only one with a start command (choose another with bflash init).');
    return startable[0];
  }
  for(const l of repo.languages) {
    const p=plan(repo,l);console.log(l+' start candidates: '+(p.choices.map(show).join(' | ')||p.available.join(' | ')||'(none)'));
  }
  fail(repo.languages.length?'Multiple languages detected. Select the application with bflash init.':'Could not identify a supported project in this directory.');
}
function getPlan(repo,cfg,language) {
  const edit=cfg.language===language?cfg.dependencyEdit:null;
  if(edit)manifestFile(repo.dir,language,edit);
  const detected=plan(repo,language,edit);
  if(edit)detected.install=unlockedInstall(language,detected.install);
  const overrides=cfg.language===language?cfg.overrides:{};
  const p={...detected,...overrides};
  p.unresolved=p.manual.filter(x=>!Array.isArray(cfg.confirmed)||!cfg.confirmed.includes(x)||cfg.language!==language);
  return p;
}
function validate(p) {
  if(p.issues.length)fail(p.issues.join('\n'));
  const main=mainTool[p.language];
  if(main===undefined)fail('Unsupported language: '+p.language);
  if(!Array.isArray(p.tools)||(main&&!p.tools.length))fail('A toolchain is required.');
  const names=p.tools.map(t=>spec(t).name);
  if(main&&!names.includes(main))fail('The '+p.language+' toolchain needs '+main+'.');
  if(new Set(names).size!==names.length)fail('Duplicate toolchain entry.');
  for(const cmds of [p.install,p.setup]) {
    if(!Array.isArray(cmds))fail('Dependency and setup commands must be lists.');
    cmds.forEach(command);
  }
  if(!Array.isArray(p.required)||!p.required.every(k=>typeof k==='string'&&validKey.test(k)))fail('Invalid environment variable name.');
  if(!p.start?.length)fail('Could not determine a unique start command. Candidates: '+(p.choices.map(show).join(' | ')||'(none)')+'. Use bflash init to specify one.');
  command(p.start);
  if(p.unresolved.length)fail('Cannot infer how to satisfy:\n  '+p.unresolved.join('\n  '));
}
function display(p,dir) {
  console.log('Language: '+p.language);
  console.log('Toolchain: '+(p.tools.join(', ')||'(built in)'));
  if(p.available.length)console.log('Declared commands: '+p.available.join(', '));
  console.log('Project dependencies: '+(p.dependencies.join(', ')||'(none declared)'));
  console.log('Dependency commands: '+(p.install.map(show).join(' then ')||'(none)'));
  if(p.setup.length)console.log('Setup commands: '+p.setup.map(show).join(' then '));
  const missing=inspectEnv(dir,p.required).missing;
  console.log('Environment: '+(p.required.map(k=>k+(missing.includes(k)?' (value needed)':' (set)')).join(', ')||'(none)'));
  console.log('Start: '+(p.start.length?show(p.start):p.choices.map(show).join(' | ')||'(unknown)'));
}
async function review(repo,cfg,ui) {
  if(!repo.languages.length)select(repo,cfg);
  const current=cfg.language&&repo.languages.includes(cfg.language)?cfg.language:repo.languages.length===1?repo.languages[0]:'';
  const value=(await ui.ask('Language ('+repo.languages.join(' / ')+') ['+current+']: ')).trim()||current;
  const language=repo.languages.find(l=>l.toLowerCase()===value.toLowerCase());
  if(!language)fail('Select one of the detected languages.');
  if(cfg.dependencyEdit && cfg.language===language) {
    try {manifestFile(repo.dir,language,cfg.dependencyEdit);}catch(e){console.log(e.message);cfg={...cfg,dependencyEdit:undefined};}
  }
  let dependencyEdit=cfg.language===language?cfg.dependencyEdit:undefined;
  const p=getPlan(repo,cfg,language), overrides=cfg.language===language?{...cfg.overrides}:{};
  console.log('Press Enter to keep a value. Type a command, a comma-separated list of names, or a JSON array. Use [] for an empty list.');
  async function edit(key,label) {
    for(;;) {
      const answer=await ui.ask(label+' '+JSON.stringify(p[key])+': ');
      if(!answer.trim())return;
      if(key==='install' && answer.trim()==='edit'){
        dependencyEdit=await editDependencies(repo.dir,language,dependencyEdit,ui.ask);
        Object.assign(p,getPlan(repo,{...cfg,language,dependencyEdit,overrides},language));
        console.log('Dependencies: '+p.dependencies.join(', '));continue;
      }
      try{
        const input=answer.trim();
        let parsed;
        if(input.startsWith('['))parsed=JSON.parse(input);
        else if(key==='tools'||key==='required')parsed=input.split(/\s*,\s*/);
        else if(key==='start')parsed=splitCommand(input);
        else parsed=input.split(/\s+&&\s+/).map(splitCommand);
        if(!Array.isArray(parsed))fail('Expected a JSON list.');
        if(key==='tools')parsed.forEach(spec);
        if(key==='install'||key==='setup')parsed.forEach(command);
        if(key==='start')command(parsed);
        if(key==='required'&&!parsed.every(k=>typeof k==='string'&&validKey.test(k)))fail('Invalid environment variable name.');
        p[key]=parsed;overrides[key]=parsed;return;
      }catch(e){console.log(e.message);}
    }
  }
  await edit('tools','Toolchain');
  console.log('Declared dependencies: '+(p.dependencies.join(', ')||'(none)'));
  await edit('install','Dependency install commands (type edit to change declarations on run)');
  await edit('required','Required environment variable names');
  if(p.choices.length>1)console.log('Start candidates: '+p.choices.map(show).join(' | '));
  await edit('start','Start command');
  await edit('setup','Additional setup commands before starting');
  const confirmed=[];
  for(const message of p.manual) {
    const answer=await ui.ask(message+'\nIs this already provided or covered by your setup commands? [y/N] ');
    if(/^y(?:es)?$/i.test(answer.trim()))confirmed.push(message);
  }
  p.unresolved=p.manual.filter(x=>!confirmed.includes(x));
  validate(p);
  display(p,repo.dir);
  if(!/^y(?:es)?$/i.test((await ui.ask('Save this plan? [y/N] ')).trim())){console.log('Cancelled.');return;}
  atomic(configFile(repo.dir),JSON.stringify({version:1,language,overrides,confirmed,dependencyEdit},null,2)+'\n');
  console.log('Saved .buildflash.json');
}
// Some launchers stop parsing their own options only after a separator.
function withArgs(start,extra) {
  if(!extra.length)return start;
  const i=start.findIndex((x,n)=>(x==='npm'&&['start','run','test'].includes(start[n+1]))||(['cargo','dotnet'].includes(x)&&start[n+1]==='run'));
  return [...start,...(i>=0&&!start.includes('--')?['--']:[]),...extra];
}
async function main(args) {
  const own=args.includes('--')?args.slice(0,args.indexOf('--')):args;
  if(own.includes('--help')||own.includes('-h')||!args.length){console.log(HELP);return;}
  if(args.length===1&&['-v','--version'].includes(args[0])){console.log(VERSION);return;}
  const cmd=args.shift();
  if(!['init','check','run'].includes(cmd))fail('Unknown command: '+cmd+'. See bflash --help.');
  let dir,target,yes=false,extra=[];
  while(args.length){
    const arg=args.shift();
    if(arg==='--dir'&&args.length)dir=path.resolve(args.shift());
    else if(cmd==='check'&&['-y','--yes'].includes(arg))yes=true;
    else if(cmd==='run'&&arg==='--'){extra=args.splice(0);}
    else if(!arg.startsWith('-')&&target===undefined)target=arg;
    else fail('Unknown or incomplete option: '+arg);
  }
  const source=target!==undefined&&!fs.existsSync(target)?parseSource(target):null;
  if(source){
    if(cmd!=='run')fail('Clone and start a repository with bflash run '+target+'. init and check work on local directories.');
    dir=await checkout(source,dir||path.resolve(source.name),{managed:(specs,cwd,env)=>managed(specs,cwd,env)});
  }else if(target!==undefined){
    if(dir)fail('Give the project directory either as PATH or with --dir, not both.');
    dir=path.resolve(target);
  }
  dir=dir||process.cwd();
  if(!fs.statSync(dir,{throwIfNoEntry:false})?.isDirectory())fail('Not a directory: '+dir);
  dir=fs.realpathSync(dir);
  let repo=inspect(dir);
  if(!repo.languages.length&&repo.nested.length===1&&!fs.existsSync(configFile(dir))){
    console.log('No project at the top level. Using '+repo.nested[0]+path.sep);
    dir=path.join(dir,repo.nested[0]);repo=inspect(dir);
  }
  const cfg=readConfig(dir);
  evidence(repo);
  if(cmd==='init'){
    const ui=prompts();try{await review(repo,cfg,ui);}finally{ui.close();}return;
  }
  const language=select(repo,cfg), p=getPlan(repo,cfg,language);
  display(p,dir);validate(p);
  if(cmd==='check'){
    if(!yes){
      if(!process.stdin.isTTY)fail('Use bflash check -y for a noninteractive check.');
      const ui=prompts();try{if(!/^y(?:es)?$/i.test((await ui.ask('Accept this plan? [y/N] ')).trim())){console.log('Cancelled.');return;}}finally{ui.close();}
    }
    console.log('Plan accepted.');return;
  }
  let rt,env;
  await locked('repo:'+dir,async()=>{
    const missing=inspectEnv(dir,p.required).missing;
    if(missing.length&&!process.stdin.isTTY)fail('Missing environment values: '+missing.join(', ')+'. Supply them or run bflash run in a terminal.');
    rt=await prepare(p,dir);
    applyEdit(dir,language,cfg.language===language?cfg.dependencyEdit:null);
    for(const argv of p.install){console.log('Installing: '+show(argv));await run(argv,rt.env,dir,rt.aliases);}
    const ui=missing.length?prompts():null;
    try{
      const dotenv=await setupEnv(dir,p.required,ui?.ask);
      env={...dotenv,...rt.env};
      for(const k of p.required)if(blank(env[k])&&!blank(dotenv[k]))env[k]=dotenv[k];
    }finally{ui?.close();}
    for(const argv of p.setup){console.log('Setup: '+show(argv));await run(argv,env,dir,rt.aliases);}
  });
  const start=withArgs(p.start,extra);
  console.log('Starting: '+show(start));
  await run(start,env,dir,rt.aliases);
}
module.exports={main,withArgs};
