'use strict';
const {fs,path,uniq,read,json,splitCommand,show} = require('./shared');
const {entries} = require('./env');
const markers = {Node:['package.json'], Python:['requirements.txt','pyproject.toml'], Go:['go.mod'], Rust:['Cargo.toml'], Ruby:['Gemfile'], PHP:['composer.json']};
const entry = (name, range) => name + (range && range !== '*' ? '@' + range : '');
const str = (x, key) => new RegExp('^\\s*' + key + '\\s*=\\s*["\']([^"\']+)["\']','m').exec(x)?.[1];
function section(toml, name) {
  const lines = toml.split(/\r?\n/);
  const start = lines.findIndex(x => x.trim().replace(/\s+#.*$/, '') === '[' + name + ']');
  if (start < 0) return '';
  let end = start + 1;
  while (end < lines.length && !/^\s*\[+[a-zA-Z_"']/.test(lines[end])) end++;
  return lines.slice(start + 1, end).join('\n');
}
function pythonRange(value) {
  return value?.replace(/~=(\d+)\.(\d+)(?:\.(\d+))?/g, (_,a,b,c) => c ? '~'+a+'.'+b+'.'+c : '>='+a+'.'+b+'.0 <'+(+a+1))
    .replace(/==/g, '=').replace(/,\s*/g, ' ');
}
function inspect(dir) {
  const files = fs.readdirSync(dir, {withFileTypes:true}).filter(x => x.isFile()).map(x => x.name).sort();
  const has = f => files.includes(f);
  const get = f => read(path.join(dir,f));
  const languages = Object.keys(markers).filter(l => markers[l].some(has) || (l==='Python' && has('main.py')));
  const readme = files.find(x => /^readme(?:\.md|\.markdown|\.rst|\.txt)?$/i.test(x));
  const docs = get(readme || 'README.md');
  const commands = [], notes = [], manual = [];
  let fenced = false, eligible = false, heading = '';
  for (const raw of docs.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(?:\x60{3}|~~~)/.test(line)) {
      if (!fenced) eligible = /^(?:\x60{3}|~~~)(?:sh|shell|bash|console|powershell|cmd|zsh|terminal)?\s*$/i.test(line);
      fenced = !fenced; continue;
    }
    if (!fenced && /^#+\s/.test(line)) { heading = line.replace(/^#+\s*/, ''); continue; }
    if (/test|lint|deploy|production deployment|example output|optional/i.test(heading)) continue;
    const candidate = fenced && eligible ? line.replace(/^\$\s+/, '') :
      /^(?:\$\s+)(.+)$/.exec(line)?.[1] || /(?:run|start|launch|execute)\s+\x60([^\x60]+)\x60/i.exec(line)?.[1];
    if (candidate && !candidate.startsWith('#')) commands.push(candidate.slice(0,400));
    if (!fenced && /(?:must|required|requires?|before (?:running|starting)|prerequisite|manually|configure|set up|setup|install|migrat)/i.test(line) && line)
      notes.push(line.slice(0,400));
    if (!fenced && /(?:must|requires?|before (?:running|starting)|manually)\b/i.test(line) &&
      /(?:database|postgres|redis|mongo|mysql|migrat|daemon|docker|service|generate|provision|register)/i.test(line)) manual.push(line.slice(0,400));
  }
  const docker = has('Dockerfile') ? get('Dockerfile') : '';
  const images = [...docker.matchAll(/^\s*FROM\s+(?:--platform=\S+\s+)?([^\s#]+)/gmi)].map(m=>m[1]);
  const serviceImage = image => /(?:^|\/)(?:postgres(?:ql)?|redis|mongo(?:db)?|mariadb|mysql|rabbitmq|memcached|elasticsearch|valkey)(?:[:@]|$)/i.test(image);
  const compose = files.find(f => /^(?:docker-)?compose\.ya?ml$/i.test(f));
  const composeText = compose ? get(compose) : '';
  const services = [...images, ...[...composeText.matchAll(/^\s*image:\s*['"]?([^\s'"#]+)/gm)].map(x=>x[1])].filter(serviceImage);
  if (compose && /^\s+depends_on:/m.test(composeText) && !services.length) services.push('dependencies in ' + compose);
  const cmdLines = docker.split(/^\s*FROM\s+/im).pop().match(/^\s*CMD\s+(.+)$/gmi) || [];
  let dockerCommand;
  try { dockerCommand = JSON.parse(cmdLines.at(-1)?.replace(/^\s*CMD\s+/i,'')); } catch {}
  const nested = fs.readdirSync(dir,{withFileTypes:true}).filter(x=>x.isDirectory()&&!x.name.startsWith('.')&&!['node_modules','vendor','target'].includes(x.name))
    .filter(x=>Object.values(markers).flat().some(f=>fs.existsSync(path.join(dir,x.name,f)))).map(x=>x.name);
  return {dir,files,languages,commands:uniq(commands),notes:uniq(notes),manual:uniq(manual),images:uniq(images),services:uniq(services),compose,dockerCommand,nested,
    env:uniq(entries(get('.env.example')).map(e=>e.key))};
}
function plan(repo, language, edit) {
  const {dir,files} = repo;
  const has = f => fs.statSync(path.join(dir,f), {throwIfNoEntry:false})?.isFile();
  const get = f => edit?.file===f?edit.text:read(path.join(dir,f));
  const data = f => edit?.file===f?JSON.parse(edit.text):json(path.join(dir,f));
  const list = sub => fs.existsSync(path.join(dir,sub)) ? fs.readdirSync(path.join(dir,sub),{withFileTypes:true}) : [];
  let tools = [], install = [], choices = [], dependencies = [], available = [], manager, prefix = [];
  const versionHint=(tool, imageName=tool)=>{
    const asdf=get('.tool-versions').split(/\r?\n/).map(line=>line.trim().split(/\s+/)).find(words=>words[0]===tool);
    if(asdf)return asdf[1];
    const image=repo.images.map(s=>s.split('/').pop()).find(s=>s.startsWith(imageName+':'));
    return image?.slice(imageName.length+1).match(/^(\d+(?:\.\d+){0,2})(?:-|@|$)/)?.[1];
  };
  const issues = [];
  let setup=[];
  if (language === 'Node') {
    const m = data('package.json');
    const locks = uniq([['npm','npm-shrinkwrap.json'],['npm','package-lock.json'],['pnpm','pnpm-lock.yaml'],['yarn','yarn.lock'],['bun','bun.lock'],['bun','bun.lockb']].filter(x=>has(x[1])).map(x=>x[0]));
    const pm = String(m.packageManager || '').match(/^([a-z]+)@([^+]+)(?:\+.*)?$/);
    manager = pm?.[1] || locks[0] || 'npm';
    if (locks.some(x=>x!==manager)) issues.push('Conflicting package managers: ' + uniq([manager,...locks]).join(', '));
    if (!['npm','pnpm','yarn'].includes(manager) || (m.packageManager && !pm)) issues.push('Unsupported package manager: ' + (m.packageManager || manager));
    let pin = get('.nvmrc').trim() || get('.node-version').trim() || versionHint('nodejs','node') || m.engines?.node;
    if(pin==='lts/*' && process.release.lts)pin=process.versions.node.split('.')[0];
    if(/^lts\//i.test(pin||''))pin=({'lts/iron':'20','lts/jod':'22','lts/krypton':'24'})[pin.toLowerCase()]||pin;
    available=Object.keys(m.scripts||{}).map(k=>show([manager,'run',k]));
    tools = [entry('node',pin),entry(manager,pm?.[2])];
    const locked = locks.includes(manager);
    const yarnModern = !!(has('.yarnrc.yml') || pm && /^[2-9]\d*\./.test(pm[2]));
    install = [manager==='npm' ? ['npm',locked?'ci':'install'] : [manager,'install',...(locked?[manager==='pnpm'?'--frozen-lockfile':yarnModern?'--immutable':'--frozen-lockfile']:[])]];
    dependencies = uniq([...Object.keys(m.dependencies||{}),...Object.keys(m.devDependencies||{}),...Object.keys(m.optionalDependencies||{})]);
    const script = ['start','dev','serve'].find(k=>typeof m.scripts?.[k]==='string');
    if (script) choices = [manager==='npm' && script==='start'?['npm','start']:[manager,'run',script]];
    else if (has('server.js')) choices=[['node','server.js']];
    const startScript=String(m.scripts?.[script]||'');
    if(m.scripts?.build && !m.scripts?.['pre'+script] && /(?:\bnext\s+start|\bvite\s+preview|\bnode\s+\.?(?:\/)?(?:dist|build)\/)/.test(startScript))
      setup=[[manager,'run','build']];
  } else if (language==='Python') {
    const toml = get('pyproject.toml'), project = section(toml,'project');
    const pin=get('.python-version').trim() || pythonRange(str(project,'requires-python')) || versionHint('python');
    const poetry = has('poetry.lock') || /^\s*\[tool\.poetry\]/m.test(toml);
    const uv = !poetry && (has('uv.lock') || Boolean(toml && !has('requirements.txt')));
    tools = [entry('python',pin), poetry?'poetry':uv?'uv':'pip'];
    if (poetry) {install=[['poetry','install','--no-interaction']];prefix=['poetry','run'];}
    else if (uv) {install=[['uv','sync',...(has('uv.lock')?['--locked']:[])]];prefix=['uv','run','--no-sync'];}
    else if (has('requirements.txt')) install=[['python','-m','pip','install','-r','requirements.txt']];
    else tools=[entry('python',pin)];
    dependencies = has('requirements.txt') ? get('requirements.txt').split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith('#')) :
      [...(project.match(/^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m)?.[1] || '').matchAll(/["']([^"']+)["']/g)].map(m=>m[1]);
    const scripts = [...section(toml,'project.scripts').matchAll(/^\s*([\w.-]+)\s*=/gm)].map(m=>[m[1]]);
    if (has('manage.py')) choices=[['python','manage.py','runserver']];
    else if (has('main.py')) choices=[['python','main.py']];
    else if (has('__main__.py')) choices=[['python','.']];
    else choices=scripts;
  } else if (language==='Go') {
    const mod=get('go.mod');
    const pin=mod.match(/^toolchain\s+go([\d.]+)/m)?.[1] || mod.match(/^go\s+([\d.]+)/m)?.[1];
    tools=[entry('go',pin ? '>='+pin : versionHint('golang'))];
    install=[['go','mod','download']];
    dependencies=[...mod.matchAll(/^\s*(?:require\s+)?([\w.-]+\/[^\s]+)\s+v[\w.+-]+/gm)].map(m=>m[1]);
    const isMain = f => !f.endsWith('_test.go') && f.endsWith('.go') && /^\s*package\s+main\b/m.test(get(f)) && /\bfunc\s+main\s*\(/.test(get(f));
    if (files.some(isMain)) choices=[['go','run','.']];
    else choices=list('cmd').filter(e=>e.isDirectory()&&list('cmd/'+e.name).some(f=>f.isFile()&&isMain('cmd/'+e.name+'/'+f.name))).map(e=>['go','run','./cmd/'+e.name]);
  } else if (language==='Rust') {
    const toml=get('Cargo.toml'), pkg=section(toml,'package');
    const pin=str(section(get('rust-toolchain.toml'),'toolchain'),'channel') || get('rust-toolchain').trim() || versionHint('rust');
    const min=str(pkg,'rust-version');
    tools=[entry('rust',pin==='stable'?'*':pin||(min&&'>='+min))];
    install=[['cargo','build',...(has('Cargo.lock')?['--locked']:[])]];
    dependencies=[...section(toml,'dependencies').matchAll(/^\s*([\w-]+)\s*=/gm)].map(m=>m[1]);
    const bins=uniq([...(has('src/main.rs')?[str(pkg,'name')]:[]),...list('src/bin').filter(e=>e.isFile()&&e.name.endsWith('.rs')).map(e=>e.name.slice(0,-3)),
      ...toml.split(/^\s*\[\[bin\]\]\s*$/m).slice(1).map(s=>str(s.split(/^\s*\[/m)[0],'name'))].filter(Boolean));
    if (str(pkg,'default-run') || bins.length===1) choices=[['cargo','run']];
    else choices=bins.map(b=>['cargo','run','--bin',b]);
  } else if (language==='Ruby') {
    const gem=get('Gemfile'), locked=get('Gemfile.lock');
    tools=[entry('ruby',get('.ruby-version').trim().replace(/^ruby-/,'') || gem.match(/^\s*ruby\s+['"]([\d.]+)['"]/m)?.[1] || versionHint('ruby')),entry('bundler',locked.match(/^BUNDLED WITH\s*\n\s*([\d.]+)/m)?.[1])];
    dependencies=[...gem.matchAll(/^\s*gem\s+['"]([^'"]+)/gm)].map(m=>m[1]);
    install=[['bundle','install']];
    if (has('bin/rails')) choices=[['bundle','exec','rails','server']];
    else if (has('config.ru')) choices=[['bundle','exec','rackup']];
    else if (has('main.rb')) choices=[['bundle','exec','ruby','main.rb']];
  } else if (language==='PHP') {
    const m=data('composer.json');
    tools=[entry('php',m.require?.php || versionHint('php')), 'composer'];
    available=Object.keys(m.scripts||{}).map(k=>show(['composer','run-script',k]));
    dependencies=uniq([...Object.keys(m.require||{}),...Object.keys(m['require-dev']||{})]);
    install=[['composer','install','--no-interaction']];
    if (m.scripts?.start) choices=[['composer','run-script','start']];
    else if (has('artisan')) choices=[['php','artisan','serve']];
    else if (has('public/index.php')) choices=[['php','-S','127.0.0.1:8000','-t','public']];
    else if (has('index.php')) choices=[['php','-S','127.0.0.1:8000']];
  }
  function launch(argv) {
    if (!Array.isArray(argv) || !argv.every(s=>typeof s==='string') || !argv.length) return null;
    const [exe,...args]=argv;
    if (language==='Node') {
      if (exe==='node' && args[0] && !args[0].startsWith('-') && has(args[0])) return argv;
      if (exe===manager && args.length<=2 && !/^(?:pre|post)?(?:install|build|test|lint|format|typecheck|migrate|seed|generate|prepare|deploy)(?:$|:)/i.test(args.at(-1)) && (args.length===1 || args[0]==='run') && data('package.json').scripts?.[args.at(-1)]) return argv;
    }
    if (language==='Python' && /^python3?$/.test(exe) && args[0] && (has(args[0]) || (args[0]==='-m' && args[1] && !['pip','venv','ensurepip'].includes(args[1])))) return ['python',...args];
    if (language==='Python' && ['uvicorn','gunicorn','flask','streamlit'].includes(exe)) return argv;
    if (language==='Go' && exe==='go' && args[0]==='run') return argv;
    if (language==='Rust' && exe==='cargo' && args[0]==='run') return argv;
    if (language==='Ruby' && exe==='ruby' && args[0] && has(args[0])) return ['bundle','exec',...argv];
    if (language==='Ruby' && exe==='bundle' && args[0]==='exec') return argv;
    if (language==='PHP' && exe==='php' && (args[0]==='-S' || args[1]==='serve' || (args[0]&&has(args[0])))) return argv;
    return null;
  }
  const docs=repo.commands.map(splitCommand).map(launch).filter(Boolean);
  const fromDocker=launch(repo.dockerCommand);
  if (docs.length) choices=docs;
  else if (!choices.length && fromDocker) choices=[fromDocker];
  choices=uniq(choices.map(a=>JSON.stringify([...prefix,...a]))).map(x=>JSON.parse(x));
  const manual=uniq([...repo.manual,...repo.services.map(s=>'External service: '+s), ...repo.commands.filter(s=>/^(?:docker(?:-compose)?\s|(?:\S+\s+)*(?:migrate|db:migrate|db:prepare|generate)\b|(?:make|task)\s)/.test(s))]);
  return {language,tools,install,setup,dependencies,available,required:repo.env,choices,start:choices.length===1?choices[0]:[],issues,manual};
}
module.exports = {inspect,plan,markers,section};
