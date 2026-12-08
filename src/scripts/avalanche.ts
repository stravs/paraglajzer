// Avalanche bulletins on the Sneg layer (map.ts, loadSnow): names, colours and the region panel. ARSO's for
// Slovenia, and those of the bordering services (sources.ts, avalancheUrls).
import type { AvalancheBulletin,AvalancheElevation,AvalancheProblem } from '../lib/sources';
import { escape,date } from './weather';

// The European danger scale: names as ARSO uses them, standard EAWS colours (level 5 is a red/black checker
// there; dark red here). 0 is "no snow".
export const dangerNames=['Ni snega','Majhna','Zmerna','Znatna','Velika','Zelo velika'];
export const dangerColors=['#ffffff','#ccff66','#ffff00','#ff9900','#ff0000','#a00000'];
export const staleColor='#d4d4d8';
// Problem types; ARSO's own labels where its text bulletin has them (vetrne klože, šibke plasti, ugodne razmere).
const problemNames:Record<string,string>={
  new_snow:'Novi sneg',wind_slab:'Vetrne klože',persistent_weak_layers:'Šibke plasti',wet_snow:'Moker sneg',
  gliding_snow:'Zdrsi snežne odeje',cornices:'Opasti',no_distinct_avalanche_problem:'Ni izrazitega problema',favourable_situation:'Ugodne razmere',
};
const periods:Record<string,string>={earlier:'dopoldne',later:'popoldne'};
const bound=(value:string)=>value==='treeline'?'gozdno mejo':`${value} m`;
const heights=(elevation:AvalancheElevation|null)=>[elevation?.above&&`nad ${bound(elevation.above)}`,elevation?.below&&`pod ${bound(elevation.below)}`].filter(Boolean).join(', ');
export const problemName=(type:string)=>problemNames[type]??type.replace(/_/g,' ');
// "Vetrne klože nad 1600 m": the list row's second line.
export const problemsLine=(problems:AvalancheProblem[])=>problems.map(p=>[problemName(p.type),heights(p.elevation)].filter(Boolean).join(' ')).join(' · ');
export const stale=(bulletin:AvalancheBulletin,now=Date.now())=>Date.parse(bulletin.validUntil)<now;
// Who issues each bulletin, linked from the panel; source keys as in sources.ts (sourceFor). Only ARSO's is in
// Slovenian; the others are in English.
export const avalancheProviders={
  SI:{key:'avalanche',name:'ARSO',url:'https://meteo.arso.gov.si/met/sl/weather/bulletin/mountain/avalanche/bulletin/',english:false},
  'AT-02':{key:'avalanche:AT-02',name:'LWD Kärnten',url:'https://lawinenwarndienst.ktn.gv.at/?lang=en',english:true},
  'AT-06':{key:'avalanche:AT-06',name:'LWD Steiermark',url:'https://www.lawine-steiermark.at/',english:true},
  'IT-36':{key:'avalanche:IT-36',name:'FVG · AINEVA',url:'https://bollettini-en.aineva.it/',english:true},
} as const;
export type AvalancheProvider=keyof typeof avalancheProviders;
// The coloured square with the level number: map badge, list icon and panel heading.
export function levelBadge(level:number,isStale:boolean,size='size-6 text-xs') {
  const color=isStale?staleColor:dangerColors[level];
  return `<span class="grid ${size} shrink-0 place-items-center rounded font-bold ${level===5&&!isStale?'text-white':'text-zinc-900'} ring-1 ring-black/20" style="background:${color}">${level}</span>`;
}
// Which slopes: 8 wedges, north up, the affected ones dark. Compass letters are Slovenian (S = sever).
const aspectOrder=['N','NE','E','SE','S','SW','W','NW'];
function aspectRose(aspects:string[]) {
  const wedge=(i:number)=>{
    const a=(i*45-22.5-90)*Math.PI/180,b=(i*45+22.5-90)*Math.PI/180,r=19;
    return `M24,30 L${(24+r*Math.cos(a)).toFixed(1)},${(30+r*Math.sin(a)).toFixed(1)} A${r},${r} 0 0 1 ${(24+r*Math.cos(b)).toFixed(1)},${(30+r*Math.sin(b)).toFixed(1)} Z`;
  };
  const named=aspects.map(a=>a.toUpperCase());
  return `<svg viewBox="0 -4 48 54" width="54" height="61" class="shrink-0" role="img" aria-label="Pobočja: ${escape(named.join(', ')||'vsa')}">
    ${aspectOrder.map((a,i)=>`<path d="${wedge(i)}" fill="${named.length===0||named.includes(a)?'#27272a':'#e4e4e7'}" stroke="#fff" stroke-width="1"/>`).join('')}
    <text x="24" y="8" text-anchor="middle" font-size="12" font-weight="700" fill="#18181b">S</text></svg>`;
}
// The region panel: level, any height or time split, the problems with their slopes, then ARSO's texts.
export function avalancheCard(bulletin:AvalancheBulletin,english:boolean) {
  const isStale=stale(bulletin);
  const split=bulletin.ratings.length>1?`<ul class="mt-2 space-y-1 text-sm">${bulletin.ratings.map(r=>`<li class="flex items-center gap-2">${levelBadge(r.level,isStale,'size-5 text-[11px]')}<span>${dangerNames[r.level]}${[heights(r.elevation),periods[r.period]].filter(Boolean).map(t=>` · ${escape(t)}`).join('')}</span></li>`).join('')}</ul>`:'';
  const problems=bulletin.problems.map(p=>`<li class="flex items-center gap-4 rounded-lg border border-zinc-200 px-3 py-2">${aspectRose(p.aspects)}<div>
    <p class="text-base leading-snug font-semibold text-zinc-950">${escape(problemName(p.type))}</p>
    <p class="mt-1 text-sm leading-snug text-zinc-700">${escape([heights(p.elevation)||'vse višine',periods[p.period]].filter(Boolean).join(' · '))}</p></div></li>`).join('');
  const texts=([['Plazovi',bulletin.activity],['Snežna odeja',bulletin.snowpack],['Vreme',bulletin.weather],['Razvoj',bulletin.tendency]] as const)
    .filter(([,text])=>text).map(([title,text],i)=>`<details class="border-t border-zinc-100 py-2"${i===0?' open':''}><summary class="cursor-pointer text-sm font-semibold">${title}</summary><p class="mt-1 text-sm leading-6 whitespace-pre-line text-zinc-700"${english?' lang="en"':''}>${escape(text)}</p></details>`);
  // Observers' photos, after the avalanche text as on the bulletin page: a row swiped sideways, loaded lazily (only
  // the ones in sight, once the panel is open); a tap opens the full photo.
  const day=(value:string)=>value.replace(/^\d{4}-0?(\d+)-0?(\d+)$/,'$2. $1.');
  const photos=bulletin.photos.length?`<section class="border-t border-zinc-100 py-2" aria-label="Trenutne razmere"><h3 class="text-sm font-semibold">Trenutne razmere</h3>
    <div class="mt-2 flex snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain pb-1">${bulletin.photos.map(photo=>{
      const caption=[photo.place,day(photo.date),photo.by&&`© ${photo.by}`].filter(Boolean).join(' · ');
      return `<figure class="${bulletin.photos.length>1?'w-4/5':'w-full'} shrink-0 snap-start"><a href="${escape(photo.url)}" target="_blank" rel="noopener noreferrer" class="block"><img src="${escape(photo.url)}" alt="${escape(caption)}" loading="lazy" decoding="async" class="aspect-[4/3] w-full rounded bg-zinc-100 object-cover"></a>
        <figcaption class="mt-1 truncate text-xs text-zinc-500">${escape(caption)}</figcaption></figure>`;
    }).join('')}</div></section>`:'';
  return `<div class="py-3">
    <div class="flex items-center gap-3">${levelBadge(bulletin.level,isStale,'size-11 text-xl')}<div><p class="text-lg font-semibold">${bulletin.level} · ${dangerNames[bulletin.level]}</p><p class="text-xs text-zinc-500">nevarnost snežnih plazov${bulletin.ratings.length>1?' (najvišja)':''}</p></div></div>
    ${split}
    ${isStale?'<p class="mt-2 text-sm text-amber-700">Zastarelo: napoved je veljala do '+escape(date(bulletin.validUntil))+'</p>':''}
    ${bulletin.highlights?`<p class="mt-3 font-medium"${english?' lang="en"':''}>${escape(bulletin.highlights)}</p>`:''}
    ${problems?`<ul class="mt-3 space-y-2">${problems}</ul>`:''}
    ${texts.length&&english?'<p class="mt-3 text-xs text-zinc-500">Besedilo je v angleščini, kot ga objavlja služba.</p>':''}
    <div class="mt-2">${texts.slice(0,1).join('')}${photos}${texts.slice(1).join('')}</div>
  </div>`;
}
// Bottom-left legend on the Sneg layer (index.astro, #avalanche-legend): levels 1–5.
export const legendRows=()=>dangerNames.slice(1).map((name,i)=>`<span class="flex items-center gap-1.5">${levelBadge(i+1,false,'size-3.5 text-[9px]')}${name}</span>`).join('');
