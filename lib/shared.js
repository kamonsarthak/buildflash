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
  if (!match || !['node','npm','pnpm','yarn','python','pip','uv','poetry','go','rust','ruby','bundler','php','composer','c-compiler','git'].includes(match[1]))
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
const show = argv => argv.map(x => /^[\w.@:/+=-]+$/.test(x) ? x : JSON.stringify(x)).join(' ');
module.exports = {fs,path,os,crypto,semver,home,hash,uniq,fail,mkdir,read,json,atomic,plainTarget,spec,command,splitCommand,show};
