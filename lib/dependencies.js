'use strict';
const {fs,path,read,plainTarget,atomic,hash,fail}=require('./shared');

const manifests={Node:['package.json'],Deno:['deno.json'],Python:['requirements.txt','pyproject.toml','Pipfile'],Go:['go.mod'],Rust:['Cargo.toml'],Ruby:['Gemfile'],PHP:['composer.json'],
  Java:['pom.xml','build.gradle','build.gradle.kts'],Elixir:['mix.exs']};
function manifestFile(dir, language, edit) {
  const names=manifests[language]||[];
  if(!edit)return names.find(name=>fs.existsSync(path.join(dir,name)));
  if(!names.includes(edit.file)||typeof edit.text!=='string'||edit.text.length>2*1024*1024)fail('Invalid dependency manifest edit.');
  const file=path.join(dir,edit.file);
  plainTarget(file);
  const current=read(file);
  if(current!==edit.text && hash(current)!==edit.before)fail(edit.file+' changed since the dependency edit. Review the current manifest with bflash init.');
  return edit.file;
}
function applyEdit(dir,language,edit) {
  if(!edit)return;
  const file=path.join(dir,manifestFile(dir,language,edit));
  const current=read(file);
  if(current===edit.text)return;
  atomic(file,edit.text,fs.statSync(file).mode & 0o777);
}
async function editDependencies(dir,language,previous,ask) {
  const file=manifestFile(dir,language,previous);
  if(!file)fail('There is no dependency manifest to edit. You can specify an install command.');
  const original=read(path.join(dir,file));
  let text=previous?.text??original;
  if(file.endsWith('.json')) {
    const fields=language==='Node'?['dependencies','devDependencies','optionalDependencies','peerDependencies']:language==='Deno'?['imports']:['require','require-dev'];
    const manifest=JSON.parse(text);
    const groups=Object.fromEntries(fields.filter(k=>k in manifest).map(k=>[k,manifest[k]]));
    console.log('Dependency groups in '+file+'\n'+JSON.stringify(groups,null,2));
    const input=await ask('Enter replacement dependency groups as JSON, or press Enter to keep them: ');
    if(!input.trim())return previous;
    const change=JSON.parse(input);
    if(!change||Array.isArray(change)||typeof change!=='object'||Object.entries(change).some(([k,v])=>
      !fields.includes(k)||!v||Array.isArray(v)||typeof v!=='object'||!Object.values(v).every(x=>typeof x==='string')))
      fail('Use dependency groups mapping package names to version strings.');
    for(const key of fields)delete manifest[key];
    Object.assign(manifest,change);
    text=JSON.stringify(manifest,null,2)+'\n';
  } else {
    const lines=text.trimEnd().split(/\r?\n/);
    console.log(file+' dependency editor. Use "set N TEXT", "add TEXT", "drop N", "done", or "cancel".');
    while(true){
      console.log(lines.map((line,i)=>String(i+1).padStart(3)+'  '+line).join('\n'));
      const input=(await ask('Edit: ')).trim();
      if(input==='cancel')return previous;
      if(input==='done')break;
      const m=/^(add|set|drop)(?:\s+(.+))?$/.exec(input);
      if(m?.[1]==='add' && m[2]){lines.push(m[2]);continue;}
      const op=/^(set|drop)\s+(\d+)(?:\s+(.*))?$/.exec(input);
      const index=op&&Number(op[2])-1;
      if(!op || index<0 || index>=lines.length){console.log('Choose a displayed line number.');continue;}
      if(op[1]==='drop')lines.splice(index,1);else lines[index]=op[3]||'';
    }
    text=lines.join(original.includes('\r\n')?'\r\n':'\n')+(original.includes('\r\n')?'\r\n':'\n');
  }
  if(text===original)return;
  return {file,before:hash(original),text};
}
function unlockedInstall(language,commands) {
  return commands.map(argv=>{
    const args=argv.filter(x=>!['--frozen-lockfile','--immutable','--locked'].includes(x));
    if(args[0]==='npm'&&args[1]==='ci')args[1]='install';
    if(args[0]==='composer'&&args[1]==='install')args[1]='update';
    return args;
  });
}
module.exports={manifestFile,applyEdit,editDependencies,unlockedInstall};
