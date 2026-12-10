'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const semver = require('../vendor/semver');

const home = () => path.resolve(process.env.BUILDFLASH_HOME || path.join(os.homedir(), '.buildflash'));
const hash = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 24);
const uniq = values => [...new Set(values)];
const fail = message => { throw new Error(message); };
const mkdir = dir => fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
function read(file, limit = 2 * 1024 * 1024) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > limit) fail('Cannot inspect ' + path.basename(file) + ' (expected a small regular file).');
    return fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch (e) { if (e.code === 'ENOENT') return ''; throw e; }
}
function json(file) {
  try { return JSON.parse(read(file)); }
  catch (e) { fail('Cannot read ' + path.basename(file) + ' as JSON: ' + e.message); }
}
function atomic(file, content, mode=0o600) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try { fs.writeFileSync(tmp, content, { flag: 'wx', mode }); fs.renameSync(tmp, file); }
  finally { fs.rmSync(tmp, { force: true }); }
}
function plainTarget(file) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (st && !st.isFile()) fail('Expected a regular file at ' + file);
}
function spec(value) {
  const match = typeof value === 'string' && /^([a-z][a-z0-9-]*)(?:@(.+))?$/.exec(value);
  if (!match || !['node','npm','pnpm','yarn','bun','deno','python','pip','uv','poetry','go','rust','ruby','bundler','php','composer','java','maven','gradle','dotnet','elixir','c-compiler','git'].includes(match[1]))
    fail('Unsupported toolchain entry: ' + value);
  const range = match[2] || '*';
  if (!semver.validRange(range)) fail('Unsupported version constraint for ' + match[1] + ': ' + range);
  return {name: match[1], range};
}
function command(value) {
  if (Array.isArray(value) && value.length && value.every(s => typeof s === 'string' && s.length && !/[\0\r\n]/.test(s))) return value;
  fail('Commands must be nonempty JSON arrays of arguments.');
}
function splitCommand(line) {
  // Documentation commands are data. Never evaluate a shell expression.
  if (!line || /[;&|<>$\x60\\\r\n]/.test(line)) return null;
  const tokens = line.trim().match(/"[^"]*"|'[^']*'|[^\s"']+/g);
  if (!tokens || tokens.join(' ') !== line.trim().replace(/\s+/g, ' ')) return null;
  return tokens.map(x => x.replace(/^(['"])(.*)\1$/, '$2'));
}
function jsonc(text, name='JSON file') {
  // JSON with comments and trailing commas, as used by deno.jsonc and tsconfig files.
  let out='', i=0, str=false;
  while (i<text.length) {
    const c=text[i], n=text[i+1];
    if (str) { out+=c; if (c==='\\') {out+=n??'';i+=2;continue;} if (c==='"') str=false; i++; continue; }
    if (c==='"') {str=true;out+=c;i++;continue;}
    if (c==='/'&&n==='/') {while(i<text.length&&text[i]!=='\n')i++;continue;}
    if (c==='/'&&n==='*') {const end=text.indexOf('*/',i+2);i=end<0?text.length:end+2;continue;}
    out+=c;i++;
  }
  try { return JSON.parse(out.replace(/,(\s*[}\]])/g,'$1')||'{}'); }
  catch (e) { fail('Cannot read '+name+' as JSON: '+e.message); }
}
const show = argv => argv.map(x => /^[\w.@:/+=-]+$/.test(x) ? x : JSON.stringify(x)).join(' ');
module.exports = {fs,path,os,crypto,semver,home,hash,uniq,fail,mkdir,read,json,jsonc,atomic,plainTarget,spec,command,splitCommand,show};
