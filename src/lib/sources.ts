import { XMLParser } from 'fast-xml-parser';
import { discoverJadralci, regionalImage, chartRegions, nearestRegion, thermalRegions } from './jadralci.ts';
import { parseVetrHistory, chronological, speed, type WindSample } from './history.ts';
import { locations } from './sites.ts';
import { inGorenjska } from './gorenjska.ts';
import { parseVetrRaw } from './vetr-raw.ts';
import { parseVetrRose } from './rose.ts';

export const ARSO = 'https://meteo.arso.gov.si';
// Zaladin layers offered on Napoved (the regional wind layers 6–10 are left out).
export const layers = { '1': 'Padavine', '2': 'Veter · 1500 m', '3': 'Veter · 750 m', '4': 'Temperatura', '5': 'Veter · 10 m' } as const;
export interface Station {
  elevation?:number;
  temperature?:Reading;
  id: string; name: string; region: string; source: 'vetr' | 'skytech' | 'arso' | 'luftar'; url: string;
  avg: number | null; gust: number | null; direction: string; observedAt: string | null;
  interval: number; note: string; location: [number, number] | null;
  // vetr only: the aerial photo vetr.si shows behind the station's wind rose.
  roseImage?: string;
  // vetr only: when the station last sent (statusData), to time the next check.
  sentAt?: string;
}
export interface Frame { url: string; run: string; validAt: string; }
// next: when to check again, from the new data; without it, on the interval's clock marks.
export interface Source { url: string; interval: number; load?: () => Promise<unknown>; init?: RequestInit; parse?: (body: string, skew: number) => unknown; next?: (data: unknown, now: number) => number | undefined; image?: boolean; stations?: boolean; }
// ARSO sometimes publishes a partial file mid-update (seen with 23 and 70 of ~100 stations), and a Luftar
// file can fail on its own. So a station missing from a new listing keeps its previous reading while that
// reading is under 2 h old; it then shows as stale instead of vanishing until the next check.
export function keepMissing(stations: Station[], previous: unknown, now = Date.now()): Station[] {
  if (!Array.isArray(previous)) return stations;
  const ids = new Set(stations.map(s => s.id));
  // Only stations inside the covered area (Skytech: all of Slovenia; ARSO: its station list, so one removed
  // on purpose does not linger; others: Gorenjska and Kamnik, as an older cached listing may hold more).
  return [...stations, ...(previous as Station[]).filter(s => !ids.has(s.id) && now - Date.parse(s.observedAt ?? '') < 2 * 3600000
    && (s.source === 'skytech' || (s.source === 'arso' ? arsoStations.includes(s.id.slice(5)) : s.location !== null && inGorenjska(s.location))))];
}
export function plain(s: string): string {
  return s.replace(/<[^>]*>/g, ' ').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&deg;/g, '°').replace(/\s+/g, ' ').trim();
}
function number(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isFinite(n) ? n : null;
}
function airTemperature(raw:unknown,at:string|null):Reading|undefined {
  const value=number(raw);
  if(value===null||value < -60||value>60||!at||!Number.isFinite(Date.parse(at)))return;
  return {value,at};
}
// vetr dates wind by the end of its 15-min bin, so the newest reading can sit in the future (10:45 at
// 10:43). statusData holds the real send time; the earlier of the two is used, so old wind data with a
// fresh status still shows as stale.
function vetrTime(e: {windData?: {timestamp?: unknown}; statusData?: {timestamp?: unknown}}): string | null {
  const times = [e.windData?.timestamp, e.statusData?.timestamp].map(t => Date.parse(String(t ?? ''))).filter(Number.isFinite);
  return times.length ? new Date(Math.min(...times)).toISOString() : null;
}
const sendTime = (e: {statusData?: {timestamp?: unknown}}) => {
  const time = Date.parse(String(e.statusData?.timestamp ?? ''));
  return Number.isFinite(time) ? new Date(time).toISOString() : undefined;
};
// The home sites' vetr stations send on a steady minute that drifts less than a minute a day (seen
// 27–29.10.2026: Sv. Peter ~:X8, Stol ~:X5, Gozd ~:X3, each within ±10 s). So the listing is checked 30 s
// after each one's next send, plus once more at 90 s in case that send runs late. Sends are predicted from
// the last one; a missed send rolls on to the next slot. At most 10 min apart, for the other stations.
const homeVetr = ['vetr-peter', 'vetr-stol', 'vetr-gozd'];
export function nextVetrCheck(stations: unknown, now: number): number | undefined {
  if (!Array.isArray(stations)) return undefined;
  const slots = (stations as Station[]).filter(s => homeVetr.includes(s.id)).flatMap(s => {
    const sent = Date.parse(s.sentAt ?? ''), step = s.interval * 60000;
    if (!Number.isFinite(sent) || !(step > 0)) return [];
    const k = Math.max(1, Math.floor((now - sent) / step));
    return [k, k + 1].flatMap(n => [sent + n * step + 30000, sent + n * step + 90000]);
  }).filter(time => time >= now + 20000);
  return slots.length ? Math.min(...slots, now + 600000) : undefined;
}
export function parseVetr(html: string): Station[] {
  const match = html.match(/const data\s*=\s*(\[[\s\S]*?\]);/);
  if (!match) throw new Error('Station data missing');
  const entries = JSON.parse(match[1]);
  if (!Array.isArray(entries) || !entries.length) throw new Error('Empty station data');
  return entries.filter(e => e.station?.active).map(e => ({
    id: `vetr-${e.station.name}`, name: String(e.station.full_name || e.station.name), region: 'Gorenjska', source: 'vetr',
    url: `https://vetr.si/${encodeURIComponent(e.station.name)}`, avg: number(e.windData?.avg), gust: number(e.windData?.max),
    direction: ['S','SV','V','JV','J','JZ','Z','SZ'][e.windData?.dir] || '—',
    temperature:airTemperature(e.tempData?.temp,e.tempData?.timestamp),
    observedAt: vetrTime(e), sentAt: sendTime(e), interval: number(e.prefsData?.prefs?.send_data_interval_min) || 10,
    note: plain(String(e.station.message || '')),
    location: coordinates(e.station.location) ?? locations[`vetr-${e.station.name}`] ?? null,
    roseImage: /^[\w-]+\.(?:jpg|png)$/.test(String(e.station.wind_rose_img)) ? `https://vetr.si/static/img/${e.station.wind_rose_img}` : undefined,
  }));
}
function coordinates(location: {lat?: unknown; lon?: unknown} | undefined): [number, number] | null {
  const lat = number(location?.lat), lon = number(location?.lon);
  return lat === null || lon === null ? null : [lat, lon];
}
// How far a provider's clock is ahead of ours, from its response's Date header (sent at `received`),
// in whole minutes as its times have no seconds. Skytech's clock ran 5 min fast (seen 2026-10-28) and it
// dates readings by it, so its times are moved back by this much.
export function clockSkew(date: string | null, received: number): number {
  const server = Date.parse(date ?? '');
  return Number.isFinite(server) ? Math.round((server - received) / 60000) * 60000 : 0;
}
const shift = (iso: string, skew: number) => skew ? new Date(Date.parse(iso) - skew).toISOString() : iso;
// Skytech publishes local Slovenian wall-clock times, without an offset.
export function ljubljanaTime(text: string, skew = 0): string | null {
  const m = text.match(/(\d{2}):(\d{2})\s+(\d{2})\.(\d{2})\.(\d{4})/);
  return m ? shift(localTime(Date.UTC(+m[5], +m[4]-1, +m[3], +m[1], +m[2])), skew) : null;
}
// Takes a Ljubljana wall-clock time written as if it were UTC and returns the real instant.
// Built once: creating an Intl.DateTimeFormat costs far more than using it, and this runs per reading.
const ljubljanaClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Ljubljana', year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
function localTime(target: number): string {
  let utc = target;
  for (let i=0; i<3; i++) {
    const p = Object.fromEntries(ljubljanaClock.formatToParts(utc).map(p => [p.type,p.value]));
    const local = Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute);
    utc += target-local;
  }
  return new Date(utc).toISOString();
}
// Skytech stations left out everywhere: Kriška gora has been "na servisu" (offline) since 2025;
// the Luftar Kriška gora station covers the site. Kranjska gora (launch) has been offline since
// July 2026; Kranjska Gora landing is kept.
const hiddenSkytech = new Set(['ef075856fd59824786203959f9c8c45c', '663c0360a78bbf835b350de0b7c2231c']);
export function parseSkytech(html: string, skew = 0): Station[] {
  let region = ''; const stations: Station[] = [];
  for (const chunk of html.split(/(?=<h1>)/)) {
    region = plain(chunk.match(/<h1>(.*?)<\/h1>/s)?.[1] || region);
    for (const row of chunk.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(m => plain(m[1]));
      // IDs look like hex, but not all are: Kovk's ends in "2oc".
      const id = row[1].match(/show\('graf','([a-z0-9]+)'\)/)?.[1];
      if (cells.length !== 6 || !id || hiddenSkytech.has(id)) continue;
      const observedAt=ljubljanaTime(cells[5], skew);
      stations.push({ id: `skytech-${id}`, name: cells[0], region, source: 'skytech', url: 'https://skytech.si/', avg: number(cells[1]), gust: number(cells[2]), direction: cells[3], observedAt, temperature:airTemperature(cells[4],observedAt), interval: 5, note: '', location: locations[`skytech-${id}`] ?? null });
    }
  }
  if (!stations.length) throw new Error('Station table missing');
  return stations;
}
// Skytech graphs give only HH:MM. The newest reading is dated from `anchor` (the table's
// observation time) and each earlier reading steps back a day whenever the clock goes backwards.
// `skew` corrects Skytech's clock, as for the table (anchor is already corrected).
export function parseSkytechHistory(html: string, anchor: string, skew = 0): WindSample[] {
  const [speedPart, directionPart = ''] = html.split("$('#dir')");
  const times = [...(speedPart.match(/categories:\s*\[([^\]]*)\]/)?.[1] || '').matchAll(/'(\d{2}):(\d{2})'/g)].map(m => +m[1]*60 + +m[2]);
  const series = (part: string) => [...part.matchAll(/data:\s*\[([^\]]*)\]/g)].map(m => m[1].split(',').map(v => v.trim()).filter(Boolean).map(Number));
  const [avg = [], gust = []] = series(speedPart), [direction = []] = series(directionPart);
  if (!times.length) throw new Error('Wind history missing');
  const anchorTime = Number.isFinite(Date.parse(anchor)) ? Date.parse(anchor) : Date.now();
  const p = Object.fromEntries(ljubljanaClock.formatToParts(anchorTime).map(p => [p.type,p.value]));
  const dayMs = 86400000;
  let day = Date.UTC(+p.year, +p.month-1, +p.day);
  const at = (index: number) => shift(localTime(day + times[index]*60000), skew);
  if (Date.parse(at(times.length-1)) > anchorTime + 6*3600000) day -= dayMs;
  const samples: WindSample[] = [];
  for (let i = times.length-1; i >= 0; i--) {
    if (i < times.length-1 && times[i] > times[i+1]) day -= dayMs;
    // Direction is an index into Skytech's axis labels: SZ, Z, JZ, J, JV, V, SV, S.
    const d = direction[i];
    samples.push({ timestamp: at(i), avg: speed(avg[i]), gust: speed(gust[i]), direction: Number.isInteger(d) && d >= 0 && d < 8 ? ((7-d)*45) % 360 : null });
  }
  return chronological(samples);
}
// Nearest of the 8 compass labels used by vetr and Skytech, for sources that give degrees.
const compass8 = (degrees: number) => ['S','SV','V','JV','J','JZ','Z','SZ'][Math.round(degrees / 45) % 8];
// ARSO automatic stations (XML, one <metData> per station or per history step). Read with regexes,
// not a full XML parse, to keep Worker CPU low on the 0.8–2.5 MB files.
const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1] ?? '';
function arsoTime(block: string): string | null {
  const time = Date.parse(tag(block, 'tsValid_issued_RFC822'));
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}
// Snow stations can report temperature without reporting wind. Match only the
// same coordinates, allowing for the four decimal places in the XML feed.
export function parseTemperatures(xml:string){
  const readings:Record<string,Reading>={};
  for(const block of xml.split('<metData>').slice(1)){
    const at=coordinates({lat:tag(block,'domain_lat'),lon:tag(block,'domain_lon')});
    const reading=airTemperature(tag(block,'t'),arsoTime(block));
    if(at&&reading)readings[at.map(n=>n.toFixed(4)).join(',')]=reading;
  }
  if(!Object.keys(readings).length)throw new Error('No temperature readings');
  return readings;
}
// Allow six minutes for the ten-minute automatic observation batch to arrive.
function nextAutomaticCheck(_:unknown,now:number){
  const interval=10*60000,offset=6*60000;
  return (Math.floor((now-offset)/interval)+1)*interval+offset;
}

// Snow is reported at 06 and 18 UTC (07:00 and 19:00, an hour later in summer). Ask every 5 minutes for the
// first hour, until all stations have the new report; if none has it by then, every 30 minutes.
export function nextSnowCheck(data:unknown,now:number){
  const minute=60000,period=12*60*minute;
  const observed=Math.floor((now-6*3600000)/period)*period+6*3600000;
  const first=observed+16*minute;
  if(now<first)return first;
  const times=(data as SnowStation[]).flatMap(s=>s.depth??s.newSnow??[]).map(reading=>Date.parse(reading.at));
  const current=times.filter(at=>at>=observed).length;
  const step=now<first+60*minute?(current&&current===times.length?0:5):current?0:30;
  return step?Math.min(first+(Math.floor((now-first)/(step*minute))+1)*step*minute,first+period):first+period;
}

// Keeps only stations that report wind. Direction is rounded to 8 points like the other sources.
export function parseArso(xml: string): Station[] {
  const blocks = xml.split('<metData>').slice(1);
  if (!blocks.length) throw new Error('Station data missing');
  const stations = blocks.flatMap((block): Station[] => {
    const id = tag(block, 'domain_meteosiId'), avg = number(tag(block, 'ffavg_val')), dir = number(tag(block, 'ddavg_val'));
    if (!/^[A-Z0-9_-]{1,40}$/.test(id) || avg === null) return [];
    const location = coordinates({ lat: tag(block, 'domain_lat'), lon: tag(block, 'domain_lon') });
    return [{
      id: `arso-${id}`, name: plain(tag(block, 'domain_longTitle')), region: location ? chartRegions[nearestRegion(location)] : '',
      source: 'arso', url: 'https://meteo.arso.gov.si/met/sl/app/webmet/', avg, gust: number(tag(block, 'ffmax_val')),
      direction: dir === null ? '—' : compass8(dir),
      // Some stations report every 10 minutes, others every 30.
      elevation:number(tag(block,'domain_altitude'))??undefined,
      temperature:airTemperature(tag(block,'t'),arsoTime(block)),
      observedAt: arsoTime(block), interval: 30, note: '', location,
    }];
  });
  if (!stations.length) throw new Error('No wind stations');
  return stations;
}
// ARSO's national "latest" file only lists stations with data for the current 10-minute slot, so a
// station whose reading arrives late (Lesce, every 30 min) can be missing for hours. Each station also has
// its own small latest file (~10 KB) that always holds its newest reading, so those are used instead.
// These are the ARSO stations in Gorenjska and Kamnik that report wind (checked 2026-10-27), plus Nanos
// (Primorska, 1242 m). Vogel is left out: the Skytech Vogel station is shown there instead.
export const arsoStations = ['BORST_GOREN-VAS_','KREDA-ICA_','KRVAVEC_','LESCE_','LJUBL-ANA_BRNIK_','PASJA-RAV_','RATECE_','RATIT-VEC_','RUDNO-POL_','NANOS_'];
async function loadArso(): Promise<Station[]> {
  const lists = await Promise.all(arsoStations.map(async id => {
    try {
      const response = await fetch(`${ARSO}/uploads/probase/www/observ/surface/text/sl/observationAms_${id}latest.xml`, { headers: { 'User-Agent': 'Paraglajzer/0.1 (shared paragliding weather cache)' }, signal: AbortSignal.timeout(8000) });
      return response.ok ? parseArso(await response.text()) : [];
    } catch { return []; } // No wind right now (parseArso throws), or the file failed: skipped this check.
  }));
  const stations = lists.flat();
  if (!stations.length) throw new Error('ARSO unavailable');
  return stations;
}
// History is newest first, in 10-minute steps over 48 h. Only the 6 h before the newest reading are kept.
export function parseArsoHistory(xml: string): WindSample[] {
  const samples: WindSample[] = [];
  let newest = 0;
  for (const block of xml.split('<metData>').slice(1)) {
    const timestamp = arsoTime(block);
    if (!timestamp) continue;
    newest ||= Date.parse(timestamp);
    if (Date.parse(timestamp) < newest - 6 * 3600000) break;
    const dir = number(tag(block, 'ddavg_val'));
    samples.push({ timestamp, avg: speed(number(tag(block, 'ffavg_val'))), gust: speed(number(tag(block, 'ffmax_val'))), direction: dir === null || dir < 0 || dir > 360 ? null : dir % 360 });
  }
  return chronological(samples);
}
export interface WebcamFrame { url:string; at:string; }
// Match each latest-image URL to its newest dated frame, keeping image and capture time together.
export function parseWebcams(body:string):Record<string,WebcamFrame> {
  const data=JSON.parse(body),frames:Record<string,WebcamFrame>={};
  // An empty direction is a valid response. Clear any previously cached frame.
  if(Array.isArray(data)&&!data.length)return frames;
  for(const series of Array.isArray(data)?[data]:Object.values(data)) {
    if(!Array.isArray(series))continue;
    for(const frame of series) {
      const match=typeof frame?.path==='string' && frame.path.match(/^\/uploads\/probase\/www\/observ\/webcam\/([A-Z0-9_-]+)_dir\/siwc_\d{8}-\d{4}_\1_([a-z]+)\.jpg$/);
      if(!match || !Number.isFinite(Date.parse(frame.valid)))continue;
      const latest=`${ARSO}/uploads/probase/www/observ/webcam/${match[1]}_dir/siwc_${match[1]}_${match[2]}.jpg`;
      if(!frames[latest] || Date.parse(frame.valid)>Date.parse(frames[latest].at))frames[latest]={url:`${ARSO}${frame.path}`,at:frame.valid};
    }
  }
  if(!Object.keys(frames).length)throw new Error('Webcam frames missing');
  return frames;
}
// GeoJSON used by ARSO's snow table. The table shows the first observation in each station's timeline.
export const snowUrl = 'https://vreme.arso.gov.si/api/1.0/snow_geojson/';
// Value in cm; hours: the period it covers (new snow only); at: observation time.
export interface Reading { value: number; hours?: number; at: string; }
export interface SnowStation { provider?:'geosphere'; temperature?:Reading; elevation?:number; name: string; location: [number, number]; newSnow: Reading | null; depth: Reading | null; }
export function parseSnow(body: string): SnowStation[] {
  const data = JSON.parse(body);
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features)) throw new Error('Snow table missing');
  const stations: SnowStation[] = [];
  for (const feature of data.features) {
    const geometry = feature?.geometry;
    if (geometry?.type !== 'Point' || !Array.isArray(geometry.coordinates)) continue;
    const [lon, lat] = geometry.coordinates;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) continue;
    const name = feature.properties?.title;
    const observation = feature.properties?.days?.[0]?.timeline?.[0];
    const time = typeof observation?.valid === 'string' ? Date.parse(observation.valid) : NaN;
    if (typeof name !== 'string' || !name.trim() || !Number.isFinite(time)) continue;
    const at = new Date(time).toISOString();
    const depth = number(observation.snow), fresh = number(observation.snowNew_val), minutes = number(observation.interval);
    const elevation=number(feature.properties.altitude);
    stations.push({ name, location: [lat, lon], ...(elevation===null?{}:{elevation}),
      depth: depth !== null && depth >= 0 ? { value: depth, at } : null,
      newSnow: fresh !== null && fresh >= 0 ? { value: fresh, at, ...(minutes !== null && minutes > 0 ? { hours: minutes / 60 } : {}) } : null,
    });
  }
  if (!stations.length) throw new Error('Snow table missing');
  return stations;
}
// The observer table includes evening measurements missing from the GeoJSON.
// Section timestamps are UTC; the visible headings are local time.
export type SnowReport = Pick<SnowStation,'name'|'depth'|'newSnow'>;
export const snowTable: Source = {
  url:'https://meteo.arso.gov.si/uploads/probase/www/observ/surface/text/sl/observation_si-snow_latest.html',
  interval:43200, parse:parseSnowTable,
};
export function parseSnowTable(html:string):SnowReport[]{
  const reports:SnowReport[]=[];
  for(const [,day,time,rows] of html.matchAll(/<div class="(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\.0">\s*<table\b[^>]*>([\s\S]*?)<\/table>/g)){
    const at=new Date(`${day}T${time}Z`).toISOString();
    for(const [,row] of rows.matchAll(/<tr>([\s\S]*?)<\/tr>/g)){
      const [name,,fresh,total]=Array.from(row.matchAll(/<td\b[^>]*>([^<]*)<\/td>/g),cell=>cell[1].trim());
      const depth=total?.match(/^(\d+) cm$/), snow=fresh?.match(/^(\d+) cm\s*\/\s*(\d+) h$/);
      if(!name||(!depth&&!snow))continue;
      reports.push({name,depth:depth?{value:Number(depth[1]),at}:null,
        newSnow:snow?{value:Number(snow[1]),hours:Number(snow[2]),at}:null});
    }
  }
  if(!reports.length)throw new Error('No snow observations in ARSO table');
  return reports;
}

export function mergeSnow(stations:SnowStation[],reports:SnowReport[]):SnowStation[]{
  // Keep both fields from one observation: the map displays a single timestamp.
  const at=(report:SnowReport)=>(report.depth??report.newSnow)?.at??'';
  return stations.map(station=>{
    let latest:SnowReport=station;
    for(const report of reports){
      if(report.name===station.name && at(report)>at(latest))latest=report;
    }
    return latest===station?station:{...station,...latest};
  });
}

// Avalanche bulletins as CAAMLv6 JSON, from the EAWS platforms: ARSO (in Slovenian) and the services of the
// bordering regions, Carinthia, Styria and Friuli Venezia Giulia (in English; none offers Slovenian). Each is
// published once a day at about 17:00. A bulletin covers a group of regions with the same danger; regions in no
// bulletin have no rating. Danger levels 1–5 (low … very_high); 0 is "no snow".
export const avalancheUrls = {
  SI: 'https://static.si.lawinen-warnung.eu/bulletins/latest/SI_sl_CAAMLv6.json',
  'AT-02': 'https://avalanche.report/bulletins/latest/AT-02_en_CAAMLv6.json',
  'AT-06': 'https://static.at-06.lawinen-warnung.eu/bulletins/latest/AT-06_en_CAAMLv6.json',
  'IT-36': 'https://bollettini.aineva.it/albina_files/latest/IT-36_en_CAAMLv6.json',
} as const;
export const avalancheLevels: Record<string, number> = { no_snow: 0, low: 1, moderate: 2, considerable: 3, high: 4, very_high: 5 };
// Elevation bounds are metres ("1600") or "treeline".
export interface AvalancheElevation { above?: string; below?: string; }
// period: all_day, or earlier / later (morning / afternoon).
export interface AvalancheRating { level: number; elevation: AvalancheElevation | null; period: string; }
export interface AvalancheProblem { type: string; elevation: AvalancheElevation | null; aspects: string[]; period: string; }
// Observers' field photos of the current conditions ("Trenutne razmere" on the bulletin page); date: YYYY-MM-DD.
export interface AvalanchePhoto { url: string; by: string; date: string; region: string; place: string; }
export interface AvalancheBulletin {
  regions: string[]; validUntil: string; level: number; ratings: AvalancheRating[]; problems: AvalancheProblem[];
  highlights: string; activity: string; snowpack: string; weather: string; tendency: string; photos: AvalanchePhoto[];
}
export interface Avalanche { publishedAt: string; bulletins: AvalancheBulletin[]; }
// The parts of a CAAMLv6 bulletin used here; every field may be missing.
interface CaamlBounds { lowerBound?: string; upperBound?: string; }
interface CaamlBulletin {
  publicationTime?: string; validTime?: { endTime?: string }; regions?: { regionID?: string }[];
  dangerRatings?: { mainValue?: string; elevation?: CaamlBounds; validTimePeriod?: string }[];
  avalancheProblems?: { problemType?: string; elevation?: CaamlBounds; aspects?: string[]; validTimePeriod?: string }[];
  avalancheActivity?: { highlights?: string; comment?: string }; snowpackStructure?: { comment?: string };
  weatherForecast?: { comment?: string }; tendency?: { highlights?: string }[];
  customData?: { ALBINA?: { bulletinPhotos?: { url?: string; copyright?: string; date?: string; microRegionId?: string; locationName?: string }[] } };
}
export function parseAvalanche(body: string): Avalanche {
  const list: CaamlBulletin[] | undefined = JSON.parse(body)?.bulletins;
  if (!Array.isArray(list) || !list.length) throw new Error('Avalanche bulletin missing');
  // Texts are plain, except some services' line breaks ("<br/>"): kept as new lines, any other tag dropped.
  const text = (value: unknown) => typeof value === 'string'
    ? value.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, '').replace(/[ \t]*\n[ \t]*/g, '\n').trim() : '';
  const elevation = (bounds?: CaamlBounds): AvalancheElevation | null =>
    bounds?.lowerBound || bounds?.upperBound ? { ...bounds.lowerBound ? { above: String(bounds.lowerBound) } : {}, ...bounds.upperBound ? { below: String(bounds.upperBound) } : {} } : null;
  const bulletins = list.map((b): AvalancheBulletin => {
    const ratings = (b.dangerRatings ?? []).filter(r => text(r.mainValue) in avalancheLevels)
      .map((r): AvalancheRating => ({ level: avalancheLevels[text(r.mainValue)], elevation: elevation(r.elevation), period: text(r.validTimePeriod) || 'all_day' }));
    return {
      regions: (b.regions ?? []).map(r => text(r.regionID)).filter(Boolean), validUntil: text(b.validTime?.endTime),
      level: Math.max(-1, ...ratings.map(r => r.level)), ratings,
      problems: (b.avalancheProblems ?? []).map((p): AvalancheProblem => ({ type: text(p.problemType), elevation: elevation(p.elevation), aspects: Array.isArray(p.aspects) ? p.aspects.map(String) : [], period: text(p.validTimePeriod) || 'all_day' })),
      highlights: text(b.avalancheActivity?.highlights), activity: text(b.avalancheActivity?.comment), snowpack: text(b.snowpackStructure?.comment),
      weather: text(b.weatherForecast?.comment), tendency: (Array.isArray(b.tendency) ? b.tendency : []).map(t => text(t.highlights)).filter(Boolean).join(' '),
      photos: (b.customData?.ALBINA?.bulletinPhotos ?? []).filter(p => /^https:\/\/[^\s"'<>]+$/.test(text(p.url)))
        .map(p => ({ url: text(p.url), by: text(p.copyright), date: text(p.date), region: text(p.microRegionId), place: text(p.locationName) })),
    };
  }).filter(b => b.regions.length && b.level >= 0);
  if (!bulletins.length) throw new Error('Avalanche bulletin has no rated regions');
  return { publishedAt: list.map(b => text(b.publicationTime)).filter(Boolean).sort().at(-1) ?? '', bulletins };
}
// Luftar (Tržič paragliding club) stations: one JSON file each, about 6 h of 10-minute readings,
// timestamps in Ljubljana wall-clock time without an offset. Positions are approximate.
export const luftarStations = {
  kriska: { name: 'Kriška gora', file: 'wsDataKriskaHiCharts', location: [46.3517, 14.3334] },
  sebenje: { name: 'Sebenje (Križe)', file: 'wsDataSebenjeHiCharts', location: [46.3310, 14.3000] },
} as const;
const luftarUrl = (id: keyof typeof luftarStations) => `https://www.luftar.si/data/${luftarStations[id].file}.json`;
export function parseLuftarHistory(body: string): WindSample[] {
  const rows: unknown = JSON.parse(body);
  if (!Array.isArray(rows)) throw new Error('Invalid Luftar data');
  return chronological(rows.flatMap((row): WindSample[] => {
    const m = String(row?.timestamp ?? '').match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    if (!m) return [];
    const dir = number(row.wind_direction);
    return [{ timestamp: localTime(Date.UTC(+m[1], +m[2]-1, +m[3], +m[4], +m[5])), temperature:number(row.air_temperature), avg: speed(row.wind_speed), gust: speed(row.wind_speed_max),
      direction: dir === null || dir < 0 || dir > 360 ? null : dir % 360 }];
  }));
}
// The listing is the newest reading of each station that has wind (Kriška gora sometimes sends rows with
// only a time, seen 2026-10-29); a station that fails is left out for this check.
async function loadLuftar(): Promise<Station[]> {
  const stations = await Promise.all((Object.keys(luftarStations) as (keyof typeof luftarStations)[]).map(async (id): Promise<Station | null> => {
    try {
      const response = await fetch(luftarUrl(id), { headers: { 'User-Agent': 'Paraglajzer/0.1 (shared paragliding weather cache)' }, signal: AbortSignal.timeout(8000) });
      if (!response.ok) return null;
      const samples = parseLuftarHistory(await response.text());
      const latest = samples.findLast(sample => sample.avg !== null) ?? samples.at(-1)!;
      const site = luftarStations[id];
      return { id: `luftar-${id}`, name: site.name, region: 'Gorenjska', source: 'luftar', url: 'https://www.luftar.si/', avg: latest.avg, gust: latest.gust, temperature:airTemperature(latest.temperature,latest.timestamp),
        direction: latest.direction === null ? '—' : compass8(latest.direction), observedAt: latest.timestamp, interval: 10, note: '', location: [...site.location] };
    } catch { return null; }
  }));
  const found = stations.filter(station => station !== null);
  if (!found.length) throw new Error('Luftar unavailable');
  return found;
}
export function parseFrames(html: string): Frame[] {
  const frames = [...html.matchAll(/src=["'](https?:\/\/meteo\.arso\.gov\.si\/uploads\/probase\/www\/model\/aladin\/field\/as_(\d{8})-(\d{4})_[^"']+_(\d{3})\.png)["']/g)].map(m => {
    const d=m[2], h=m[3]; const run = `${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}T${h.slice(0,2)}:${h.slice(2)}:00Z`;
    return { url:m[1].replace('http:', 'https:'), run, validAt:new Date(Date.parse(run)+Number(m[4])*3600000).toISOString() };
  });
  if (!frames.length) throw new Error('Forecast frames missing');
  const latest = frames.map(f => f.run).sort().at(-1);
  return frames.filter(f => f.run === latest).sort((a,b) => a.validAt.localeCompare(b.validAt));
}
export function parseThermals(xml: string) {
  const channel = new XMLParser().parse(xml)?.rss?.channel;
  if (!channel?.item) throw new Error('Thermal bulletin missing');
  const items = Array.isArray(channel.item) ? channel.item : [channel.item];
  return { issuedAt: String(channel.pubDate || ''), items: items.map((item: {title: string; description: string}) => {
    const cells=[...item.description.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(m=>plain(m[1]));
    const maxLift=cells.length>=6 ? number(cells.at(-2)) : null;
    return { title:plain(item.title), text:plain(item.description), maxLift };
  }) };
}
// vetr and Luftar stations are limited to Gorenjska (plus Kamnik), labelled Gorenjska; ARSO stations come
// from their own list (arsoStations), those in Gorenjska labelled so too; Skytech covers all of Slovenia
// with its own region labels. Station history is only served for stations in a
// cached listing, so it follows the same rule.
const gorenjska = (stations: Station[]): Station[] =>
  stations.filter(s => s.location !== null && inGorenjska(s.location)).map(s => ({ ...s, region: 'Gorenjska' }));
// Station listings, served together as key 'stations'.
export const stationKeys = ['vetr', 'skytech', 'arso', 'luftar'] as const;
export function sourceFor(key: string, anchor?: string): Source | null {
  if (key === 'jadralci') return { url:ARSO, interval:1800, load:() => discoverJadralci() };
  const point=regionalImage(key);
  if (point) return { url:point.url, interval:86400, image:true };
  const history = key.match(/^history:(vetr|skytech):([a-z0-9_-]{1,40})$/);
  const rose = key.match(/^rose:vetr:([a-z0-9_-]{1,40})$/);
  // Raw readings for the /vetr/ comparison: 30 min, so the 10 min before the last send are there even a while after it.
  const raw = key.match(/^raw:vetr:([a-z0-9_-]{1,40})$/);
  if (raw) return { url:`https://vetr.si/${raw[1]}/data/wind_all.json?duration=0.5`, interval:600, parse:parseVetrRaw };
  if (rose) return { url:`https://vetr.si/${rose[1]}/data/wind_all.json?duration=1`, interval:600, parse:parseVetrRose };
  if (history?.[1] === 'vetr') return { url:`https://vetr.si/${history[2]}`, interval:600, parse:parseVetrHistory };
  if (history?.[1] === 'skytech' && /^[a-z0-9]{32}$/.test(history[2])) return { url:'https://skytech.si/skytechsys/data.php', interval:600, init:{method:'POST', body:`c=graf&l=${history[2]}`, headers:{'Content-Type':'application/x-www-form-urlencoded'}}, parse:(body, skew) => parseSkytechHistory(body, anchor ?? new Date().toISOString(), skew) };
  if (key === 'luftar') return { url:'https://www.luftar.si/', interval:600, stations:true, load:async () => gorenjska(await loadLuftar()) };
  const luftarHistory = key.match(/^history:luftar:(kriska|sebenje)$/);
  if (luftarHistory) return { url:luftarUrl(luftarHistory[1] as keyof typeof luftarStations), interval:600, parse:parseLuftarHistory };
  const arsoHistory = key.match(/^history:arso:([A-Z0-9_-]{1,40})$/);
  if (arsoHistory) return { url:`${ARSO}/uploads/probase/www/observ/surface/text/sl/recent/observationAms_${arsoHistory[1]}history.xml`, interval:600, parse:parseArsoHistory };
  if (key === 'arso') return { url:ARSO, interval:600, stations:true, load:async () => (await loadArso()).map(s => s.location && inGorenjska(s.location) ? { ...s, region: 'Gorenjska' } : s) };
  if (key === 'vetr') return { url:'https://vetr.si/', interval:600, stations:true, parse:body => gorenjska(parseVetr(body)), next:nextVetrCheck };
  if (key === 'skytech') return { url:'https://skytech.si/skytechsys/data.php', interval:600, init:{method:'POST', body:'c=tabela', headers:{'Content-Type':'application/x-www-form-urlencoded'}}, stations:true, parse:parseSkytech };
  if (key === 'aviation') return { url:`${ARSO}/uploads/probase/www/aviation/fproduct/text/sl/aviation.txt`, interval:600, parse:body => body.replace(/\^/g,'Č').replace(/~/g,'č').replace(/\[/g,'Š').replace(/\{/g,'š').replace(/@/g,'Ž').replace(/`/g,'ž') };
  const webcam=key.match(/^webcam:(METEO-\d{1,6}_(?:n|ne|e|se|s|sw|w|nw))$/);
  if (webcam) return { url:`${ARSO}/uploads/probase/www/observ/webcam/json/sl/webcam_${webcam[1]}_data.json`, interval:600, parse:parseWebcams };
  if (key === 'temperatures') return {url:`${ARSO}/uploads/probase/www/observ/surface/text/sl/observationAms_si_latest.xml`,interval:600,parse:parseTemperatures,next:nextAutomaticCheck};
  if (key === 'snow') return { url:snowUrl, interval:43200, parse:parseSnow, next:nextSnowCheck };
  if (key === 'avalanche') return { url:avalancheUrls.SI, interval:1800, parse:parseAvalanche };
  const avalanche = key.match(/^avalanche:(AT-02|AT-06|IT-36)$/);
  if (avalanche) return { url:avalancheUrls[avalanche[1] as keyof typeof avalancheUrls], interval:1800, parse:parseAvalanche };
  // Vogel sets a seven-day cache lifetime on a changing JPEG. Share one URL per five minutes.
  if (key === 'vogel-camera') return {url:`https://www.vogel.si/jvogelcam/slika5.jpg?t=${Math.floor(Date.now()/300000)}`,interval:300,image:true};
  if (key === 'sounding') return { url:`${ARSO}/uploads/probase/www/observ/upper/sigps_ljubljana-bezigrad_zoom.png`, interval:1800, image:true };
  const [type,id] = key.split(':');
  if (type==='thermal' && key===`thermal:${id}` && Object.hasOwn(thermalRegions,id)) return { url:`${ARSO}/uploads/probase/www/aviation/RSS/termika${id}.xml`, interval:600, parse:parseThermals };
  if (type==='zaladin' && key===`zaladin:${id}` && Object.hasOwn(layers,id)) return { url:`https://zaladin.razor.si/zaladin.php?slika=${id}`, interval:1800, parse:parseFrames };
  // Only allow exact model image paths; never accept an arbitrary upstream URL.
  if (key.startsWith('frame:')) {
    const path=key.slice(6);
    if (/^as_\d{8}-\d{4}_[a-zA-Z0-9_-]+_\d{3}\.png$/.test(path)) return { url:`${ARSO}/uploads/probase/www/model/aladin/field/${path}`, interval:86400, image:true };
  }
  return null;
}
