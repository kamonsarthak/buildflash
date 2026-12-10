'use strict';
const {fs,path,semver,uniq,read,json,jsonc,splitCommand,show} = require('./shared');
const {entries} = require('./env');
const win = process.platform === 'win32';
const markers = {
  Node:['package.json'], Deno:['deno.json','deno.jsonc'], Python:['requirements.txt','pyproject.toml','Pipfile','setup.py'],
  Go:['go.mod'], Rust:['Cargo.toml'], Ruby:['Gemfile'], PHP:['composer.json'],
  Java:['pom.xml','build.gradle','build.gradle.kts','settings.gradle','settings.gradle.kts'],
  '.NET':[/\.(?:cs|fs|vb)proj$/i,/\.slnx?$/i], Elixir:['mix.exs']
};
// The toolchain entry each language requires. Static sites use the built-in server.
const mainTool = {Node:'node',Deno:'deno',Python:'python',Go:'go',Rust:'rust',Ruby:'ruby',PHP:'php',Java:'java','.NET':'dotnet',Elixir:'elixir',Static:null};
const marked = (names, language) => markers[language].some(m => typeof m === 'string' ? names.includes(m) : names.some(n => m.test(n)));
const skipDirs = new Set(['node_modules','vendor','target','bin','obj','build','dist','_build','deps','venv','env','__pycache__']);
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
function elixirRange(value) {
  return value?.replace(/~>\s*(\d+)\.(\d+)(?:\.(\d+))?/g, (_,a,b,c) => c ? '~'+a+'.'+b+'.'+c : '^'+a+'.'+b+'.0')
    .replace(/\s+and\s+/g, ' ').replace(/\s+or\s+/g, ' || ').replace(/==\s*/g, '=');
}
function executable(file) {
  try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; }
}
// Gradle releases and the newest Java each one can run on.
const gradleJava = [['6.7',15],['7.0',16],['7.3',17],['7.5',18],['7.6',19],['8.3',20],['8.5',21],['8.8',22],['8.10',23],['8.14',24],['9.1',25]];
function inspect(dir) {
  const listing = fs.readdirSync(dir, {withFileTypes:true});
  const files = listing.filter(x => x.isFile()).map(x => x.name).sort();
  const has = f => files.includes(f);
  const get = f => read(path.join(dir,f));
  const languages = Object.keys(markers).filter(l => marked(files, l) || (l==='Python' && (has('main.py') || has('app.py'))));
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
  const procfile = /^web:\s*(.+)$/m.exec(get('Procfile'))?.[1]?.trim();
  const nested = listing.filter(x=>x.isDirectory()&&!x.name.startsWith('.')&&!skipDirs.has(x.name))
    .filter(x=>{
      let names;
      try { names=fs.readdirSync(path.join(dir,x.name)); } catch { return false; }
      return Object.keys(markers).some(l=>marked(names,l));
    }).map(x=>x.name);
  if (!languages.length && !nested.length && has('index.html')) languages.push('Static');
  return {dir,files,languages,commands:uniq(commands),notes:uniq(notes),manual:uniq(manual),images:uniq(images),services:uniq(services),compose,dockerCommand,procfile,nested,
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
    // Without a lockfile, scripts that call bun or Bun's own config and types mark a Bun project.
    const bunUsed = has('bunfig.toml') || Object.values(m.scripts||{}).some(x=>/(?:^|[\s;&|(])bunx?\s/.test(String(x))) ||
      ['@types/bun','bun-types'].some(d=>m.devDependencies?.[d]||m.dependencies?.[d]);
    manager = pm?.[1] || locks[0] || (bunUsed ? 'bun' : 'npm');
    if (locks.some(x=>x!==manager)) issues.push('Conflicting package managers: ' + uniq([manager,...locks]).join(', '));
    if (!['npm','pnpm','yarn','bun'].includes(manager) || (m.packageManager && !pm)) issues.push('Unsupported package manager: ' + (m.packageManager || manager));
    let pin = get('.nvmrc').trim() || get('.node-version').trim() || versionHint('nodejs','node') || m.engines?.node;
    if(pin==='lts/*' && process.release.lts)pin=process.versions.node.split('.')[0];
    if(/^lts\//i.test(pin||''))pin=({'lts/iron':'20','lts/jod':'22','lts/krypton':'24'})[pin.toLowerCase()]||pin;
    available=Object.keys(m.scripts||{}).map(k=>show([manager,'run',k]));
    tools = [entry('node',pin),entry(manager,pm?.[2] || (manager==='bun' ? versionHint('bun') : undefined))];
    const locked = locks.includes(manager);
    const yarnModern = manager==='yarn' && !!(has('.yarnrc.yml') || pm && /^[2-9]\d*\./.test(pm[2]));
    install = [manager==='npm' ? ['npm',locked?'ci':'install'] : [manager,'install',...(locked?[yarnModern?'--immutable':'--frozen-lockfile']:[])]];
    dependencies = uniq([...Object.keys(m.dependencies||{}),...Object.keys(m.devDependencies||{}),...Object.keys(m.optionalDependencies||{})]);
    const script = ['start','dev','serve'].find(k=>typeof m.scripts?.[k]==='string');
    const mainFile = [m.module, m.main].find(f=>typeof f==='string' && has(f) && (manager==='bun' ? /\.[cm]?[jt]sx?$/ : /\.[cm]?js$/).test(f));
    if (script) choices = [manager==='npm' && script==='start'?['npm','start']:[manager,'run',script]];
    else if (mainFile) choices=[manager==='bun'?['bun','run',mainFile]:['node',mainFile]];
    else {
      const file=['server.js','app.js','index.js',...(manager==='bun'?['index.ts','server.ts']:[])].find(has);
      if (file) choices=[manager==='bun'?['bun','run',file]:['node',file]];
    }
    const startScript=String(m.scripts?.[script]||'');
    if(m.scripts?.build && !m.scripts?.['pre'+script] && /(?:\bnext\s+start|\bvite\s+preview|\bnode\s+\.?(?:\/)?(?:dist|build)\/)/.test(startScript))
      setup=[[manager,'run','build']];
  } else if (language === 'Deno') {
    const file = has('deno.json') ? 'deno.json' : 'deno.jsonc';
    const m = jsonc(get(file), file);
    // Deno 1 used `deno install` for global scripts, so require Deno 2 unless the repo pins a version.
    tools = [entry('deno', versionHint('deno') || '>=2')];
    install = [['deno','install',...(has('deno.lock')?['--frozen']:[])]];
    dependencies = Object.keys(m.imports || {});
    available = Object.keys(m.tasks || {}).map(k=>show(['deno','task',k]));
    const task = ['start','dev','serve'].find(k=>m.tasks?.[k]);
    const file2 = ['main.ts','main.js','mod.ts','server.ts','app.ts','index.ts','main.tsx'].find(has);
    if (task) choices = [['deno','task',task]];
    else if (file2) choices = [['deno','run','-A',file2]];
  } else if (language==='Python') {
    const toml = get('pyproject.toml'), project = section(toml,'project'), pipfile = get('Pipfile');
    const pipenvPin = str(section(pipfile,'requires'),'python_full_version') || str(section(pipfile,'requires'),'python_version');
    const pin=get('.python-version').trim() || pythonRange(str(project,'requires-python')) || pipenvPin || versionHint('python');
    const poetry = has('poetry.lock') || /^\s*\[tool\.poetry\]/m.test(toml);
    const uv = !poetry && (has('uv.lock') || Boolean(toml && !has('requirements.txt')));
    const pipenv = !poetry && !uv && !has('requirements.txt') && has('Pipfile');
    tools = [entry('python',pin), poetry?'poetry':uv?'uv':'pip'];
    if (poetry) {install=[['poetry','install','--no-interaction']];prefix=['poetry','run'];}
    else if (uv) {install=[['uv','sync',...(has('uv.lock')?['--locked']:[])]];prefix=['uv','run','--no-sync'];}
    else if (has('requirements.txt')) install=[['python','-m','pip','install','-r','requirements.txt']];
    // Pipenv uses the active Buildflash virtual environment.
    else if (pipenv) install=[['python','-m','pip','install','pipenv'],['python','-m','pipenv',has('Pipfile.lock')?'sync':'install']];
    else if (has('setup.py')) install=[['python','-m','pip','install','-e','.']];
    else tools=[entry('python',pin)];
    dependencies = has('requirements.txt') ? get('requirements.txt').split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!x.startsWith('#')) :
      pipenv ? [...section(pipfile,'packages').matchAll(/^\s*"?([\w.-]+)"?\s*=/gm)].map(m=>m[1]) :
      [...(project.match(/^\s*dependencies\s*=\s*\[([\s\S]*?)\]/m)?.[1] || '').matchAll(/["']([^"']+)["']/g)].map(m=>m[1]);
    const scripts = [...section(toml,'project.scripts').matchAll(/^\s*([\w.-]+)\s*=/gm)].map(m=>[m[1]]);
    const script = ['main.py','app.py','run.py','server.py','bot.py','start.py'].find(has);
    if (has('manage.py')) choices=[['python','manage.py','runserver']];
    else if (script) choices=[pythonEntry(script, get(script))];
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
  } else if (language==='Java') {
    const pom=get('pom.xml');
    const gradleFile=['build.gradle.kts','build.gradle'].find(has);
    const settings=get('settings.gradle.kts')||get('settings.gradle');
    const gradle=!pom || (!has('mvnw') && has('gradlew'));
    // Multi-project Gradle builds keep their plugins in the included subprojects.
    const included=[...settings.matchAll(/^\s*include\b(.*)$/gm)].flatMap(m=>[...m[1].matchAll(/["']:?([\w./:-]+)["']/g)].map(x=>x[1].replace(/:/g,'/')));
    const build=gradle?[gradleFile&&get(gradleFile),...included.map(p=>get(p+'/build.gradle.kts')||get(p+'/build.gradle'))].filter(Boolean).join('\n'):pom;
    const wrapper=name=>{
      if(win)return has(name+'.cmd')||has(name+'.bat')?['./'+name]:null;
      return has(name)?executable(path.join(dir,name))?['./'+name]:['sh','./'+name]:null;
    };
    const runner=wrapper(gradle?'gradlew':'mvnw');
    const exe=runner||[gradle?'gradle':'mvn'];
    const hinted=(versionHint('java')||'').match(/(\d+)(?:\.|$)/)?.[1] || get('.java-version').match(/(?:1\.)?(\d+)/)?.[1] ||
      get('.sdkmanrc').match(/^\s*java\s*=\s*(?:1\.)?(\d+)/m)?.[1] ||
      repo.images.map(s=>s.split('/').pop()).map(s=>/^(?:openjdk|eclipse-temurin|amazoncorretto|zulu-openjdk|sapmachine|ibm-semeru-runtimes):(\d+)/.exec(s)?.[1]||
        /^(?:maven|gradle):[\w.]*-(?:jdk|eclipse-temurin|amazoncorretto|openjdk|corretto)-?(\d+)/.exec(s)?.[1]).find(Boolean);
    // Gradle toolchains require that exact Java major version to be installed.
    const toolchain=gradle&&(build.match(/JavaLanguageVersion\.of\(\s*(\d+)/)?.[1] || build.match(/jvmToolchain\(\s*(\d+)/)?.[1]);
    const declared=hinted || pom.match(/<(?:maven\.compiler\.release|maven\.compiler\.source|maven\.compiler\.target|java\.version|release)>\s*(?:1\.)?(\d+)/)?.[1] ||
      build.match(/JavaLanguageVersion\.of\(\s*(\d+)/)?.[1] || build.match(/jvmToolchain\(\s*(\d+)/)?.[1] ||
      build.match(/JavaVersion\.VERSION_(?:1_)?(\d+)/)?.[1] || build.match(/(?:source|target)Compatibility\s*=\s*['"]?(?:1\.)?(\d+)/)?.[1];
    const gradleVersion=gradle&&semver.coerce(get('gradle/wrapper/gradle-wrapper.properties').match(/gradle-(\d+\.\d+(?:\.\d+)?)-(?:bin|all)\.zip/)?.[1]);
    const cap=gradleVersion?(semver.lt(gradleVersion,'6.7.0')?14:gradleJava.filter(([v])=>semver.gte(gradleVersion,semver.coerce(v))).at(-1)[1]):undefined;
    const range=toolchain?toolchain:declared&&cap&&+declared<=cap?'>='+declared+' <'+(cap+1):declared?'>='+declared:cap?'<'+(cap+1):undefined;
    tools=[entry('java',range),...(runner?[]:[gradle?'gradle':'maven'])];
    install=[[...exe,...(gradle?['classes']:['-B','-DskipTests','compile'])]];
    dependencies=gradle?uniq([...build.matchAll(/^\s*(?:implementation|api|compileOnly|runtimeOnly|developmentOnly)\s*\(?\s*['"]([^'":]+:[^'":]+)/gm)].map(m=>m[1])):
      uniq([...pom.matchAll(/<dependency>\s*<groupId>([^<]+)<\/groupId>\s*<artifactId>([^<]+)<\/artifactId>/g)].map(m=>m[1]+':'+m[2]));
    const spring=/spring-boot-maven-plugin|org\.springframework\.boot/.test(build), quarkus=/quarkus-maven-plugin|io\.quarkus/.test(build);
    if (gradle) {
      if (spring) choices=[[...exe,'bootRun']];
      else if (quarkus) choices=[[...exe,'quarkusDev']];
      else if (/\bid\s*\(?\s*['"]application['"]|apply\s+plugin:\s*['"]application['"]|^\s*application\s*(?:\{|$)|\bplugins\s*\{[^}]*?[\s;{]application\s*[\s;}]/m.test(build)) choices=[[...exe,'run']];
    } else {
      const mainClass=pom.match(/<mainClass>\s*([\w.$]+)\s*<\/mainClass>/)?.[1];
      if (spring) choices=[[...exe,'spring-boot:run']];
      else if (quarkus) choices=[[...exe,'quarkus:dev']];
      else if (/exec-maven-plugin/.test(pom) && mainClass) choices=[[...exe,'exec:java']];
      else if (mainClass) choices=[[...exe,'-q','exec:java','-Dexec.mainClass='+mainClass]];
    }
  } else if (language==='.NET') {
    let projects=files.filter(f=>/\.(?:cs|fs|vb)proj$/i.test(f));
    if (!projects.length) {
      const sln=files.find(f=>/\.slnx?$/i.test(f));
      const text=sln?get(sln):'';
      projects=[...text.matchAll(/^Project\("[^"]*"\)\s*=\s*"[^"]*",\s*"([^"]+\.(?:cs|fs|vb)proj)"/gm),...text.matchAll(/<Project\s+Path="([^"]+\.(?:cs|fs|vb)proj)"/g)]
        .map(m=>m[1].replace(/\\/g,'/')).filter(p=>!p.startsWith('../')&&!path.isAbsolute(p));
    }
    const runnable=projects.filter(p=>{
      const t=get(p);
      return !/Microsoft\.NET\.Test\.Sdk|<IsTestProject>\s*true/i.test(t) &&
        (/<OutputType>\s*(?:Win)?Exe\s*</i.test(t) || /Sdk="Microsoft\.NET\.Sdk\.(?:Web|Worker|BlazorWebAssembly)"/i.test(t));
    });
    const relevant=runnable.length?runnable:projects;
    const majors=relevant.flatMap(p=>[...(get(p).match(/<TargetFrameworks?>([^<]+)</)?.[1]||'').matchAll(/net(?:coreapp)?(\d+)\.\d/g)].map(m=>+m[1]));
    const sdk=has('global.json')?jsonc(get('global.json'),'global.json').sdk?.version:undefined;
    // A new SDK cannot run apps that target an older runtime, so pin the major version.
    tools=[entry('dotnet',sdk?'~'+sdk:majors.length?Math.max(...majors)+'.x':undefined)];
    install=[['dotnet','restore',...(runnable.length===1&&projects.length>1?[runnable[0]]:[])]];
    dependencies=uniq(relevant.flatMap(p=>[...get(p).matchAll(/<PackageReference\s+Include="([^"]+)"/g)].map(m=>m[1])));
    choices=runnable.map(p=>projects.length===1&&!p.includes('/')?['dotnet','run']:['dotnet','run','--project',p]);
  } else if (language==='Elixir') {
    const mix=get('mix.exs');
    const pin=(versionHint('elixir')||'').replace(/-otp-\d+$/,'') || elixirRange(mix.match(/\belixir:\s*"([^"]+)"/)?.[1]);
    tools=[entry('elixir',pin)];
    install=[['mix','local.hex','--force','--if-missing'],['mix','local.rebar','--force','--if-missing'],['mix','deps.get']];
    dependencies=uniq([...mix.matchAll(/\{\s*:(\w+)\s*,/g)].map(m=>m[1]).filter(d=>!['mod','extra_applications'].includes(d)));
    if (/\{\s*:phoenix\s*,/.test(mix)) choices=[['mix','phx.server']];
    else if (/\bmod:\s*\{/.test(mix)) choices=[['mix','run','--no-halt']];
    else choices=[['mix','run']];
  } else if (language==='Static') {
    choices=[['bflash-serve','.']];
  }
  // Dependencies fetched straight from a git repository need a git executable.
  const gitDeps = {
    Node: () => Object.values({...data('package.json').dependencies,...data('package.json').devDependencies,...data('package.json').optionalDependencies})
      .some(v=>/^(?:git\+|git:|github:|gitlab:|bitbucket:)|^[\w-]+\/[\w.-]+(?:#.*)?$/.test(String(v))),
    Python: () => /(?:^|\s|@\s*)git\+(?:https?|ssh|git):/m.test(get('requirements.txt')+'\n'+get('pyproject.toml')) || /^\s*\w[\w.-]*\s*=\s*\{[^}]*\bgit\s*=/m.test(get('Pipfile')),
    Rust: () => /\bgit\s*=\s*["']/.test(get('Cargo.toml')),
    Ruby: () => /^\s*gem\b.*(?:\bgit(?:hub)?:|:git\s*=>|:github\s*=>)/m.test(get('Gemfile')),
    PHP: () => (data('composer.json').repositories ? [].concat(Object.values(data('composer.json').repositories)) : []).some(r=>['vcs','git','github','gitlab'].includes(r?.type)),
    Elixir: () => /\{\s*:\w+\s*,[^}]*\b(?:git|github):\s*"/.test(get('mix.exs'))
  }[language];
  if (gitDeps?.() && !tools.some(t=>/^git(?:@|$)/.test(t))) tools.push('git');
  function launch(argv) {
    if (!Array.isArray(argv) || !argv.every(s=>typeof s==='string') || !argv.length) return null;
    const [exe,...args]=argv;
    if (language==='Node') {
      if (exe==='node' && args[0] && !args[0].startsWith('-') && has(args[0])) return argv;
      if (exe==='bun' && manager==='bun' && args[0]==='run' && args[1] && has(args[1])) return argv;
      if (exe===manager && args.length<=2 && !/^(?:pre|post)?(?:install|build|test|lint|format|typecheck|migrate|seed|generate|prepare|deploy)(?:$|:)/i.test(args.at(-1)) && (args.length===1 || args[0]==='run') && data('package.json').scripts?.[args.at(-1)]) return argv;
    }
    if (language==='Deno' && exe==='deno' && ['run','task','serve'].includes(args[0]) && args.length>1) return argv;
    if (language==='Python' && /^python3?$/.test(exe) && args[0] && (has(args[0]) || (args[0]==='-m' && args[1] && !['pip','venv','ensurepip'].includes(args[1])))) return ['python',...args];
    if (language==='Python' && ['uvicorn','gunicorn','hypercorn','daphne','flask','streamlit','fastapi','chainlit','gradio','panel'].includes(exe)) return argv;
    if (language==='Go' && exe==='go' && args[0]==='run') return argv;
    if (language==='Rust' && exe==='cargo' && args[0]==='run') return argv;
    if (language==='Ruby' && exe==='ruby' && args[0] && has(args[0])) return ['bundle','exec',...argv];
    if (language==='Ruby' && exe==='bundle' && args[0]==='exec') return argv;
    if (language==='PHP' && exe==='php' && (args[0]==='-S' || args[1]==='serve' || (args[0]&&has(args[0])))) return argv;
    if (language==='Java' && /^(?:mvn|gradle|(?:\.\/)?(?:mvnw|gradlew)(?:\.cmd|\.bat)?)$/.test(exe) &&
      args.some(a=>/^(?:spring-boot:run|quarkus:dev|exec:java|bootRun|run|quarkusDev)$/.test(a))) return argv;
    if (language==='.NET' && exe==='dotnet' && ['run','watch'].includes(args[0])) return argv;
    if (language==='Elixir' && exe==='mix' && ['phx.server','run'].includes(args[0])) return argv;
    return null;
  }
  const docs=repo.commands.map(splitCommand).map(launch).filter(Boolean);
  const fromProcfile=launch(splitCommand(repo.procfile||''));
  const fromDocker=launch(repo.dockerCommand);
  if (docs.length) choices=docs;
  else if (fromProcfile) choices=[fromProcfile];
  else if (!choices.length && fromDocker) choices=[fromDocker];
  choices=uniq(choices.map(a=>JSON.stringify([...prefix,...a]))).map(x=>JSON.parse(x));
  const manual=uniq([...repo.manual,...repo.services.map(s=>'External service: '+s), ...repo.commands.filter(s=>/^(?:docker(?:-compose)?\s|(?:\S+\s+)*(?:migrate|db:migrate|db:prepare|generate)\b|(?:make|task)\s)/.test(s))]);
  return {language,tools,install,setup,dependencies,available,required:repo.env,choices,start:choices.length===1?choices[0]:[],issues,manual};
}
// Pick how to launch a Python entry file, recognizing common web frameworks.
function pythonEntry(file, text) {
  const mod=file.slice(0,-3);
  const guarded=/if\s+__name__\s*==\s*["']__main__["']/.test(text);
  if (/^\s*(?:import\s+streamlit|from\s+streamlit\s+import)/m.test(text)) return ['python','-m','streamlit','run',file];
  const fast=/^(\w+)\s*(?::\s*\w+\s*)?=\s*FastAPI\(/m.exec(text);
  if (fast && !guarded && !/uvicorn\.run\(/.test(text)) return ['python','-m','uvicorn',mod+':'+fast[1]];
  const flask=/^(\w+)\s*=\s*Flask\(/m.exec(text);
  if (flask && !guarded && !/\.run\(/.test(text)) return ['python','-m','flask','--app',mod+':'+flask[1],'run'];
  return ['python',file];
}
module.exports = {inspect,plan,markers,mainTool,section};
