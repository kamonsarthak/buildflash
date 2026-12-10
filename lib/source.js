'use strict';
// Remote repositories: bflash run https://github.com/owner/repo
const {spawnSync} = require('node:child_process');
const {fs,path,fail} = require('./shared');
const {run,capture,locate} = require('./process');
const hosts = /^(?:github\.com|gitlab\.com|bitbucket\.org|codeberg\.org|git\.sr\.ht)\//i;
function parseSource(arg) {
  if (typeof arg !== 'string' || arg.startsWith('-') || !/^[\w.~:/@%+-]+$/.test(arg)) return null;
  let url;
  if (/^(?:https?|ssh|git):\/\/[^/]+\/.+/i.test(arg) || /^[\w.-]+@[\w.-]+:[^/].*/.test(arg)) url = arg;
  else if (hosts.test(arg) && arg.split('/').filter(Boolean).length >= 3) url = 'https://' + arg;
  else return null;
  // Browser links such as /owner/repo/tree/BRANCH/PATH name a branch and a subdirectory.
  let rest;
  const browse = /^(https?:\/\/(?:github\.com|gitlab\.com|codeberg\.org)\/[^/]+\/[^/]+?)(?:\.git)?\/(?:-\/)?(?:tree|blob|src\/branch)\/(.+)$/i.exec(url);
  if (browse) { url = browse[1]; rest = decodeURIComponent(browse[2]).replace(/\/+$/, ''); }
  url = url.replace(/\/+$/, '');
  const name = url.split(/[/:]/).filter(Boolean).pop().replace(/\.git$/i, '');
  if (!name || name === '.' || name === '..') return null;
  return rest ? {url, name, rest} : {url, name};
}
const same = (a, b) => {
  const norm = u => String(u).trim().replace(/\/+$/, '').replace(/\.git$/i, '').replace(/^ssh:\/\/git@([^/]+)\//, 'https://$1/')
    .replace(/^git@([^:]+):/, 'https://$1/').replace(/^http:/, 'https:').toLowerCase();
  return norm(a) === norm(b);
};
const hostOf = url => (/^[\w.-]+@([\w.-]+):/.exec(url) || /^\w+:\/\/(?:[^@/]+@)?([^/:]+)/.exec(url) || [])[1] || 'the server';
const ssh = url => /^ssh:\/\//i.test(url) || /^[\w.-]+@[\w.-]+:/.test(url);
// Turn git's failure output into an explanation a person can act on.
function explain(url, output) {
  const host = hostOf(url), detail = output.trim().split(/\r?\n/).filter(Boolean).slice(-3).join('\n  ');
  if (/Could not resolve host|Could not resolve hostname|Name or service not known|getaddrinfo|Failed to connect|Couldn't connect|Connection timed out|timed out after|Network is unreachable|Connection refused/i.test(output))
    return 'Cannot reach ' + host + ' to download ' + url + '. Check your internet connection, proxy or VPN and try again.\n  git: ' + detail;
  if (/cannot run ssh|ssh: (?:command )?not found|unable to fork|'ssh' is not recognized/i.test(output))
    return url + ' is an SSH address, but this computer has no SSH client (ssh) installed.\n' +
      '  Install OpenSSH with your package manager, or use the HTTPS URL instead (https://' + host + '/' + url.replace(/^[^:]+:|^ssh:\/\/[^/]+\//, '').replace(/\.git$/, '') + ').';
  if (/Host key verification failed/i.test(output))
    return 'SSH does not trust ' + host + ' yet, so ' + url + ' could not be downloaded.\n' +
      '  Connect once with: ssh -T git@' + host + '  (confirm the host key), or use the HTTPS URL instead.';
  if (/Permission denied \(publickey|no supported authentication methods/i.test(output))
    return host + ' did not accept an SSH key from this computer, so ' + url + ' could not be downloaded.\n' +
      '  Either the repository does not exist or is private, or no SSH key here is linked to an account with access.\n' +
      '  Add your public key to your ' + host + ' account (or load it into ssh-agent), or use the HTTPS URL instead.';
  if (/Repository not found|repository '.*' not found|could not be found|does not exist|could not read Username|could not read Password|terminal prompts disabled|Cannot prompt because|unable to get (?:password|username)|Logon failed|Authentication failed|Access denied|Invalid username or password|HTTP Basic|\b40[134]\b|Could not read from remote repository|not authorized|no access/i.test(output)) {
    const login = ssh(url) ? 'make sure your SSH key is added to your ' + host + ' account and loaded (ssh-add)' : /github\.com$/i.test(host) ? 'run "gh auth login" (GitHub CLI) or sign in through Git Credential Manager' :
      /gitlab\.com$/i.test(host) ? 'run "glab auth login" (GitLab CLI) or set up a personal access token with git' :
      'set up git credentials (a credential helper or personal access token) for ' + host;
    return 'Cannot access ' + url + '. The repository does not exist, is private, or your account does not have access to it.\n' +
      '  - Check the URL for typos.\n' +
      '  - If it is private and you have access: ' + login + ', then run bflash again.' +
      (ssh(url) ? '' : '\n  - Or use the SSH URL if your SSH key is on your ' + host + ' account.') +
      '\n  - If it belongs to someone else, ask the owner for access.';
  }
  return 'git could not download ' + url + ':\n  ' + (detail || 'no output');
}
// Ask the server for its branches without ever prompting. Credentials git already
// has (credential helper, SSH agent) are still used, so private repos you can read work.
function probe(url, env) {
  const git = locate('git', env);
  const quiet = {...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: '', SSH_ASKPASS: ''};
  delete quiet.SSH_ASKPASS_REQUIRE;
  if (!env.GIT_SSH_COMMAND && !env.GIT_SSH) quiet.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o ConnectTimeout=20';
  const r = spawnSync(git, ['-c', 'credential.interactive=never', '-c', 'core.askPass=', 'ls-remote', '--symref', '--', url, 'HEAD', 'refs/heads/*'],
    {env: quiet, encoding: 'utf8', timeout: 90000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024});
  if (r.error?.code === 'ETIMEDOUT') fail('Timed out contacting ' + hostOf(url) + ' for ' + url + '. Check your connection and try again.');
  if (r.error) throw r.error;
  if (r.status !== 0) fail(explain(url, (r.stderr || '') + '\n' + (r.stdout || '')));
  const heads = [...r.stdout.matchAll(/^[0-9a-f]+\trefs\/heads\/(.+)$/gm)].map(m => m[1]);
  const def = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(r.stdout)?.[1];
  return {heads, def};
}
// Split "BRANCH/PATH" using the branch names the server reported (branches may contain slashes).
function locateRef(rest, heads) {
  if (!rest) return {};
  const branch = heads.filter(h => rest === h || rest.startsWith(h + '/')).sort((a, b) => b.length - a.length)[0];
  if (!branch) fail('Branch not found in the repository link: ' + rest.split('/')[0] + '. Check the link or use the plain repository URL.');
  return {branch, sub: rest.slice(branch.length + 1)};
}
function within(target, sub) {
  if (!sub) return target;
  let dir = path.resolve(target, sub);
  if (dir !== target && !dir.startsWith(target + path.sep)) return target;
  if (fs.statSync(dir, {throwIfNoEntry: false})?.isFile()) dir = path.dirname(dir);
  if (!fs.statSync(dir, {throwIfNoEntry: false})?.isDirectory()) {
    console.log('The link names ' + sub + ', which is not in the checkout. Using the repository root.');
    return target;
  }
  return dir;
}
async function checkout(source, target, {managed}) {
  let env = {...process.env};
  if (fs.existsSync(target)) {
    const st = fs.lstatSync(target);
    if (st.isDirectory() && fs.existsSync(path.join(target, '.git'))) {
      const origin = capture(['git', '-C', target, 'remote', 'get-url', 'origin'], env, target).trim().split('\n')[0];
      if (!origin || same(origin, source.url)) {
        console.log('Using existing checkout ' + target);
        // Without contacting the server the branch is unknown, so treat the link's first segment as the branch.
        const sub = source.rest && source.rest.split('/').slice(1).join('/');
        return within(target, sub);
      }
    }
    fail(target + ' already exists and is not a checkout of ' + source.url + '. Choose another location with --dir.');
  }
  if (!locate('git', env)) env = await managed(['git'], path.dirname(target), env);
  const {heads, def} = probe(source.url, env);
  if (!heads.length && !def) fail(source.url + ' is an empty repository. There is nothing to run yet.');
  const {branch, sub} = locateRef(source.rest, heads);
  console.log('Cloning ' + source.url + (branch && branch !== def ? ' (branch ' + branch + ')' : '') + ' into ' + target);
  fs.mkdirSync(path.dirname(target), {recursive: true});
  try {
    await run(['git', '-c', 'credential.interactive=never', 'clone', '--depth', '1', '--recurse-submodules', '--shallow-submodules',
      ...(branch ? ['--branch', branch] : []), '--', source.url, target],
      {...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never'}, path.dirname(target));
  } catch (e) {
    fs.rmSync(target, {recursive: true, force: true});
    fail('Cloning ' + source.url + ' failed (' + e.message + '). git\'s message above has the details.');
  }
  return within(target, sub);
}
module.exports = {parseSource, checkout, same, explain, locateRef};
