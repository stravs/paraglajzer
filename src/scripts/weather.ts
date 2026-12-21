import type { Station } from '../lib/sources';
export interface Snapshot<T> { data:T | null; fetchedAt:number | null; checkedAt:number; nextCheck:number; error:string | null; }
export const sourceLabel={vetr:'vetr.si',skytech:'Skytech',arso:'ARSO',luftar:'Luftar'} as const;
export const $=<T=HTMLElement>(id:string)=>document.getElementById(id) as T;
export const escape=(value:unknown)=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export const date=(value:string|number)=>Number.isFinite(new Date(value).getTime()) ? new Intl.DateTimeFormat('sl-SI',{timeZone:'Europe/Ljubljana',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(value)) : 'Čas ni znan';
export function read<T>(key:string,fallback:T):T { try{return JSON.parse(localStorage.getItem(key)||'null')??fallback;}catch{return fallback;} }
export function save(key:string,value:unknown) {try{localStorage.setItem(key,JSON.stringify(value));}catch{/* Preferences remain in memory. */}}
const snapshots=new Map<string,Snapshot<unknown>>();
const pending=new Map<string,Promise<Snapshot<unknown>>>();
// The four station listings arrive together from key 'stations' (one request instead of four);
// each listing is reused until the earliest of their next server checks.
const stationKeys=['vetr','skytech','arso','luftar'];
let stationsDue=0,stationsTask:Promise<void>|null=null;
function loadStations():Promise<void> {
  if(Date.now()<stationsDue)return Promise.resolve();
  stationsTask??=(async()=>{
    try {
      const response=await fetch('/api/source?key=stations',{signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw new Error(`HTTP ${response.status}`);
      const result=await response.json() as {sources:Record<string,Snapshot<unknown>>;nextCheck:number};
      for(const key of stationKeys)if(result.sources[key])snapshots.set(key,result.sources[key]);
      stationsDue=result.nextCheck;wakeAt(stationsDue);
    } catch (error) {
      // A poor connection can recover without a browser online event.
      wakeAt(Date.now()+10000);
      throw error;
    } finally {stationsTask=null;}
  })();
  return stationsTask;
}
// Runs the page's update when the station listings are next due, so a new reading shows within seconds
// instead of at the next 1-minute check. At least 10 s ahead: a browser clock running fast would otherwise
// keep re-asking the HTTP cache.
let wake:(()=>void)|null=null,wakeTimer=0;
function wakeAt(time:number) {
  clearTimeout(wakeTimer);
  wakeTimer=window.setTimeout(()=>{if(!document.hidden)wake?.();},Math.max(time+2000-Date.now(),10000));
}
// fresh: ask the server now, past the snapshot's next check and the browser cache.
export async function source<T>(key:string,fresh=false):Promise<Snapshot<T>> {
  if(stationKeys.includes(key)) {
    await loadStations();
    const snapshot=snapshots.get(key);
    if(!snapshot)throw new Error('Source unavailable');
    return snapshot as Snapshot<T>;
  }
  const previous=snapshots.get(key);
  if(previous && Date.now()<previous.nextCheck && !fresh) return previous as Snapshot<T>;
  let task=pending.get(key);
  if(!task) {
    task=(async()=>{
      const response=await fetch(`/api/source?key=${encodeURIComponent(key)}`,{cache:fresh?'no-cache':'default',signal:AbortSignal.timeout(30000)});
      if(!response.ok) throw new Error(`HTTP ${response.status}`);
      const snapshot=await response.json() as Snapshot<unknown>;
      snapshots.set(key,snapshot);return snapshot;
    })();
    pending.set(key,task);
    void task.finally(()=>pending.delete(key)).catch(()=>{});
  }
  return task as Promise<Snapshot<T>>;
}
interface CachedImage { url:string; stale:boolean; fetchedAt:number; modified:number; expires:number; }
const images=new Map<string,CachedImage>();
export async function imageSource(key:string):Promise<CachedImage> {
  const previous=images.get(key);
  if(previous && Date.now()<previous.expires) return previous;
  const response=await fetch(`/api/source?key=${encodeURIComponent(key)}`,{signal:AbortSignal.timeout(30000)});
  if(!response.ok || !response.headers.get('Content-Type')?.startsWith('image/')) throw new Error('Slika ni na voljo');
  const interval=key==='vogel-camera'?300:key==='sounding'?1800:86400;
  const result={url:URL.createObjectURL(await response.blob()),modified:Date.parse(response.headers.get('Last-Modified')??''),stale:response.headers.get('X-Source-Stale')==='true',fetchedAt:Number(response.headers.get('X-Fetched-At')),expires:Date.now()+interval*1000};
  // Keep old URLs alive until navigation, in case they are still displayed.
  objectUrls.push(result.url);images.set(key,result);return result;
}
const objectUrls:string[]=[];
window.addEventListener('pagehide',event=>{if(!event.persisted)objectUrls.forEach(url=>URL.revokeObjectURL(url));});
export function startPolling(update:()=>Promise<unknown>,tick?:()=>void) {
  let busy=false,lastCheck=0;
  async function refresh() {
    if(busy) return;
    busy=true;
    try {await update();}
    catch {/* Each section shows its own error. */}
    finally {lastCheck=Date.now();busy=false;}
  }
  wake=()=>void refresh();
  window.addEventListener('online',()=>{stationsDue=0;void refresh();});
  setInterval(()=>{if(!document.hidden){tick?.();if(Date.now()-lastCheck>=60000) void refresh();}},60000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden && Date.now()-lastCheck>=60000) void refresh();});
  void refresh();
}

// now: the time looked at (the map's time slider can go back).
export function freshness(station:Station,now=Date.now()) {
  const minutes=(now-Date.parse(station.observedAt||''))/60000;
  // ARSO (every 30 min) is stale after 60 min; other sources after 2.5 report intervals, at least 15 min.
  const limit=station.source==='arso'?60:Math.max(15,station.interval*2.5);
  const stale=!Number.isFinite(minutes)||minutes>limit||minutes < -5;
  return {stale,label:!Number.isFinite(minutes)?'Čas ni znan':minutes < -5?'Napaka ure':stale?'Zastarelo':`${Math.max(0,Math.floor(minutes))} min`};
}
