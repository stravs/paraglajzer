import { celsius,snowChart,temperatureValue } from './snow-chart';
import { areaSelection } from './area-selection';
import { TerrainMap,Marker,meters,type Position,type Bounds } from './terrain-map';
import { regionPath,avoidStations } from './terrain';
import { view } from './relief';
import type { Station,SnowStation,Reading,WebcamFrame,Avalanche,AvalancheBulletin } from '../lib/sources';
import { windPanel } from './wind-panel';
import { degrees,speed,arrowShape } from './wind';
import { windFeed,refreshWind } from './wind-feed';
import { alpejadranCameras } from '../lib/alpejadran-cameras';
import { $,escape,date,freshness,imageSource,read,save,source,startPolling } from './weather';
import { clock,windColor } from './wind-charts';
import { snowDay } from '../lib/snow-history';
import { avalancheCard,avalancheProviders,dangerColors,dangerNames,levelBadge,problemsLine,stale,staleColor,type AvalancheProvider } from './avalanche';

const map=new TerrainMap();
map.root.dataset.ready='';
let stations:Station[]=windFeed.stations;
let selected:Station|null=null;
// Each station has two markers: the arrow (focusable, carries the title) and its number label. They are
// separate so every arrow can draw above every label, including neighbouring stations' labels.
const markers=new Map<string,Marker>(),labels=new Map<string,Marker>();

function icon(station:Station) {
  const {stale}=freshness(station,Date.now());
  const isSelected=selected?.id===station.id;
  const fill=windColor(station.avg),stroke=windColor(station.gust??station.avg);
  const deg=degrees[station.direction];
  const size=view.zoom<9?23:34;
  const shape=arrowShape(deg,fill,stroke);
  const fade=stale&&!isSelected?'opacity-50 hover:opacity-100':'';
  const text=`${speed(station.avg)}${station.gust===null?'':`<span class="font-normal text-zinc-600"> / ${speed(station.gust)}</span>`}${stale?' · !':''}`;
  const arrow=`<svg viewBox="-18 -18 36 36" width="${size}" height="${size}" class="block overflow-visible drop-shadow-[0_1px_2px_rgb(0_0_0/0.35)] transition hover:scale-110 ${fade}">${shape}</svg>`;
  const label=`<span class="block whitespace-nowrap text-center rounded-xl bg-white/95 font-semibold tabular-nums text-zinc-900 shadow-sm transition ${fade} ${isSelected?'ring-2 ring-brand':'ring-1 ring-black/10'} px-1.5 text-[11px] leading-4">${text}</span>`;
  // The label hangs from the station point, 2 px below the arrow.
  return {arrow,label,labelTop:size/2+2};
}
function label(station:Station) {
  return `${station.name} · veter ${speed(station.avg)} m/s · sunki ${speed(station.gust)} m/s · ${station.direction} · ${freshness(station,Date.now()).label}`;
}

function renderMarkers() {

  const activeIds=new Set(stations.filter(s=>s.location).map(s=>s.id));
  for(const [id,marker] of markers)if(!activeIds.has(id)){
    marker.remove();markers.delete(id);labels.get(id)?.remove();labels.delete(id);
  }
  for(const station of stations) {
    if(!station.location)continue;
    const at:[number,number]=[station.location[1],station.location[0]];
    let marker=markers.get(station.id),labelMarker=labels.get(station.id);
    if(!marker||!labelMarker) {
      const element=document.createElement('div'),labelElement=document.createElement('div');
      element.tabIndex=0;element.setAttribute('role','button');element.className='cursor-pointer';
      labelElement.className='cursor-pointer';labelElement.setAttribute('aria-hidden','true');
      for(const target of [element,labelElement])target.addEventListener('click',event=>{event.stopPropagation();openSite(station.id);});
      element.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openSite(station.id);}});
      marker=new Marker(element,at).addTo(map);
      labelMarker=new Marker(labelElement,at,true).addTo(map);
      markers.set(station.id,marker);labels.set(station.id,labelMarker);
    }
    const {arrow,label:text,labelTop}=icon(station);
    marker.at=labelMarker.at=at;
    labelMarker.offset=labelTop;
    marker.draw();labelMarker.draw();
    const element=marker.element,labelElement=labelMarker.element;
    element.innerHTML=arrow;labelElement.innerHTML=text;
    // All arrows above all labels; within each, selected above fresh above stale, so live readings are
    // not hidden by dead stations.
    const rank=selected?.id===station.id?2:freshness(station,Date.now()).stale?0:1;
    element.style.zIndex=String(4+rank);labelElement.style.zIndex=String(1+rank);
    element.setAttribute('title',label(station));element.setAttribute('aria-label',label(station));
  }
  syncLocations();
}

// Additional observations and regional forecasts.
interface Webcam {name:string;region:string;location:[number,number];page:string;images:{title:string;url:string;source:string}[]}
// Shared camera outline for map and list.
const cameraPath='<path d="M3 6.5h4L9 4h6l2 2.5h4a1 1 0 0 1 1 1V19a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7.5a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="3.5"/>';
let openMarker:Marker|null=null;
// A row in the station list (see "List"): group heading, title, a small line under it, an icon and a value on the
// right (icon and value are HTML). Each extra layer's item is its marker with its row. snow: depth in cm;
// level: avalanche danger.
interface Row {station?:string;elevation?:number;group:string;title:string;sub:string;icon:string;value:string;fade?:boolean;snow?:number;level?:number;temperature?:Reading}
interface Item {marker:Marker;row:Row}
// The open marker gets a green ring, like a selected station's label.
const markerButton=(marker:Marker)=>marker.element.firstElementChild as HTMLButtonElement;
function ring(marker:Marker|null,on:boolean) {
  marker&&markerButton(marker).classList.toggle('ring-2',on);marker&&markerButton(marker).classList.toggle('ring-brand',on);
}
// A webcam or snow station in the panel: title, a small meta line (HTML) and a body (HTML).
function openCard(marker:Marker,title:string,meta:string,body:string,thanks:'arso'|'alpejadran'|'geosphere'|null='arso',target?:HTMLElement) {
  if(target===$('site-card')){
    target.innerHTML=body;
    return target;
  }
  if(target){
    const snow=target.id==='site-snow';
    const heading=title===$('site-name').textContent?'':`<h3 class="font-semibold">${escape(title)}</h3>`;
    target.insertAdjacentHTML('beforeend',`<section data-provider="${thanks??''}" class="${snow?'':'mt-4 border-t border-zinc-200 pt-3'}">${heading}<div class="text-xs text-zinc-500">${meta}</div>${body}</section>`);
    return target.lastElementChild!;
  }
  clearOpen();
  openMarker=marker;ring(marker,true);
  $('site-name').textContent=title;$('site-meta').innerHTML=meta;
  $('site-card').innerHTML=body;
  showContent('card');
  $('site-card').dataset.provider=thanks??'';
  renderList();
  placePanel();
  panel.focus({preventScroll:true});
  return $('site-card');
}
// A marker whose look sits on a button inside it: the marker's own element is moved by the map (CSS
// transform). Above the wind markers (z-index 1–6), below the card.
function overlayMarker([lat,lon]:[number,number],className:string,html:string,name:string,onClick:(marker:Marker,target?:HTMLElement)=>void) {
  const element=document.createElement('div');element.style.zIndex='7';
  element.innerHTML=`<button type="button" class="cursor-pointer bg-white/95 shadow-sm ring-1 ring-black/10 transition hover:scale-110 ${className}">${html}</button>`;
  const button=element.firstElementChild as HTMLButtonElement;
  button.setAttribute('aria-label',name);button.title=name;

  const marker=new Marker(element,[lon,lat]);
  actions.set(marker,onClick);
  element.addEventListener('click',event=>{event.stopPropagation();onClick(marker);});
  return marker;
}
const arsoLink=(url:string)=>`<a href="${escape(url)}" target="_blank" rel="noopener noreferrer" class="underline">ARSO</a>`;
let vogelTimer=0;
function vogelCamera(container:HTMLElement){
  const figure=document.createElement('figure');
  figure.dataset.provider='vogel';
  figure.hidden=true;
  figure.className='mt-4 border-t border-zinc-200 pt-3';
  figure.innerHTML=`<a target="_blank" rel="noopener" class="block"></a>
    <figcaption class="mt-1 text-xs text-zinc-500">Snežko Snežak · <a href="https://vogel.si/kamere/" target="_blank" rel="noopener" class="underline">Vogel</a> · <span></span></figcaption>`;
  container.insertBefore(figure,container.firstChild);
  const link=figure.querySelector('a')!,caption=figure.querySelector('span')!;
  async function refresh(){
    if(!figure.isConnected)return;
    try{
      const frame=await imageSource('vogel-camera');
      const image=new Image();
      image.className='aspect-video w-full rounded bg-zinc-100 object-cover';
      image.alt='Vogel · Snežko Snežak';
      image.src=frame.url;
      await image.decode();
      if(!figure.isConnected)return;
      link.href=frame.url;
      link.replaceChildren(image);
      const stale=frame.stale||Date.now()-frame.modified>1800000;
      caption.textContent=(stale?'Zastarelo · ':'')+date(frame.modified);
      caption.classList.toggle('text-amber-700',stale);
      figure.hidden=false;
    }catch{
      figure.hidden=true;
    }
    if(!figure.isConnected)return;
    showThanks();
    vogelTimer=window.setTimeout(refresh,300000);
  }
  void refresh();
}
const missingCameras=new Set<Marker>();
async function loadCameras() {
  const icon=`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${cameraPath}</svg>`;
  const markerClass='grid size-6 place-items-center rounded-full';
  const rowIcon=(color:string)=>`<span class="${markerClass} ${color} ring-1 ring-black/10">${icon}</span>`;

  const linked=alpejadranCameras.map((cam):Item=>{
    const elevation=`${cam.elevation} m`,name=`Spletna kamera: ${cam.name}`;
    const marker=overlayMarker(cam.location,`${markerClass} text-brand hover:text-brand-dark`,icon,name,(marker,target)=>{
      const url=`https://alpejadran.si/cam/${encodeURIComponent(cam.slug)}`,note=cam.approximate?' · približna lokacija':'';
      openCard(marker,cam.name,`${elevation} · Vir: Alpejadran${note}`,
        `<a href="${url}" target="_blank" rel="noopener noreferrer" class="my-2 inline-block text-sm font-medium text-brand underline underline-offset-2">Poglej spletno kamero</a>`,'alpejadran',target);
    });

    return {row:{station:cam.station,elevation:cam.elevation,group:'Alpejadran',title:cam.name,sub:'Zunanja povezava',value:'',icon:rowIcon('text-brand')},marker};
  });
  // The link-only cameras still work if the ARSO catalog cannot load.
  const data=await fetch('/webcams.json').then(response=>response.ok?response.json():null).catch(()=>null);
  const list=Array.isArray(data)?data as Webcam[]:[];
  return list.map((cam):Item=>({row:{group:cam.region,title:cam.name,sub:cam.images.map(image=>image.title).join(' · '),value:'',
    icon:rowIcon('text-zinc-700')},
  marker:overlayMarker(cam.location,`${markerClass} text-zinc-700 hover:text-black`,icon,`Spletna kamera: ${cam.name}`,(marker,target)=>{
    // The undated ARSO URL returns a placeholder JPEG even when no photo exists.
    const card=openCard(marker,cam.name,`${arsoLink(cam.page)} · ${escape(cam.region)} · spletna kamera`,
      '<div data-webcam class="grid gap-3 py-3"></div>','arso',target);
    const gallery=card.querySelector<HTMLElement>('[data-webcam]')!;
    if(target)card.setAttribute('hidden','');
    else gallery.textContent='Nalaganje …';
    let remaining=cam.images.length,empty=0;
    cam.images.forEach(async({source:key,url,title},index)=>{
      try{
        const {data,error}=await source<Record<string,WebcamFrame>>(key);
        const frame=data?.[url];
        if(!gallery.isConnected||error)return;
        if(!frame){empty++;return;}
        const image=new Image();
        image.alt=`${cam.name} · ${title}`;
        image.className='aspect-video w-full rounded bg-zinc-100 object-cover';
        image.src=frame.url;
        await image.decode();
        if(!gallery.isConnected)return;
        const figure=document.createElement('figure');
        figure.style.order=String(index);
        figure.innerHTML=`<a href="${escape(frame.url)}" target="_blank" rel="noopener noreferrer" class="block"></a>
          <figcaption class="mt-1 text-xs text-zinc-500">${escape(title)} · <time>${date(frame.at)}</time></figcaption>`;
        figure.querySelector('a')!.appendChild(image);
        if(!gallery.childElementCount)gallery.replaceChildren();
        gallery.appendChild(figure);
        if(target&&card.hasAttribute('hidden')){card.removeAttribute('hidden');showThanks();}
      }catch{/* Skip a missing frame without hiding the other views. */}
      finally{
        if(--remaining===0&&gallery.isConnected&&!gallery.childElementCount){
          if(target)card.remove();
          else gallery.textContent='Kamera ni na voljo.';
          // Only a confirmed empty feed should hide a pin on a weak connection.
          if(empty===cam.images.length&&!missingCameras.has(marker)){
            missingCameras.add(marker);
            marker.element.hidden=true;
            syncLocations();
            window.setTimeout(()=>{missingCameras.delete(marker);syncLocations();},600000);
          }
        }
      }
    });
  })})).concat(linked);
}
// Each station is a pill like the list row: a snowflake, the snow depth and, in blue, the new snow ("55 cm +15").
// Stations with all readings 0 or missing are left out. The panel has both readings with their times.
const snowBars=[
  {key:'newSnow',title:'Novi sneg',unit:'cm'},
  {key:'depth',title:'Snežna odeja',unit:'cm'},
] as const;
// Only the time for today's readings, the date too for older ones.
const when=(at:string)=>snowDay(Date.parse(at))===snowDay(Date.now())?clock(at):date(at);
function setTemperature(row:HTMLElement,reading?:Reading){
  row.querySelector('[data-temp-value]')!.innerHTML=temperatureValue(reading);
  row.querySelector('[data-temp-time]')!.textContent=reading?' · temperatura '+when(reading.at):'';
}
let snowTimer=0,snowDue=0,lastSnow='';
async function snowItems() {
  const latest=await source<SnowStation[]>('snow').catch(()=>null);
  const data=latest?.data??read<SnowStation[]|null>('snow-v1',null);
  snowDue=latest?.nextCheck??Date.now()+60000;
  clearTimeout(snowTimer);
  snowTimer=window.setTimeout(()=>{if(!document.hidden)refreshSnow();},Math.max(10000,snowDue-Date.now()+1500));
  if(!Array.isArray(data))throw new Error('Snow unavailable');
  const old=(at:string|undefined,geo:boolean)=>!at||Date.now()-Date.parse(at)>(geo?3600000:86400000);
  const stations=data.map(station=>({...station,
    expired:!latest?.data||old((station.depth??station.newSnow)?.at,station.provider==='geosphere')}));
  const signature=JSON.stringify(stations);
  if(signature===lastSnow)return null;
  lastSnow=signature;
  if(latest?.data)save('snow-v1',data);
  const amount=(reading:Reading|null,unit:string)=>reading?`${reading.value} ${unit}${reading.hours?`/${reading.hours} h`:''}`:'—';
  const flake='<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="text-sky-600" aria-hidden="true"><path d="M2 12h20M12 2v20M20 16l-4-4 4-4M4 8l4 4-4 4M16 4l-4 4-4-4M8 20l4-4 4 4"/></svg>';
  // Hide known zero readings without treating an offline sensor as zero.
  return stations.filter(({depth,newSnow})=>depth?.value!==0||(newSnow?.value??0)>0).map((station):Item=>{
    const geo=station.provider==='geosphere';
    const {depth:d,newSnow:n}=station;
    const pill=`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 text-sky-600" aria-hidden="true"><path d="M2 12h20M12 2v20M20 16l-4-4 4-4M4 8l4 4-4 4M16 4l-4 4-4-4M8 20l4-4 4 4"/></svg>`
      +(d?`<span>${d.value}<span class="font-normal text-zinc-500"> cm</span></span>`:'')
      +(n?.value?`<span class="text-sky-600">+${n.value}${d?'':'<span class="font-normal"> cm</span>'}</span>`:'');
    const name=`${station.name} · ${snowBars.filter(bar=>station[bar.key]).map(bar=>`${bar.title.toLowerCase()} ${amount(station[bar.key],bar.unit)}`).join(' · ')||'Ni podatkov'}`;
    const {depth,newSnow,expired}=station,at=depth?.at??newSnow?.at;
    const row={elevation:station.elevation,temperature:station.temperature,snow:d?.value,fade:expired,group:'Snežna odeja',title:station.name,sub:at?(expired?'Zastarelo · ':'')+date(at):'Ni podatkov',icon:flake,
      value:`${depth?`${depth.value}<span class="font-normal text-zinc-500"> cm</span>`:''}${newSnow?.value?` <span class="text-sky-600">+${newSnow.value}</span>`:''}`};
    return {row,marker:overlayMarker(station.location,(expired?'opacity-50 ':'')+'flex items-center gap-1 rounded-full px-1 text-sm leading-6 font-semibold tabular-nums whitespace-nowrap text-zinc-900',pill,name,(marker,target)=>{
      const shared=target&&selected?.name===station.name&&!geo?selected:undefined;
      const summary=`<div data-snow-summary class="flex min-h-11 items-center justify-between gap-1 border-b border-zinc-100 whitespace-nowrap text-sm font-semibold tabular-nums min-[375px]:text-base">
          <span class="inline-flex items-center gap-1"><span class="sr-only">Snežna odeja </span>${flake}${amount(d,'cm')}</span>
          <span class="text-sky-700"><span class="sr-only">Novi sneg </span>${n?'+'+amount(n,'cm'):'—'}</span>
          <span class="flex" data-temp-value></span>
        </div>`;
      const provider=geo?'<a href="https://data.hub.geosphere.at/dataset/klima-v2-10min" target="_blank" rel="noopener noreferrer" class="underline">GeoSphere Austria</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer" class="underline">CC BY 4.0</a>':arsoLink('https://vreme.arso.gov.si/sneg/tabela');
      const card=openCard(marker,station.name,'',
        `${summary}
        <div data-snow-history class="my-3 text-sm text-zinc-500">Nalaganje zgodovine …</div>
        <p data-snow-meta class="text-xs text-zinc-500">${provider}${altitude(station)} · ${at?(expired?'Zastarelo · ':'')+'sneg '+when(at):'Ni podatkov'}<span data-temp-time></span></p>`,geo?'geosphere':'arso',target);
      const temperature=shared?.temperature??station.temperature;
      const readings=card.querySelector<HTMLElement>('[data-snow-summary]')!.parentElement!;
      if(shared)readings.dataset.sharedTemp=shared.id;
      setTemperature(readings,temperature);
      if(!geo&&!temperature){
        void source<Record<string,Reading>>('temperatures').then(({data})=>{
          if(!readings.isConnected||shared&&selected?.temperature)return;
          setTemperature(readings,data?.[station.location.map(n=>n.toFixed(4)).join(',')]);
        }).catch(()=>{/* Keep the placeholder when the temperature feed is unavailable. */});
      }
      void snowChart(card.querySelector<HTMLElement>('[data-snow-history]')!,station);
    })};
  });
}
// ---- Avalanche danger (ARSO and the bordering services) ----
// Every rated region gets a fill, a numbered badge and a list row, including across the
// border. The colour shows the highest level when it varies by height or time; expired bulletins are grey.
// A region without a rating is not shown. Each service is a source of its own, so one that is down leaves
// the others. Outlines: public/avalanche-regions.json (scripts/avalanche-regions.mjs).
type Ring=[number,number][];
interface RegionFeature {type:'Feature';properties:{id:string;name:string;provider:AvalancheProvider};geometry:{type:'MultiPolygon';coordinates:Ring[][]}}
// List and search navigation target: the centroid of the region's largest ring ([lat, lon]).
function regionMiddle(geometry:RegionFeature['geometry']):[number,number] {
  let best:[number,number]=[0,0],bestArea=-1;
  for(const [ring] of geometry.coordinates){
    let area=0,x=0,y=0;
    ring.forEach(([x1,y1],i)=>{const [x2,y2]=ring[(i+1)%ring.length],cross=x1*y2-x2*y1;area+=cross;x+=(x1+x2)*cross;y+=(y1+y2)*cross;});
    if(Math.abs(area)>bestArea){bestArea=Math.abs(area);best=[y/(3*area),x/(3*area)];}
  }
  return best;
}
// Clicks on a region's fill open the same panel as its list row.
const avalancheRegions=new Map<string,Marker>();
const avalancheToggle=$<HTMLInputElement>('avalanche-toggle');
const avalancheStatus=$('avalanche-status');
let avalancheItems:Item[]=[];
let avalancheRequest=0;
let avalancheTimer:number|undefined;
function clearAvalanche(){
  if(avalancheItems.some(item=>item.marker===openMarker))closePanel();
  for(const item of avalancheItems)item.marker.remove();
  avalancheItems=[];
  avalancheRegions.clear();
  $('avalanche-areas').replaceChildren();
  syncLocations();
}
avalancheToggle.addEventListener('change',refreshAvalanche);
async function refreshAvalanche(){
  clearTimeout(avalancheTimer);
  const request=++avalancheRequest;
  avalancheStatus.textContent='';
  if(!avalancheToggle.checked){clearAvalanche();return;}
  avalancheStatus.textContent='Nalaganje plazovnega poročila…';
  try {
    await loadAvalanche(request);
  } catch {
    if(request!==avalancheRequest)return;
    clearAvalanche();
    avalancheToggle.checked=false;
    avalancheStatus.textContent='Plazovno poročilo ni na voljo.';
  }
}
async function loadAvalanche(request:number) {
  const providers=Object.entries(avalancheProviders) as [AvalancheProvider,typeof avalancheProviders[AvalancheProvider]][];
  const [regions,...results]=await Promise.all([
    fetch('/avalanche-regions.json').then(r=>r.json() as Promise<{features:RegionFeature[]}>),
    ...providers.map(([,{key}])=>source<Avalanche>(key).then(({data})=>data,()=>null)),
  ]);
  if(results.every(data=>!data))throw new Error('Avalanche bulletins unavailable');
  // A region's bulletin comes from its own service (Carinthia's file also covers parts of Tyrol, for example).
  const byRegion=new Map<string,AvalancheBulletin>();
  providers.forEach(([provider],i)=>{for(const bulletin of results[i]?.bulletins??[])for(const id of bulletin.regions)if(id.startsWith(provider))byRegion.set(id,bulletin);});
  if(request!==avalancheRequest)return;
  const previous=[...avalancheRegions].find(([,marker])=>marker===openMarker)?.[0];
  if(avalancheItems.length)clearAvalanche();
  const items:Item[]=[];
  for(const {properties:{id,name,provider},geometry} of regions.features){
    const bulletin=byRegion.get(id);
    if(!bulletin)continue;
    const {name:issuer,url,english}=avalancheProviders[provider],level=bulletin.level,isStale=stale(bulletin);
    const meta=`<a href="${url}" target="_blank" rel="noopener noreferrer" class="underline">${escape(issuer)}</a> · plazovi · ${isStale?'<span class="text-amber-700">zastarelo</span>':`velja do ${escape(date(bulletin.validUntil))}`}`;
    const show=(marker:Marker)=>openCard(marker,name,meta,avalancheCard(bulletin,english),provider==='SI'?'arso':null);
    const label=`Nevarnost plazov: ${name} · ${level} ${dangerNames[level].toLowerCase()}`;
    const marker=overlayMarker(regionMiddle(geometry),'grid place-items-center rounded-md p-0.5',levelBadge(level,isStale),label,show);
    const problems=problemsLine(bulletin.problems)||'Brez posebnih problemov';
    items.push({marker,row:{group:'Nevarnost plazov',title:name,sub:provider==='SI'?problems:`${issuer} · ${problems}`,fade:isStale,level,
      icon:levelBadge(level,isStale),value:dangerNames[level]}});
    avalancheRegions.set(id,marker);
  }
  if(!items.length)throw new Error('No rated regions');
  for(const feature of regions.features){
    const {id}=feature.properties,bulletin=byRegion.get(id);
    if(!bulletin)continue;
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');
    path.dataset.region=id;
    path.setAttribute('d',regionPath(feature.geometry.coordinates));
    path.setAttribute('vector-effect','non-scaling-stroke');
    path.setAttribute('fill',stale(bulletin)?staleColor:dangerColors[bulletin.level]);
    $('avalanche-areas').appendChild(path);
  }
  avalancheItems=items;
  for(const item of items)item.marker.addTo(map);
  avalancheStatus.textContent=results.some(data=>!data)?'Za nekatere regije poročilo ni na voljo.':'';
  syncLocations();
  const current=previous&&avalancheRegions.get(previous);
  if(current)markerButton(current).click();
  // Recheck at bulletin expiry or after the provider cache interval.
  const now=Date.now();
  const expiries=[...byRegion.values()].map(b=>Date.parse(b.validUntil)-now).filter(ms=>ms>0);
  avalancheTimer=window.setTimeout(refreshAvalanche,Math.min(1800000,...expiries)+1000);
}

const observations:Item[]=[];

const actions=new WeakMap<Marker,(marker:Marker,target?:HTMLElement)=>void>();
async function addObservations(load:()=>Promise<Item[]|null>,error:string) {
  try {
    const items=await load();
    if(!items)return;
    let replacement:Marker|undefined;
    if(load===snowItems){
      for(const item of observations.filter(item=>item.row.group==='Snežna odeja')){
        if(openMarker===item.marker){
          replacement=items.find(next=>next.row.title===item.row.title)?.marker;
          if(!replacement)closePanel();
        }
        item.marker.remove();
        observations.splice(observations.indexOf(item),1);
      }
    }
    for(const item of items)item.marker.addTo(map);
    observations.push(...items);
    if(replacement){
      openMarker=replacement;
      ring(replacement,true);
      actions.get(replacement)?.(replacement,$('site-card'));
    }
    syncLocations();
    if(selected||openMarker)showCompanions();

  } catch { $('map-status').textContent=error; }
}
const wide=matchMedia('(min-width: 768px)');


// ---- Site panel ----
let windPanels:ReturnType<typeof windPanel>[]=[];
function renderWindDetails(){
  const shared=$('site-snow').querySelector<HTMLElement>('[data-shared-temp]');
  for(const graph of windPanels){
    const station=stations.find(s=>s.id===graph.id);
    if(!station)continue;
    const hideTemp=shared?.dataset.sharedTemp===station.id;
    if(hideTemp&&station.temperature)setTemperature(shared!,station.temperature);
    graph.update(station,hideTemp);
  }
}
function showWinds(members:ListRow[]){
  const feeds=members.flatMap(row=>{
    const station=stations.find(s=>s.id===row.id);
    return station?[station]:[];
  });
  const changed=feeds.length!==windPanels.length||feeds.some((s,i)=>s.id!==windPanels[i]?.id);
  if(changed){
    $('wind-graphs').replaceChildren();
    $('wind-roses').replaceChildren();
    windPanels=feeds.map((station,i)=>windPanel(station,i,feeds.length>1));
  }
  $('site-wind').hidden=!feeds.length;
  renderWindDetails();
  if(changed)for(const graph of windPanels)void graph.refresh();
}
addEventListener('resize',()=>{for(const graph of windPanels)graph.render();});
function openSite(id:string) {
  const station=stations.find(s=>s.id===id);
  if(!station)return;
  clearOpen();
  selected=station;
  $('site-name').textContent=station.name;
  showContent('wind');
  renderMarkers();
  placePanel();
  const slug=slugs().get(id);
  if(slug)window.history.replaceState(null,'',`#${slug}`);
  // Focus the panel itself (no highlighted button); Tab then reaches the close button.
  panel.focus({preventScroll:true});
}

// ---- Panel ----
// One panel (#site) for whatever was tapped: a wind station (#site-wind) or a webcam or snow station (#site-card).
// Phones: a bottom sheet. Desktop: a drawer on the right.
const panel=$('site'),page=$('map-page');
let kind:'wind'|'card'='wind';
function showContent(next:'wind'|'card') {
  kind=next;
  $('site-meta').hidden=kind!=='card';
  $('site-wind').hidden=kind!=='wind';$('site-card').hidden=kind!=='card';
  // Wind graphs need the width; a webcam or snow card is narrower (same widths as --drawer in index.astro).
  panel.classList.toggle('md:w-[560px]',kind==='wind');panel.classList.toggle('md:w-96',kind==='card');
}

const list=$('list'),header=document.querySelector('header')!;
function freeArea() {
  const {clientWidth:width,clientHeight:height}=map.root;
  return wide.matches
    ?{left:list.offsetWidth,right:width-(page.dataset.drawer?panel.offsetWidth:0),top:header.offsetHeight,bottom:height}
    :{left:0,right:width,top:header.offsetHeight,bottom:height};
}
for(const button of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')){
  button.addEventListener('click',()=>{
    const {left,right,top,bottom}=freeArea();
    map.zoomAt({x:(left+right)/2,y:(top+bottom)/2},Number(button.dataset.zoom));
  });
}
function placePanel() {
  panel.scrollTop=0;
  setPanel(true);
  showCompanions();
}
// Only map search and shared links move the map.
function navigate(at:Position) {
  const {left,right,top,bottom}=freeArea();
  const {clientWidth:width,clientHeight:height}=map.root;
  map.easeTo({center:at,zoom:Math.max(view.zoom,11),offset:[(left+right-width)/2,(top+bottom-height)/2]});
}
// What is open (station or card) is closed, but the panel stays: something else opens in it next.
function clearOpen() {
  clearTimeout(vogelTimer);
  panel.querySelector('[data-provider=vogel]')?.remove();
  windPanels=[];
  $('wind-graphs').replaceChildren();
  $('wind-roses').replaceChildren();
  if(selected){selected=null;renderMarkers();}
  ring(openMarker,false);openMarker=null;renderList();
}
// Open/close with a slide (up on phones, from the right on desktop) and fade. data-drawer moves the map controls.
const closedPanel=['invisible','opacity-0','max-md:translate-y-full','md:translate-x-full'];
function setPanel(open:boolean) {
  if(open&&(inList()||!page.dataset.drawer))setSheet(inList()?'full':'peek');
  for(const name of closedPanel)panel.classList.toggle(name,!open);
  if(open)page.dataset.drawer=kind;else delete page.dataset.drawer;
  renderList();
}
// Credit each provider once, in the order its sections appear.
function showThanks(){
  const credits=$('site-thanks');
  const providers=Array.from(panel.querySelectorAll<HTMLElement>('[data-provider]:not([hidden])'),el=>el.dataset.provider);
  for(const block of credits.querySelectorAll<HTMLElement>('[data-source]')){
    const order=providers.indexOf(block.dataset.source);
    block.hidden=order===-1;
    block.style.order=String(order);
  }
  credits.hidden=!providers.some(Boolean);
}
// returnFocus: when closed from the keyboard, put focus back on the marker.
function closePanel(returnFocus=false) {
  const station=selected?.id,marker=openMarker;
  // Nothing open (also at start-up, before the panel's state below exists).
  if(!station&&!marker)return;
  // In the phone list, focus goes back to the open row instead of its marker.
  const row=!wide.matches&&mode==='list'?listItems.querySelector<HTMLElement>('[aria-current="true"]')?.dataset.id:undefined;
  clearOpen();
  setPanel(false);
  if(station)window.history.replaceState(null,'',location.pathname+location.search);
  if(returnFocus)(row?listItems.querySelector<HTMLElement>(`[data-id="${CSS.escape(row)}"]`):station?markers.get(station)?.element:marker&&markerButton(marker))?.focus({preventScroll:true});
}
// ---- Phone sheet ----
// From the map it opens at peek height, from the list at full height (it has no peek there: half a sheet over the
// list looks like two lists). The handle switches peek and full; on the top bar a drag up goes full, a drag down
// goes back to peek, or closes the sheet from peek or over the list (it follows the finger down).
const handle=$('site-handle'),bar=$('site-bar');
const inList=()=>!wide.matches&&mode==='list';
function shrink() {if(panel.dataset.sheet==='full'&&!inList())setSheet('peek');else closePanel();}
function setSheet(state:'peek'|'full') {
  panel.dataset.sheet=state;
  handle.setAttribute('aria-expanded',String(state==='full'));handle.setAttribute('aria-label',state==='full'?'Pomanjšaj':'Razširi');
}
handle.addEventListener('click',()=>panel.dataset.sheet==='full'?shrink():setSheet('full'));
let dragStart:number|null=null;
bar.addEventListener('touchstart',event=>{
  const onButton=(event.target as Element).closest('button:not(#site-handle)');
  dragStart=wide.matches||onButton?null:event.touches[0].clientY;
},{passive:true});
bar.addEventListener('touchmove',event=>{
  if(dragStart===null)return;
  const dy=event.touches[0].clientY-dragStart;
  panel.style.transition='none';panel.style.transform=dy>0?`translateY(${dy}px)`:'';
},{passive:true});
bar.addEventListener('touchend',event=>{
  if(dragStart===null)return;
  const dy=event.changedTouches[0].clientY-dragStart;
  dragStart=null;panel.style.transition='';panel.style.transform='';
  if(dy<-40)setSheet('full');
  else if(dy>40)shrink();
});
// detail is 0 when the button is activated from the keyboard.
$('site-close').addEventListener('click',event=>closePanel(event.detail===0));
// Clicking or tapping empty map closes the panel (not a marker; drags are not clicks).
// A click on a rated avalanche region opens that region instead.
map.root.addEventListener('click',event=>{
  if($<HTMLDialogElement>('area-dialog').open||(event.target as Element).closest('.map-marker'))return;
  const region=page.dataset.drawer?null:avalancheRegions.get((event.target as SVGElement).dataset.region??'');
  if(region)markerButton(region).click();else closePanel();
});
addEventListener('keydown',event=>{if(event.key==='Escape'&&!document.querySelector('#site-menu:popover-open, #area-dialog[open]'))closePanel(true);});
// ---- List ----
// The list includes every marker in the viewport, including collapsed symbols.
const listItems=$('list-items');
// Phones switch between map and list; desktop stays in map mode with the list always open.
let mode:'map'|'list'=!wide.matches&&page.dataset.mode==='list'?'list':'map';
type ListRow=Row&{id:string;marker:Marker;current:boolean;at:Position;extras:Item[];primary?:Row;wind?:number;windArrow?:string};
let locations:ListRow[]=[];
const isSnow=(row:Row)=>row.group==='Snežna odeja',isRegion=(row:Row)=>row.group==='Nevarnost plazov';
// The snow, camera and avalanche rows at a location (its wind is on the location itself).
const sensorsOf=(row:ListRow):Row[]=>[...(row.primary?[row.primary]:[]),...row.extras.map(item=>item.row)];
const altitude=({elevation}:{elevation?:number})=>elevation===undefined?'':` · ${elevation} m`;

// Group the map only. Keep the individual locations for search, crop and list.
// Always measure from a fixed anchor so a chain of cameras cannot span a valley.
const groups=new Map<ListRow,ListRow[]>();
function groupLocations(){
  groups.clear();
  const priority=(r:ListRow)=>r.windArrow?(r.fade?2:0):r.group==='Snežna odeja'?1:3;
  const anchors:ListRow[]=[];
  for(const row of [...locations].sort((a,b)=>priority(a)-priority(b))){
    if(row.group==='Nevarnost plazov')continue;
    let nearest:ListRow|undefined,limit=1000;
    if(view.zoom<12)for(const anchor of anchors){
      const distance=meters(row.at,anchor.at);
      if(distance<=limit){limit=distance;nearest=anchor;}
    }
    if(!nearest){anchors.push(row);continue;}
    const group=groups.get(nearest)??[nearest];
    group.push(row);
    groups.set(nearest,group);
    groups.set(row,group);
  }
}
function syncLocations(){
  const now=Date.now();
  locations=stations.filter(s=>markers.has(s.id)).map(s=>{
    const {stale,label}=freshness(s,now),marker=markers.get(s.id)!;
    const windArrow=`<svg viewBox="-18 -18 36 36" width="21" height="21" class="overflow-visible shrink-0 ${stale?'opacity-50':''}" aria-hidden="true">${arrowShape(degrees[s.direction],windColor(s.avg),windColor(s.gust??s.avg))}</svg>`;
    return {id:s.id,elevation:s.elevation,windArrow,marker,current:selected?.id===s.id,at:marker.at,extras:[],wind:s.avg??undefined,temperature:s.temperature,group:s.region,title:s.name,
      sub:[degrees[s.direction]===undefined?'':s.direction,label==='Zastarelo'?date(s.observedAt!):label].filter(Boolean).join(' · '),fade:stale,
      icon:`<svg viewBox="-18 -18 36 36" width="26" height="26" class="overflow-visible" aria-hidden="true">${arrowShape(degrees[s.direction],windColor(s.avg),windColor(s.gust??s.avg))}</svg>`,
      value:`${speed(s.avg)}<span class="font-normal text-zinc-500">${s.gust===null?'':' / '+speed(s.gust)} m/s</span>`};
  });
  const point=(marker:Marker)=>marker.at.join(',');
  const winds=locations.slice();
  const sites=new Map(locations.map(row=>[point(row.marker),row]));
  // Process snow before cameras even when the camera feed loads first.
  const snowFirst=[...observations.concat(avalancheItems).entries()].sort(([,a],[,b])=>Number(b.row.group==='Snežna odeja')-Number(a.row.group==='Snežna odeja'));
  for(const [i,item] of snowFirst){
    const {marker,row}=item,key=point(marker);
    if(missingCameras.has(marker))continue;
    const region=row.group==='Nevarnost plazov';
    let site=region?undefined:sites.get(key);
    if(!site&&!region){
      const at=marker.at;
      // Prefer a named station even when its sensors have different coordinates.
      const snow=row.group==='Snežna odeja';
      site=(snow?winds:locations).find(s=>(s.windArrow||s.group==='Snežna odeja')&&s.title===row.title&&meters(at,s.at)<=1000);
      if(!site&&!snow){
        // Camera names and coordinates vary across providers.
        let nearestMeters=100;
        for(const station of locations){
          if(!station.windArrow&&station.group!=='Snežna odeja')continue;
          const distance=meters(at,station.marker.at);
          if(distance<=nearestMeters){site=station;nearestMeters=distance;}
        }
      }
    }
    marker.element.hidden=!!site;
    if(site)site.extras.push(item);
    else{
      const entry={...row,primary:row,marker,id:'sensor-'+i,current:marker===openMarker,at:marker.at,extras:[]};
      locations.push(entry);
      if(!region)sites.set(key,entry);
    }
  }
  groupLocations();
  for(const row of locations){
    const el=row.marker.element;
    el.querySelector('[data-extra]')?.remove();
    el.querySelector('[data-station-card]')?.remove();
    const group=groups.get(row)??[row];
    el.hidden=group[0]!==row;
    if(el.hidden){
      const small=labels.get(row.id);
      if(small)small.element.hidden=true;
      continue;
    }
    const sensors=group.flatMap(sensorsOf);
    const wind=group.find(r=>r.windArrow);
    const snow=sensors.find(isSnow);
    const camera=sensors.find(sensor=>!isSnow(sensor)&&!isRegion(sensor));
    const mixed=Number(!!wind)+Number(!!snow)+Number(!!camera)>1;
    // Zoomed out, a station with both shows its snow first, then its current wind.
    const compact=view.zoom<9;
    if(compact?snow&&wind:mixed){
      const card=document.createElement('span');
      card.dataset.stationCard='';
      card.setAttribute('aria-hidden','true');
      card.className='absolute top-1/2 left-1/2 z-10 flex w-max -translate-1/2 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-lg bg-white px-2 py-1.5 text-left text-sm leading-5 text-zinc-950 shadow-[0_1px_5px_rgb(0_0_0/0.12)]';
      const snowLine=snow?`<span class="flex items-center gap-1 tabular-nums ${snow.fade?'opacity-60':''}">${snow.icon}<b>${snow.value}</b></span>`:'';
      const cameraIcon=camera?`<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">${cameraPath}</svg>`:'';
      const warning=wind?.fade||snow?.fade?'<span class="font-bold text-amber-800" title="Zastareli podatki">!</span>':'';
      card.innerHTML=compact?snowLine+(wind?.fade?'':wind?.windArrow??''):(wind?.windArrow??'')+snowLine+cameraIcon+warning;
      el.appendChild(card);
    }
    const extra=(snow&&snow!==row.primary?snow.icon+snow.value:'')+(camera&&camera!==row.primary?camera.icon:'');
    if(extra)el.insertAdjacentHTML('beforeend',`<span data-extra class="pointer-events-none absolute left-full top-0 flex w-max items-center whitespace-nowrap rounded-full bg-white/90 text-xs">${extra}</span>`);
  }
  // A camera or snow marker can be opened before its station's other feeds arrive.
  const owner=openMarker&&locations.find(row=>row.extras.some(item=>item.marker===openMarker));
  if(owner){openLocation(owner);return;}
  layoutMarkers();renderList();
  if(document.activeElement===search)renderResults();
}
function showCompanions(){
  const site=locations.find(r=>r.marker===openMarker||r.id===selected?.id);
  const snow=$('site-snow'),cameras=$('companions');
  snow.replaceChildren();
  const vogel=panel.querySelector<HTMLElement>('[data-provider=vogel]');
  if(vogel?.parentElement===cameras)cameras.replaceChildren(vogel);
  else cameras.replaceChildren();
  if(!site){showThanks();return;}
  if(site.title==='Vogel'&&!vogel){
    const cameraOnly=site.primary&&site.group!=='Snežna odeja';
    vogelCamera(cameraOnly?$('site-card'):cameras);
  }
  const items=new Map<Marker,Row>();
  // A map pin represents its whole group. Co-located wind instruments stay
  // together even when zoom or list mode separates their markers.
  const members=[site,...(groups.get(site)??[]).filter(row=>row!==site)];
  if(site.windArrow)for(const row of locations){
    if(row.windArrow&&!members.includes(row)&&meters(site.at,row.at)<=100)members.push(row);
  }
  // The station's own cameras come before other cameras on the same pin.
  for(const item of site.extras)items.set(item.marker,item.row);
  for(const item of observations)if(item.row.station===site.title)items.set(item.marker,item.row);
  for(const member of members){
    if(member===site)continue;
    if(member.primary)items.set(member.marker,member.primary);
    for(const item of member.extras)items.set(item.marker,item.row);
  }
  for(const [marker,row] of items){
    actions.get(marker)?.(marker,row.group==='Snežna odeja'?snow:cameras);
  }
  showWinds(members);
  showThanks();
}
// Reserve symbol space first, then fit labels around the surviving symbols.
function layoutMarkers(){
  const boxes:{x:number;y:number;w:number;h:number}[]=[];
  function reserve(x:number,y:number,w:number,h:number){
    if(boxes.some(b=>x<b.x+b.w&&x+w>b.x&&y<b.y+b.h&&y+h>b.y))return false;
    boxes.push({x,y,w,h});return true;
  }
  const compact=view.zoom<9;
  function priority(row:ListRow){
    const members=groups.get(row)??[row];
    if(members.some(r=>r.marker===openMarker||r.id===selected?.id))return 6;
    if(row.group==='Nevarnost plazov')return 5;
    if(compact){
      // Zoomed out there is little room: snow (deepest first), wind, then cameras.
      const snow=members.flatMap(sensorsOf).filter(isSnow);
      const depths=snow.filter(s=>!s.fade).map(s=>s.snow??0);
      if(depths.length)return 4+Math.min(Math.max(...depths),999)/1000;
      if(members.some(r=>r.windArrow&&!r.fade))return 3;
      return snow.length?2:members.some(r=>r.windArrow)?1:0;
    }
    if(!row.windArrow&&row.group!=='Snežna odeja')return 0;
    if(row.extras.length||members.length>1)return 4;
    if(row.windArrow)return row.fade?1:3;
    return row.fade?1:2;
  }
  const symbols=locations.filter(row=>!row.marker.element.hidden).sort((a,b)=>priority(b)-priority(a)).map(row=>{
    const el=row.marker.element,small=labels.get(row.id)?.element;
    const card=el.querySelector<HTMLElement>('[data-station-card]');
    if(small)small.hidden=compact||!!card;
    if(card)card.hidden=false;
    const icon=el.firstElementChild as HTMLElement;
    const extra=el.querySelector<HTMLElement>('[data-extra]');
    return {el,small,card,...map.project(row.at),icon,extra};
  });
  // Batch measurements before changing visibility. Reserve combined cards before standalone
  // cameras, then try the compact symbol if there isn't room for the entire card.
  const sizes=symbols.map(({el,extra,card,small})=>({
    w:el.offsetWidth,h:el.offsetHeight,more:extra?.offsetWidth??0,
    cw:card?.offsetWidth??0,ch:card?.offsetHeight??0,
    sw:small?.offsetWidth??0,sh:small?.offsetHeight??0,
  }));
  const extras:(()=>void)[]=[];
  const pending:{label:HTMLElement;x:number;y:number;w:number;h:number}[]=[];
  for(const [i,{el,small,card,x,y,icon,extra}] of symbols.entries()){
    const {w,h,more,cw,ch,sw,sh}=sizes[i];
    const full=!!card&&reserve(x-cw/2-2,y-ch/2-1,cw+4,ch+2);
    const fits=full||reserve(x-w/2-1,y-h/2-1,w+2+(compact?0:more),h+2);
    if(card)card.hidden=!full;
    icon.style.opacity=full?'0':'';
    if(extra){
      extra.style.visibility=full||compact?'hidden':'';
      // Zoomed out, a station's camera icon only takes room left by the other symbols.
      if(compact&&fits&&!full)extras.push(()=>{if(reserve(x+w/2+1,y-h/2-1,more,h+2))extra.style.visibility='';});
    }
    el.style.visibility=fits?'':'hidden';
    if(small&&!card&&!compact){
      small.hidden=!fits;
      if(fits)pending.push({label:small,x:x-sw/2,y:y+h/2+2,w:sw,h:sh});
    }
  }
  for(const show of extras)show();
  for(const {label,x,y,w,h} of pending)label.hidden=!reserve(x-2,y-1,w+4,h+2);
  avoidStations(boxes);
}
map.on('zoomend',renderMarkers);
map.on('moveend',layoutMarkers);
let selection:Bounds|null=null;
const updateArea=areaSelection(map,
  bounds=>locations.filter(row=>bounds.contains(row.at)).length,
  bounds=>{
    closePanel();
    showSearch(false);
    if(!wide.matches)mode='list';
    showMode();
    selection=bounds;
    renderList();
    list.scrollTop=0;
    $('area-clear').focus({preventScroll:true});
  });
$('area-clear').addEventListener('click',()=>{
  selection=null;
  renderList();
  listItems.querySelector('button')?.focus({preventScroll:true});
});
function inView(at:Position) {
  if(selection)return selection.contains(at);
  const {x,y}=map.project(at),left=wide.matches?list.offsetWidth:0,right=map.root.clientWidth,top=header.offsetHeight,bottom=map.root.clientHeight;
  return x>=left&&x<=right&&y>=top&&y<=bottom;
}
// One list row per location. HTML: icon, value and more (the line under the value). kind: snow, wind, cameras,
// then avalanche regions; order: highest first within a kind.
interface Entry {row:ListRow;kind:number;icon:string;sub:string;value:string;more:string;order:number;fade?:boolean;camera:boolean}
const cameraMark=`<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" class="shrink-0 text-zinc-400" aria-hidden="true">${cameraPath}</svg><span class="sr-only">, kamera</span>`;
function listEntry(row:ListRow):Entry {
  const sensors=sensorsOf(row),snow=sensors.find(isSnow),cameras=sensors.filter(sensor=>!isSnow(sensor)&&!isRegion(sensor));
  // The list gives no time for the temperature, so only a current one is shown.
  const reading=[row.temperature,snow?.temperature].find(t=>t&&Date.now()-Date.parse(t.at)<=3600000);
  const temperature=reading?`<span>${celsius(reading.value)}</span>`:'',camera=cameras.length>0;
  // A wind station with fresh snow is listed with the snow, its current wind on the second line.
  if(snow&&(!snow.fade||!row.windArrow))return {row,kind:0,icon:snow.icon,sub:snow.sub,value:snow.value,
    more:temperature+(row.windArrow&&!row.fade?`<span class="flex items-center gap-1 [&_svg]:size-3.5">${row.icon}<span>${row.value}</span></span>`:''),
    order:snow.snow??-1,fade:snow.fade,camera};
  if(row.windArrow)return {row,kind:1,icon:row.icon,sub:row.sub,value:row.value,more:temperature,order:row.wind??-1,fade:row.fade,camera};
  const region=sensors.find(isRegion);
  if(region)return {row,kind:3,icon:region.icon,sub:region.sub,value:region.value,more:'',order:region.level??0,fade:region.fade,camera:false};
  return {row,kind:2,icon:row.icon,sub:[...new Set(cameras.map(camera=>camera.sub))].join(' · '),value:'',more:'',order:0,camera:false};
}
const entryHtml=({row,icon,sub,value,more,fade,camera}:Entry)=>`<li><button type="button" data-id="${escape(row.id)}" aria-current="${row.current}" class="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left hover:bg-zinc-50 aria-[current=true]:bg-brand/10">
      <span class="grid w-7 shrink-0 place-items-center ${fade?'opacity-50':''}">${icon}</span>
      <span class="min-w-0 flex-1"><span class="flex items-center gap-1.5"><span class="truncate font-medium">${escape(row.title)}</span>${camera?cameraMark:''}</span><span class="block truncate text-xs text-zinc-500">${escape(sub)}</span></span>
      <span class="shrink-0 text-right tabular-nums ${fade?'opacity-50':''}"><span class="block text-sm font-semibold">${value}</span>${more?`<span class="flex justify-end gap-2 text-xs text-zinc-600">${more}</span>`:''}</span></button></li>`;
function renderList() {
  const entries=locations.filter(row=>inView(row.at)).map(listEntry);
  for(const {row} of entries)row.current=row.id===selected?.id||row.marker===openMarker;
  const byName=(a:Entry,b:Entry)=>a.row.title.localeCompare(b.row.title,'sl');
  const fresh=entries.filter(entry=>!entry.fade).sort((a,b)=>a.kind-b.kind||b.order-a.order||byName(a,b)),old=entries.filter(entry=>entry.fade).sort(byName);
  updateArea();
  $('area-clear').hidden=!selection;
  // Rows are redrawn on every update; keep keyboard focus on the same row.
  const focused=listItems.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.id:undefined;
  $('list-fresh').innerHTML=fresh.map(entryHtml).join('')||`<li class="p-3 text-sm text-zinc-500">${old.length?'Ni svežih podatkov.':'Na tem območju ni postaj.'}</li>`;
  $('list-old').innerHTML=old.map(entryHtml).join('');
  $('list-stale').hidden=!old.length;$('stale-count').textContent=String(old.length);
  if(focused)listItems.querySelector<HTMLElement>(`[data-id="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
}
listItems.addEventListener('click',event=>{
  const id=(event.target as Element).closest<HTMLElement>('[data-id]')?.dataset.id;
  const row=locations.find(r=>r.id===id);
  if(row)openLocation(row);
});
function openLocation(row:ListRow){
  if(markers.has(row.id))openSite(row.id);else markerButton(row.marker).click();
}
const showMode=()=>{
  page.dataset.mode=mode;
  if(mode==='map')selection=null;
  renderList();
};
$('mode-toggle').addEventListener('click',()=>{mode=mode==='list'?'map':'list';showMode();});
wide.addEventListener('change',()=>{if(wide.matches&&mode==='list')mode='map';showMode();});
showMode();
map.on('moveend',renderList);

// ---- Site search ----
// Matches without diacritics, so "kriska" finds "Kriška gora".
const fold=(text:string)=>text.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('sl');
const search=$<HTMLInputElement>('site-search'),results=$('search-results');
let matches:ListRow[]=[],active=0;
function renderResults() {
  const query=fold(search.value.trim());
  const all=mode==='list'?locations.filter(row=>inView(row.at)):locations;
  matches=query?all.filter(row=>fold(`${row.title} ${row.group}`).includes(query)||row.extras.some(({row})=>fold(row.title).includes(query)))
    .sort((a,b)=>Number(!fold(a.title).startsWith(query))-Number(!fold(b.title).startsWith(query))||a.title.localeCompare(b.title,'sl')).slice(0,8):[];
  active=Math.min(active,Math.max(0,matches.length-1));
  results.hidden=!query;search.setAttribute('aria-expanded',String(Boolean(query)));
  // Everything measured at the location, unlike the list.
  const every=(row:ListRow)=>[row,...row.extras.map(item=>item.row)];
  results.innerHTML=matches.length?matches.map((row,i)=>`<li id="search-${i}" role="option" aria-selected="${i===active}" data-id="${escape(row.id)}" class="flex cursor-pointer items-center gap-2 px-3 py-2 ${i===active?'bg-zinc-100':''}">
    <span class="flex shrink-0 items-center">${every(row).map(({icon})=>icon).join('')}</span>
    <span class="min-w-0 flex-1 truncate">${escape(row.title)} <span class="text-xs text-zinc-500">${escape(row.group)}</span></span>
    <span class="shrink-0 text-xs text-zinc-500 tabular-nums">${every(row).map(({value})=>value).filter(Boolean).join('<br>')}</span></li>`).join('')
    :'<li class="px-3 py-2 text-zinc-500">Ni zadetkov.</li>';
  if(matches.length)search.setAttribute('aria-activedescendant',`search-${active}`);else search.removeAttribute('aria-activedescendant');
}
// The header's search button shows and hides the search box.
const searchToggle=$('search-toggle');
function showSearch(open:boolean) {
  $('map-page').toggleAttribute('data-search',open);searchToggle.setAttribute('aria-expanded',String(open));
  if(!open)return;
  search.focus();

}
searchToggle.addEventListener('click',()=>showSearch(!$('map-page').hasAttribute('data-search')));

async function pickRow(row:ListRow) {
  search.value='';search.blur();showSearch(false);
  openLocation(row);
  if(mode==='map')navigate(row.at);
}
search.addEventListener('input',()=>{active=0;renderResults();});
search.addEventListener('focus',renderResults);
search.addEventListener('blur',()=>{results.hidden=true;search.setAttribute('aria-expanded','false');});
search.addEventListener('keydown',event=>{
  if((event.key==='ArrowDown'||event.key==='ArrowUp')&&matches.length) {
    event.preventDefault();active=(active+(event.key==='ArrowDown'?1:-1)+matches.length)%matches.length;renderResults();
  } else if(event.key==='Enter'&&matches[active]) {event.preventDefault();void pickRow(matches[active]);}
  else if(event.key==='Escape'&&search.value) {event.stopPropagation();search.value='';renderResults();}
  else if(event.key==='Escape') {showSearch(false);searchToggle.focus();}
});
results.addEventListener('mousedown',event=>event.preventDefault()); // Keep focus so the click lands.
results.addEventListener('click',event=>{
  const id=(event.target as Element).closest<HTMLElement>('[data-id]')?.dataset.id;
  const row=matches.find(row=>row.id===id);
  if(row)void pickRow(row);
});

// ---- Links ----
// A site's link is its name without diacritics and without vetr's detail after " - " (/#sv-peter, /#gozd,
// /#potoska-gora). If two stations on the map share a name, the later one by source gets its source added
// (Stol in Kobarid: #stol-skytech).
const sourceOrder=['vetr','skytech','arso','luftar'];
const slugOf=(name:string)=>fold(name).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
function slugs():Map<string,string> {
  const taken=new Set<string>(),result=new Map<string,string>();
  const shown=stations.filter(s=>markers.has(s.id)).sort((a,b)=>sourceOrder.indexOf(a.source)-sourceOrder.indexOf(b.source)||a.id.localeCompare(b.id));
  for(const station of shown) {
    let slug=slugOf(station.name.split(' - ')[0]);
    if(taken.has(slug))slug=`${slug}-${station.source}`;
    taken.add(slug);result.set(station.id,slug);
  }
  return result;
}
// Opens the site named in the address, once the stations are known.
function openLinked():boolean {
  const slug=decodeURIComponent(location.hash.slice(1));
  if(!slug)return true;
  const id=[...slugs()].find(([,s])=>s===slug)?.[0];
  const station=stations.find(s=>s.id===id);
  if(station){showSearch(false);openSite(station.id);navigate([station.location![1],station.location![0]]);}
  return !!station;
}
let linkPending=true;
addEventListener('hashchange',()=>void openLinked());

async function update() {
  await refreshWind();
  stations=windFeed.stations;
  renderMarkers();
  // A shared link opens its site after the first load (once all four listings are in).
  if(linkPending&&stations.length){linkPending=false;openLinked();}
  if(selected)selected=stations.find(s=>s.id===selected!.id)??selected;
  if(windPanels.length){
    renderWindDetails();
    await Promise.all(windPanels.map(graph=>graph.refresh()));
  }
}
renderMarkers();
if(document.activeElement===search)renderResults();
void addObservations(loadCameras,'Kamere niso na voljo');
const refreshSnow=()=>void addObservations(snowItems,'Sneg ni na voljo');
refreshSnow();
addEventListener('online',refreshSnow);
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&Date.now()>=snowDue)refreshSnow();
});
startPolling(update,()=>{renderMarkers();renderWindDetails();});
