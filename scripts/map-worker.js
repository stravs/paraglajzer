// The build supplies VERSION, CORE and EXTRA. Only public map assets are allowed.
// API responses, accounts, protected pages and third-party tiles never enter this cache.
const prefix='agregator-map-';
const cacheName=prefix+VERSION;
self.addEventListener('install',event=>{
  event.waitUntil(caches.open(cacheName).then(cache=>cache.addAll(CORE.map(path=>
    new Request(path,{cache:path.startsWith('/_astro/')?'force-cache':'no-cache'})))));
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for(const key of await caches.keys())if(key.startsWith(prefix)&&key!==cacheName)await caches.delete(key);
  })());
});
// Wait until the interactive map has loaded before preparing the optional offline assets.
self.addEventListener('message',event=>{
  if(event.data!=='prepare')return;
  event.waitUntil((async()=>{
    const cache=await caches.open(cacheName);
    for(const path of EXTRA){
      if(await cache.match(path))continue;
      try{await cache.add(new Request(path,{cache:'force-cache',priority:'low'}));}catch{/* Retry on next visit. */}
    }
  })());
});
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin)return;
  const path=url.pathname;
  if(path==='/'&&request.mode!=='navigate')return;
  if(!CORE.includes(path)&&!EXTRA.includes(path))return;
  event.respondWith(caches.open(cacheName).then(async cache=>(await cache.match(path))||fetch(request)));
});
