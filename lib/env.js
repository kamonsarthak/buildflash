'use strict';
const {fs,path,read,atomic,plainTarget,fail,uniq} = require('./shared');
const validKey = /^[A-Za-z_][A-Za-z_0-9]*$/;
function entries(source) {
  const result = [];
  const lines = source.match(/[^\n]*(?:\n|$)/g) || [];
  let offset=0;
  for (let i=0;i<lines.length;i++) {
    const line=lines[i], start=offset;
    offset+=line.length;
    const m=/^[ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*(.*?)[\r\n]*$/.exec(line);
    if (!m) continue;
    let raw=m[2], value='';
    if (raw[0]==='"' || raw[0]==="'") {
      const quote=raw[0];
      let pos=1, closed=false;
      while (!closed) {
        while (pos<raw.length) {
          const ch=raw[pos++];
          if (ch===quote) {closed=true;break;}
          if (ch==='\\' && quote==='"' && pos<raw.length) {
            const esc=raw[pos++]; value+=({n:'\n',r:'\r',t:'\t','"':'"','\\':'\\'})[esc] ?? ('\\'+esc);
          } else value+=ch;
        }
        if (!closed) {
          if (i+1>=lines.length || !lines[i+1]) fail('Unclosed quote in environment variable '+m[1]);
          const next=lines[++i]; offset+=next.length; raw+='\n'+next.replace(/\r?\n$/,'');
        }
      }
    } else value=raw.replace(/#.*$/,'').trim();
    result.push({key:m[1],value,start,end:offset});
  }
  return result;
}
const toMap = text => Object.fromEntries(entries(text).map(e=>[e.key,e.value]));
function blank(value) {
  return typeof value!=='string' || !value.trim() || /^(?:<[^>]+>|\$\{[^}]+\}|(?:your|replace|insert|enter)[- _].*|(?:change|replace)[-_ ]?me.*|todo|tbd|placeholder|(?:sk[-_])?(?:your[-_].*|x{3,})|example(?:[-_](?:key|token|secret))?)$/i.test(value.trim());
}
function inspectEnv(dir, keys) {
  const file=path.join(dir,'.env');
  plainTarget(file);
  const existed=fs.existsSync(file);
  const template=read(path.join(dir,'.env.example')), original=existed?read(file):template;
  const defaults=toMap(template), local=toMap(original);
  const values={...defaults,...local,...process.env};
  for (const key of keys) {
    // An empty exported variable may coexist with a real value in the user's .env.
    const preferred=[process.env[key],local[key],Object.hasOwn(local,key)?undefined:defaults[key]].find(v=>!blank(v));
    if (preferred!==undefined) values[key]=preferred;
  }
  const missing=keys.filter(key=>blank(values[key]));
  return {file,existed,template,original,defaults,local,values,missing};
}
function encode(value) {return JSON.stringify(value);}
async function setupEnv(dir, keys, ask) {
  const state=inspectEnv(dir,keys), updates=new Map();
  if (state.missing.length&&!ask) fail('Missing environment values: '+state.missing.join(', ')+'. Run bflash run in a terminal to enter them, or supply them in the environment.');
  for (const key of state.missing) {
    let answer;
    do {answer=await ask(key+' (hidden): ',true);} while(blank(answer));
    updates.set(key,answer);state.values[key]=answer;
  }
  // Fill newly introduced template defaults without changing existing assignments.
  const additions=uniq([...Object.keys(state.defaults),...keys]).filter(key=>!Object.hasOwn(state.local,key));
  let output=state.original;
  for (const e of entries(state.original).reverse()) {
    if (updates.has(e.key)) {
      const eol=state.original.slice(e.start,e.end).match(/\r?\n$/)?.[0]||'';
      output=output.slice(0,e.start)+e.key+'='+encode(updates.get(e.key))+eol+output.slice(e.end);
    }
  }
  for (const key of additions) {
    if (Object.hasOwn(state.defaults,key)||updates.has(key)) {
      if (output && !output.endsWith('\n')) output+='\n';
      output+=key+'='+encode(updates.get(key)??state.defaults[key])+'\n';
    }
  }
  if ((!state.existed && (state.template||output))||output!==state.original) atomic(state.file,output);
  return {...state.defaults,...toMap(output),...Object.fromEntries(updates)};
}
module.exports={entries,blank,validKey,inspectEnv,setupEnv};
