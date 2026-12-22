import { handle } from '@astrojs/cloudflare/handler';
import { DurableObject } from 'cloudflare:workers';
import { sourceFor, snowTable, mergeSnow, layers, keepMissing, stationKeys, clockSkew, type Frame, type Source, type SnowReport, type SnowStation, type Station } from './lib/sources';
import { regionalCharts, type JadralciRun } from './lib/jadralci';
import { snowArchive, snowObservations, type TemperatureRanges, snowDates, recordSnow, type SnowDepths, type SnowLog, type SnowClimate } from './lib/snow-history';
import { loiblArchive, loiblName, loiblObservations, type LoiblReport } from './lib/loibl';
import { parseVetrRawHistory } from './lib/vetr-raw';
import { addReadings, fakeTrail, type Trail } from './lib/trail';

// Set by astro.config.mjs from FAKE_DATA=1 (dev only): the map's history is made up from the current readings.
declare const __FAKE_DATA__: boolean;

// Browsers may keep a response until the server's next upstream check is due; nothing newer exists before then.
const cacheUntil = (nextCheck: number) => ({'Cache-Control':`private, max-age=${Math.max(0, Math.floor((nextCheck - Date.now()) / 1000))}`});
// Next checks fall on clock boundaries of the interval (10-minute sources at :00, :10, :20 …), so the
// station listings come due together and a browser needs one request per interval, not one per source.
// Never sooner than half an interval after a check, so providers are not asked much more often than set.
const nextDue = (now: number, interval: number) => Math.ceil((now + interval * 500) / (interval * 1000)) * interval * 1000;
const due = (source: Source, data: unknown, now: number) => source.next?.(data, now) ?? nextDue(now, source.interval);
const view = (entry: Snapshot) => ({data:entry.data, fetchedAt:entry.fetchedAt, checkedAt:entry.checkedAt, nextCheck:entry.nextCheck, error:entry.error});
interface Snapshot {
  data: unknown; fetchedAt: number | null; checkedAt: number; nextCheck: number;
  error: string | null; failures: number; etag?: string; modified?: string; contentType?: string;
}
export class SourceCache extends DurableObject<Env> {
  private pending = new Map<string, Promise<Snapshot>>();
  // Dated images (one key per model run/frame) are never reused once a newer run exists.
  async alarm(): Promise<void> {
    const cutoff = Date.now() - 2*86400000;
    for (const prefix of ['point:', 'frame:']) {
      const entries = await this.ctx.storage.list<Snapshot>({prefix});
      const old = [...entries].filter(([,entry]) => entry.checkedAt < cutoff).map(([key]) => key);
      for (let i = 0; i < old.length; i += 128) await this.ctx.storage.delete(old.slice(i, i+128));
    }
  }
  async fetch(request: Request): Promise<Response> {
    // Cleanup runs at most daily, and only while the app is being used.
    if (await this.ctx.storage.getAlarm() === null) await this.ctx.storage.setAlarm(Date.now() + 86400000);
    const key = new URL(request.url).searchParams.get('key') || '';
    // All station listings in one request; each provider is still checked on its own schedule.
    // Cron (scheduled below): wait for the due providers, so the map's history has no gaps.
    if (key === 'refresh-snow') {
      await this.cached('snow',sourceFor('snow')!);
      return new Response(null,{status:204});
    }
    if (key === 'refresh') {
      await Promise.all([...stationKeys.map(k => this.cached(k,sourceFor(k)!)),this.cached('snow',sourceFor('snow')!),this.loibl()]);
      return new Response(null, {status:204});
    }
    if (key === 'stations') {
      const entries = await this.listings();
      const nextCheck = Math.min(...entries.map(entry => entry.nextCheck));
      return Response.json({sources:Object.fromEntries(stationKeys.map((k, i) => [k, view(entries[i])])), nextCheck}, {headers:cacheUntil(nextCheck)});
    }
    // Recent readings of all stations (see lib/trail.ts), due with the listings.
    if (key === 'trail') {
      const entries = await this.listings();
      const nextCheck = Math.min(...entries.map(entry => entry.nextCheck));
      let data: Trail;
      if (__FAKE_DATA__) data = fakeTrail(entries.flatMap(entry => Array.isArray(entry.data) ? entry.data as Station[] : []));
      else {
        const trails = await this.ctx.storage.get<Trail>(stationKeys.map(k => `trail:${k}`));
        data = Object.assign({}, ...trails.values());
      }
      const checkedAt = Math.max(...entries.map(entry => entry.checkedAt));
      return Response.json({data, fetchedAt:checkedAt, checkedAt, nextCheck, error:null}, {headers:cacheUntil(nextCheck)});
    }
    if (key==='snow') {
      const [arso,local]=await Promise.all([
        this.cached('snow',sourceFor('snow')!),
        this.listing('loibl',loiblObservations(Date.now()))
      ]);
      const station=(local.data as LoiblReport|null)?.station;
      const data=arso.data as SnowStation[]|null;
      const nextCheck=Math.min(arso.nextCheck,local.nextCheck);
      return Response.json({...view(arso),data:station?[...(data??[]),station]:data,nextCheck},{headers:cacheUntil(nextCheck)});
    }
    if (key==='snow-history:'+loiblName) {
      const [archive,local]=await Promise.all([this.cached(key,loiblArchive(Date.now())),this.loibl()]);
      const climate=archive.data as SnowClimate|null;
      const ranges={...(local.data as LoiblReport|null)?.ranges,...climate?.ranges};
      const nextCheck=Math.min(archive.nextCheck,local.nextCheck);
      return Response.json({...view(archive),data:climate?.depths??null,ranges,nextCheck},{headers:cacheUntil(nextCheck)});
    }
    if (key.startsWith('snow-history:')) {
      const name=key.slice('snow-history:'.length);
      const listing=await this.cached('snow',sourceFor('snow')!);
      const stations=listing.data as SnowStation[]|null;
      if (!stations?.some(station=>station.name===name)) return new Response('Unknown snow station',{status:404});
      const archive=snowArchive(name);
      const [report,recent]=await Promise.all([
        archive ? this.cached('climate-range:'+name,archive) : null,
        this.cached('recent-range:'+name,snowObservations(name)),
      ]);
      const published=report?.data as SnowClimate|null;
      const now=Date.now();
      const log=recordSnow(await this.ctx.storage.get<SnowLog>('snow-log')??{},stations,now);
      const data:SnowDepths={};
      for (const date of snowDates(now)) {
        const depth=published?.depths[date]??log[date]?.[name];
        if (depth!==undefined) data[date]=depth;
      }
      const ranges={...recent.data as TemperatureRanges|null,...published?.ranges};
      const nextCheck=Math.min(listing.nextCheck,recent.nextCheck,report?.nextCheck??Infinity);
      return Response.json({data,ranges,checkedAt:now,fetchedAt:report?.fetchedAt??listing.fetchedAt,nextCheck,error:report?.error??listing.error},
        {headers:cacheUntil(nextCheck)});
    }
    let source = sourceFor(key);
    if (!source) return new Response('Unknown source', {status:404});
    // History, wind roses and raw readings are only fetched for stations in the cached listing; Skytech dates its graph from it.
    let force = false;
    if (key.startsWith('history:') || key.startsWith('rose:') || key.startsWith('raw:')) {
      const [,kind,id] = key.split(':');
      const list = await this.ctx.storage.get<Snapshot>(kind);
      const station = Array.isArray(list?.data) ? (list.data as Station[]).find(s => s.id === `${kind}-${id}`) : undefined;
      if (!station) return new Response('Load stations first', {status:404});
      source = sourceFor(key, station.observedAt ?? undefined)!;
      // The listing and the graph are checked on their own schedules, so the listing can hold a newer reading
      // than the cached graph. Then fetch the graph now, once per listing update (not again if the provider's
      // graph itself still lacks the reading).
      const graph = key.startsWith('history:') ? await this.ctx.storage.get<Snapshot>(key) : undefined;
      const newest = Array.isArray(graph?.data) ? (graph.data as {timestamp:string}[]).at(-1)?.timestamp : undefined;
      force = !!graph && !!list?.fetchedAt && graph.checkedAt < list.fetchedAt
        && Date.parse(station.observedAt ?? '') > Date.parse(newest ?? '');
      // Raw readings follow the listing the same way: fetch again once the listing has a newer send (its send
      // time is ~10 s after the last reading, hence the 1-min margin).
      if (key.startsWith('raw:')) {
        const raw = await this.ctx.storage.get<Snapshot>(key);
        force = !!raw && !!list?.fetchedAt && raw.checkedAt < list.fetchedAt
          && Date.parse(station.sentAt ?? '') - Date.parse((raw.data as {to?: string} | null)?.to ?? '') > 60000;
      }
    }
    if (key.startsWith('frame:')) {
      const lists = await this.ctx.storage.get<Snapshot>(Object.keys(layers).map(id => `zaladin:${id}`));
      const known = [...lists.values()].some(list => Array.isArray(list.data) && (list.data as Frame[]).some(frame => frame.url === source.url));
      if (!known) return new Response('Load a forecast layer first', {status:404});
    }
    if (key.startsWith('point:')) {
      const manifest=await this.ctx.storage.get<Snapshot>('jadralci');
      const region=key.split(':')[3];
      const known=manifest?.data && regionalCharts(manifest.data as JadralciRun,region).some(chart=>chart.key===key);
      if (!known) return new Response('Load the current Jadralci run first', {status:404});
    }
    let entry = await this.cached(key, source, force);
    // Some vetr pages return only tomorrow's midnight. Use observed 10-minute
    // windows from the same instrument when its published graph is future-dated.
    if(key.startsWith('history:vetr:')&&Array.isArray(entry.data)&&Date.parse(entry.data.at(-1)?.timestamp)>Date.now()+300000){
      entry=await this.cached('raw-'+key,{url:source.url+'/data/wind_all.json?duration=4',interval:600,parse:parseVetrRawHistory});
    }
    if (source.image) {
      if (!(entry.data instanceof ArrayBuffer)) return new Response('Image unavailable', {status:503,headers:{'Cache-Control':'no-store'}});
      return new Response(entry.data, {headers:{
        'Content-Type':entry.contentType || 'image/png', ...cacheUntil(entry.nextCheck),
        ...(entry.modified?{'Last-Modified':entry.modified}:{}),
        'X-Fetched-At':String(entry.fetchedAt), 'X-Source-Stale':String(Boolean(entry.error)),
        'Access-Control-Expose-Headers':'X-Fetched-At, X-Source-Stale',
      }});
    }
    return Response.json(view(entry), {headers:cacheUntil(entry.nextCheck)});
  }
  private loibl(){
    return this.cached('loibl',loiblObservations(Date.now()));
  }
  // Pages get the stored listings at once; due providers are checked in the background (Skytech takes
  // 4–10 s), so a page load never waits on one. A listing being checked says nextCheck in 15 s, so the page
  // asks again once the check is likely done. Only the very first load, with nothing stored, waits.
  private listings(): Promise<Snapshot[]> {
    return Promise.all(stationKeys.map(k=>this.listing(k,sourceFor(k)!)));
  }
  private async listing(key:string,source:Source):Promise<Snapshot>{
    const previous=await this.ctx.storage.get<Snapshot>(key);
    if(!previous)return this.cached(key,source);
    if(Date.now()<previous.nextCheck)return previous;
    this.ctx.waitUntil(this.cached(key,source));
    return {...previous,nextCheck:Date.now()+15000};
  }
  // Concurrent requests for a source share one in-flight check.
  private cached(key: string, source: Source, force = false): Promise<Snapshot> {
    let task = this.pending.get(key);
    if (!task) {
      task = this.snapshot(key, source, force);
      this.pending.set(key, task);
      void task.finally(() => this.pending.delete(key)).catch(() => {});
    }
    return task;
  }
  private async snapshot(key: string, source: Source, force = false): Promise<Snapshot> {
    const previous = await this.ctx.storage.get<Snapshot>(key);
    if (previous && Date.now() < previous.nextCheck && !force) return previous;
    const now=Date.now();
    let retryAt=0;
    try {
      if (source.load) {
        const loaded=await source.load();
        const data=source.stations ? keepMissing(loaded as Station[],previous?.data) : loaded;
        const entry:Snapshot={data,fetchedAt:now,checkedAt:now,nextCheck:due(source,data,now),error:null,failures:0};
        await this.ctx.storage.put(key,entry);
        if (source.stations) await this.record(key,data as Station[]);
        return entry;
      }
      const headers=new Headers(source.init?.headers);
      headers.set('User-Agent','Paraglajzer/0.1 (shared paragliding weather cache)');
      if (previous?.etag) headers.set('If-None-Match',previous.etag);
      if (previous?.modified) headers.set('If-Modified-Since',previous.modified);
      // Skytech's table takes 4–10 s to arrive, so allow 20 s.
      const response=await fetch(source.url,{...source.init,headers,signal:AbortSignal.timeout(20000)});
      const skew=clockSkew(response.headers.get('Date'),Date.now());
      let entry: Snapshot;
      if (response.status===304 && previous?.fetchedAt) {
        entry={...previous, checkedAt:now, nextCheck:due(source,previous.data,now), failures:0,error:null};
      } else {
        if (!response.ok) {
          const retry=response.headers.get('Retry-After');
          if (retry) retryAt=/^\d+$/.test(retry) ? now+Number(retry)*1000 : Date.parse(retry) || 0;
          throw new Error(`HTTP ${response.status}`);
        }
        const contentType=response.headers.get('Content-Type') || '';
        if (source.image && !contentType.startsWith('image/')) throw new Error('Invalid image response');
        const body=source.image?'':await response.text();
        const parsed=source.image ? await response.arrayBuffer() : source.parse!(body,skew);
        const data=source.stations ? keepMissing(parsed as Station[],previous?.data) : parsed;
        entry={data,fetchedAt:now,checkedAt:now,nextCheck:due(source,data,now),error:null,failures:0,
          etag:response.headers.get('ETag') || undefined,modified:response.headers.get('Last-Modified') || undefined,contentType};
        if (source.stations) await this.record(key,data as Station[]);
      }
      if (key==='snow') {
        // Check the observer table on the same schedule, even when GeoJSON returns 304.
        const table=await this.cached('snow-table',snowTable,true);
        const stations=mergeSnow(entry.data as SnowStation[],(table.data??[]) as SnowReport[]);
        entry.data=stations;
        entry.nextCheck=due(source,stations,now);
        const log=await this.ctx.storage.get<SnowLog>('snow-log')??{};
        await this.ctx.storage.put('snow-log',recordSnow(log,stations,now));
      }
      await this.ctx.storage.put(key,entry);
      return entry;
    } catch (error) {
      const failures=(previous?.failures || 0)+1;
      // Preserve the publication window even after an HTTP failure. A cold cache
      // still needs a first successful download outside the scheduled windows.
      const retry=key==='snow'&&previous?.data ? due(source,[],now)
        : now+Math.min(60*2**(failures-1),21600)*1000;
      const entry: Snapshot={...previous, data:previous?.data ?? null,fetchedAt:previous?.fetchedAt ?? null, checkedAt:now,
        nextCheck:Math.max(retryAt,retry),
        failures,error:error instanceof Error ? error.message : 'Source unavailable'};
      await this.ctx.storage.put(key,entry);
      return entry;
    }
  }
  private async record(key: string, stations: Station[]) {
    if (__FAKE_DATA__) return;
    const trailKey = `trail:${key}`;
    await this.ctx.storage.put(trailKey, addReadings(await this.ctx.storage.get<Trail>(trailKey) ?? {}, stations));
  }
}
// /vetr/ asks for a password (secret VETR_PASSWORD; any user name). Without the secret it stays locked.
function vetrAllowed(request: Request, password: string | undefined): boolean {
  const [scheme, encoded] = (request.headers.get('Authorization') || '').split(' ');
  if (!password || scheme !== 'Basic' || !encoded) return false;
  try { return atob(encoded).split(':').slice(1).join(':') === password; } catch { return false; }
}
export default {
  async fetch(request,env,ctx) {
    const url=new URL(request.url);
    if ((url.pathname==='/vetr' || url.pathname.startsWith('/vetr/')) && !vetrAllowed(request, env.VETR_PASSWORD))
      return new Response('Geslo je napačno.', {status:401, headers:{'WWW-Authenticate':'Basic realm="Paraglajzer", charset="UTF-8"', 'Cache-Control':'no-store', 'X-Robots-Tag':'noindex'}});
    if (url.pathname==='/api/source') {
      const key=url.searchParams.get('key') || '';
      if (key!=='stations' && key!=='trail' && !key.startsWith('snow-history:') && !sourceFor(key)) return new Response('Unknown source',{status:404});
      if (request.method!=='GET' && request.method!=='HEAD') return new Response('Method not allowed',{status:405,headers:{Allow:'GET, HEAD'}});
      const stub=env.SOURCES.get(env.SOURCES.idFromName('shared-v1'));
      const response=await stub.fetch(`https://cache.internal/?key=${encodeURIComponent(key)}`);
      // HEAD: the same headers as GET, without the body.
      return request.method==='HEAD' ? new Response(null,response) : response;
    }
    return handle(request,env,ctx);
  },
  // Every 10 min (wrangler.jsonc): check the station listings, so the map's history has no gaps while nobody
  // has the app open. Providers are still asked only when each listing is due.
  async scheduled(controller,env) {
    const key=controller.cron==='*/10 * * * *'?'refresh':'refresh-snow';
    await env.SOURCES.get(env.SOURCES.idFromName('shared-v1')).fetch('https://cache.internal/?key='+key);
  },
} satisfies ExportedHandler<Env>;
