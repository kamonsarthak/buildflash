'use strict';
const {fs,path,home,mkdir,hash,fail,crypto} = require('./shared');
const {Readable,Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');
const {setTimeout:delay} = require('node:timers/promises');
async function locked(key, action) {
  // OS-backed lock. A killed process releases it, including during the first install.
  const {DatabaseSync}=require('node:sqlite');
  const dir=path.join(home(),'locks');mkdir(dir);
  const db=new DatabaseSync(path.join(dir,hash(key)+'.sqlite'));
  try {
    for (;;) {
      try {db.exec('BEGIN IMMEDIATE');break;}
      catch(e){if(e.errcode!==5 && e.errcode!==6)throw e;await delay(250);}
    }
    return await action();
  } finally {db.close();}
}
async function download(url, target, expected, fetcher=fetch) {
  if(!/^https:\/\//.test(url)||!/^[a-f0-9]{64}$/.test(expected))fail('Invalid verified download metadata.');
  const temp=target+'.'+crypto.randomUUID()+'.part';
  mkdir(path.dirname(target));
  try {
    const response=await fetcher(url,{signal:AbortSignal.timeout(180000)});
    if(!response.ok || (response.url && !response.url.startsWith('https:')))fail('Download failed for '+url+' (HTTP '+response.status+').');
    const digest=crypto.createHash('sha256');let size=0;
    const check=new Transform({transform(chunk,enc,cb){
      size+=chunk.length;if(size>150*1024*1024)return cb(new Error('Download exceeded its size limit.'));
      digest.update(chunk);cb(null,chunk);
    }});
    await pipeline(Readable.fromWeb(response.body),check,fs.createWriteStream(temp,{flags:'wx',mode:0o700}));
    if(digest.digest('hex')!==expected)fail('Checksum mismatch for '+url);
    fs.renameSync(temp,target);
  } finally {fs.rmSync(temp,{force:true});}
}
module.exports={locked,download};
