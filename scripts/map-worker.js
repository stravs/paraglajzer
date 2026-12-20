// The build supplies VERSION, CORE, EXTRA, TERRAIN and TILES. Only public map assets are allowed.
// API responses, accounts, protected pages and third-party tiles never enter this cache.
const prefix='agregator-map-';
const cacheName=prefix+VERSION;
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(cacheName);
    await cache.addAll(CORE.map(path=>
      new Request(path,{cache:path.startsWith('/_astro/')?'force-cache':'no-cache'})));
    // A previous page may reference a removed script. Let a reload use this complete build.
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    for(const key of await caches.keys())if(key.startsWith(prefix)&&key!==cacheName)await caches.delete(key);
    for(const key of await caches.keys())if(key.startsWith('agregator-terrain-')&&key!==TERRAIN)await caches.delete(key);
  })());
});
async function store(cache,path){
  if(await cache.match(path))return;
  await cache.add(new Request(path,{cache:'force-cache',priority:'low'}));
}
async function prepare(full,client){
  const cache=await caches.open(cacheName);
  for(const path of EXTRA){
    try{await store(cache,path);}catch(error){if(full)throw error;}
  }
  if(!full)return;
  const storage=await caches.open(TERRAIN);
  let next=0,done=0;
  async function download(){
    while(next<TILES.length){
      await store(storage,TILES[next++]);
      if(++done%10===0&&done<TILES.length)client.postMessage({saved:Math.floor(done*100/TILES.length)});
    }
  }
  await Promise.all(Array.from({length:4},download));
  client.postMessage({saved:100});
}
self.addEventListener('message',event=>{
  if(event.data==='prepare')event.waitUntil(prepare(false));
  if(event.data==='save-map')event.waitUntil(prepare(true,event.source).catch(()=>event.source.postMessage({saved:-1})));
});
self.addEventListener('fetch',event=>{
  const request=event.request,url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==self.location.origin)return;
  const path=url.pathname;
  if(path==='/'&&request.mode!=='navigate')return;
  const isDetail=TILES.includes(path);
  if(!isDetail&&!CORE.includes(path)&&!EXTRA.includes(path))return;
  event.respondWith((async()=>{
    const cache=await caches.open(isDetail?TERRAIN:cacheName);
    const cached=await cache.match(path);
    if(cached)return cached;
    const response=await fetch(request);
    if(response.ok&&!url.search){
      try{await cache.put(path,response.clone());}catch{/* Storage may be full. */}
    }
    return response;
  })());
});
