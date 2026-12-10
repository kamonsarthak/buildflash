'use strict';
// Minimal static file server for plain HTML sites: bflash-serve [DIR]
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const types={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.css':'text/css; charset=utf-8',
  '.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8',
  '.map':'application/json; charset=utf-8','.txt':'text/plain; charset=utf-8','.md':'text/plain; charset=utf-8',
  '.xml':'application/xml; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg',
  '.gif':'image/gif','.webp':'image/webp','.avif':'image/avif','.ico':'image/x-icon','.woff':'font/woff','.woff2':'font/woff2',
  '.ttf':'font/ttf','.otf':'font/otf','.wasm':'application/wasm','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg',
  '.wav':'audio/wav','.pdf':'application/pdf','.webmanifest':'application/manifest+json'};
function resolve(root,url) {
  let pathname;
  try {pathname=decodeURIComponent(new URL(url,'http://localhost').pathname);} catch {return null;}
  if(pathname.includes('\0'))return null;
  const file=path.resolve(root,'.'+pathname);
  if(file!==root && !file.startsWith(root+path.sep))return null;
  // Do not serve dotfiles such as .env or .git.
  if(path.relative(root,file).split(path.sep).some(part=>part.startsWith('.')))return null;
  return file;
}
function serve(root,{port,host}={}) {
  root=fs.realpathSync(path.resolve(root));
  const server=http.createServer((req,res)=>{
    const send=(status,body)=>{res.writeHead(status,{'content-type':'text/plain; charset=utf-8'});res.end(body);};
    if(req.method!=='GET'&&req.method!=='HEAD')return send(405,'Method not allowed');
    let file=resolve(root,req.url);
    if(!file)return send(404,'Not found');
    let stat=fs.statSync(file,{throwIfNoEntry:false});
    if(stat?.isDirectory()) {
      if(!req.url.split('?')[0].endsWith('/')){res.writeHead(301,{location:req.url.replace(/^([^?]*)/,'$1/')});return res.end();}
      file=path.join(file,'index.html');stat=fs.statSync(file,{throwIfNoEntry:false});
    }
    if(!stat?.isFile())return send(404,'Not found');
    try {if(!fs.realpathSync(file).startsWith(root+path.sep))return send(404,'Not found');} catch {return send(404,'Not found');}
    res.writeHead(200,{'content-type':types[path.extname(file).toLowerCase()]||'application/octet-stream','content-length':stat.size,'cache-control':'no-cache'});
    if(req.method==='HEAD')return res.end();
    fs.createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  });
  return new Promise((ok,fail)=>{
    server.once('error',fail);
    server.listen(port??0,host||'127.0.0.1',()=>ok(server));
  });
}
if(require.main===module) {
  const port=Number(process.env.PORT||8000), host=process.env.HOST||'127.0.0.1';
  serve(process.argv[2]||'.',{port,host}).then(server=>{
    const a=server.address();
    console.log('Serving '+path.resolve(process.argv[2]||'.')+' at http://'+(a.address.includes(':')?'['+a.address+']':a.address)+':'+a.port+'/');
    for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>server.close(()=>process.exit(0)));
  },e=>{console.error('bflash-serve: '+e.message);process.exit(1);});
}
module.exports={serve};
