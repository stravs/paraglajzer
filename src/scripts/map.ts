import { AttributionControl,LngLatBounds,Map as MapLibre,Marker,NavigationControl,setWorkerUrl,type GeoJSONSourceSpecification,type LngLatLike,type StyleSpecification } from 'maplibre-gl';
import { LogoControl } from '@maptoolkit/maplibre-logo-control';
import '@maptoolkit/maplibre-logo-control/style.css';
// MapLibre finds its worker next to its own module, which Vite moves; point it at the real file.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import type { Station,SnowStation,Reading,RiverStation,WebcamFrame,Avalanche,AvalancheBulletin } from '../lib/sources';
import type { WindSample } from '../lib/history';
import { stationSpots } from '../lib/station-spots';
import { alpejadranCameras } from '../lib/alpejadran-cameras';
import { $,escape,date,freshness,read,save,source,sourceLabel,startPolling,type Snapshot } from './weather';
import { windCharts,sampleReading,windColor } from './wind-charts';
import { trailHours,type Trail } from '../lib/trail';
import { windRose } from './rose';
import { avalancheCard,avalancheProviders,dangerColors,dangerNames,levelBadge,legendRows,problemsLine,stale,staleColor,type AvalancheProvider } from './avalanche';
import type { WindRose } from '../lib/rose';

// Flat, north-up Maptoolkit map (hillshaded, with contours): no tilt or rotation, so arrows keep true
// compass angles.
setWorkerUrl(workerUrl);
// Maptoolkit layers left out for a cleaner flying map, by layer-id prefix: hiking routes, points of interest
// (generic, drinking water, climbing, huts), buildings, paths, minor roads, railways, ferries, road
// restrictions and walls, protected areas, province borders, rocks, land use and sea depth. Kept: terrain,
// contours, peaks, places, water, major roads, cable cars and country borders.
const hiddenMapLayers=['road_hiking','poi_generic','poi_drinking','poi_climbing','poi_hut','building_','road_path','road_minor',
  'road_rail','road_ferry','road_restriction','road_walls','border_protected','border_admin_province','nature_rocks','nature_landuse','water_bathymetry',
  // The three soft "ambient occlusion" shadings: each loads its own extra-large elevation tiles (about half of
  // all map bytes); the sharp hillshade on the same data stays.
  'relief_hillshade_ao'];
// A lighter style for a faster first load. A map tile is drawn only once all its fonts and images have arrived, so:
// - all labels use one font (Ysabeau Regular) instead of eleven (other Ysabeau cuts, Noto Sans); each font
//   costs ~160 KB for the Slovenian letters;
// - the "nature" texture sprite (~0.8 MB, faint forest and tidal-flat patterns) and its layers are left out, as is
//   the icon sprite that only hidden layers used;
// - sources no remaining layer uses are dropped, so their TileJSON isn't fetched;
// - the hillshade's elevation tiles are drawn at 1024 px, so one zoom level coarser tiles are fetched: a quarter
//   as many (about 0.9 MB instead of 3 MB zoomed in), and the shading looks the same.
const font='Ysabeau Regular';
function trimStyle(style:StyleSpecification):StyleSpecification {
  const layers=(JSON.parse(JSON.stringify(style.layers).replace(/"(?:Ysabeau|Noto Sans)[^"]*"/g,JSON.stringify(font))) as StyleSpecification['layers'])
    .filter(layer=>!hiddenMapLayers.some(prefix=>layer.id.startsWith(prefix))&&!JSON.stringify(layer).includes('"nature:'));
  const used=new Set(layers.map(layer=>'source' in layer?layer.source:undefined));
  return {...style,layers,
    sources:Object.fromEntries(Object.entries(style.sources).filter(([id])=>used.has(id))
      .map(([id,source])=>[id,id==='rgb-tiles'?{...source,tileSize:1024}:source])),
    sprite:Array.isArray(style.sprite)?style.sprite.filter(sprite=>sprite.id==='water'):style.sprite};
}
// Limit the map to Slovenia and nearby camera sites, including Osorščica in Croatia. The west edge leaves room
// for the desktop list column, which covers the map's left 320 px: without it the start view can't shift right
// of the list, and the west of Slovenia stays hidden under it.
const mapBounds:[[number,number],[number,number]]=[[11,44.5],[17.1,47.2]];
// The browser remembers the last map position and reopens there. Without one (first visit, storage
// blocked), desktop starts on all of Slovenia (all stations) and phones on the home sites
// Sv. Peter, Stol (Karavanke) and Gozd, with the search bar at the bottom.
const savedView=read<{center?:unknown;zoom?:unknown}|null>('mapView',null);
const hasSavedView=Array.isArray(savedView?.center)&&savedView.center.length===2&&savedView.center.every(Number.isFinite)&&Number.isFinite(savedView?.zoom);
const map=new MapLibre({
  container:'map',...(hasSavedView
    ?{center:savedView!.center as [number,number],zoom:savedView!.zoom as number}
    :matchMedia('(min-width: 768px)').matches
    ?{bounds:[[13.38,45.42],[16.6,46.88]],fitBoundsOptions:{padding:{top:110,bottom:40,left:360,right:60}}}
    :{bounds:[[14.17,46.34],[14.34,46.44]],fitBoundsOptions:{padding:{top:110,bottom:120,left:60,right:60}}}),maxPitch:0,dragRotate:false,touchPitch:false,attributionControl:false,
  // Maptoolkit "Hiking" (vector, hillshading, contours; free, no key), with the layers above left out (trimStyle).
  style:'https://styles.maptoolkit.org/hiking.json',
  maxBounds:mapBounds,
  transformStyle:(_previous,next)=>trimStyle(next),
});
map.touchZoomRotate.disableRotation();map.keyboard.disableRotation();
// Resolves once the style is in, so layers of our own (avalanche regions) can be added.
const mapLoaded=new Promise<void>(resolve=>map.once('load',()=>resolve()));
map.on('moveend',()=>{
  const {lng,lat}=map.getCenter();
  save('mapView',{center:[+lng.toFixed(5),+lat.toFixed(5)],zoom:+map.getZoom().toFixed(2)});
});
// Maptoolkit's terms require its logo and a fully visible credit on the map.
// Both at the top, just under the header (index.astro); the bottom has the buttons.
map.addControl(new LogoControl(),'top-left');
map.addControl(new AttributionControl({compact:false}),'top-right');
map.addControl(new NavigationControl({showCompass:false}),'bottom-right');

// Compass labels used by both vetr and Skytech tables; the wind comes from this direction.
const degrees:Record<string,number>={S:0,SV:45,V:90,JV:135,J:180,JZ:225,Z:270,SZ:315};
const speed=(n:number|null)=>n===null?'—':n.toFixed(1);
let stations:Station[]=[];
let selected:Station|null=null;
// Each station has two markers: the arrow (focusable, carries the title) and its number label. They are
// separate so every arrow can draw above every label, including neighbouring stations' labels.
const markers=new Map<string,Marker>(),labels=new Map<string,Marker>();

// A slim navigation-style arrow pointing where the wind blows (compass direction + 180°), in flying bands
// (green up to 4 m/s, yellow to 7, orange to 10, red above): the inner arrow shows the average, the outer one the
// gusts. A thin dark edge keeps every colour visible on light and green map areas. Its label is a white pill just below: average bold, gusts
// lighter. Arrows and labels keep one size at every zoom.
// Stale stations are half transparent (solid on hover); the selected one gets a green ring. Without a
// direction, a dot replaces the arrow.
// Drawn in three layers: the whole arrow in the `outer` (gusts) colour, a smaller inner arrow in the `inner`
// (average) colour, both with the same thin dark edge. A sharp, narrow dart with a deep notch.
const edge='rgb(0 0 0 / 0.55)',edgeWidth=1.25,innerScale=0.7;
function arrowShape(deg:number|undefined,inner:string,outer=inner) {
  const shape=(paint:string,scale=1)=>deg===undefined?`<circle r="${6*scale}" ${paint}/>`
    :`<path transform="rotate(${deg+180}) translate(0 2) scale(${scale}) translate(0 -2)" d="M0 -16 L8.5 13 L0 5 L-8.5 13 Z" stroke-linejoin="round" ${paint}/>`;
  // Outer: a dark stroke under a coloured one 2 × edgeWidth narrower leaves an edgeWidth dark rim outside.
  return shape(`fill="none" stroke="${edge}" stroke-width="${1.5+2*edgeWidth}"`)+shape(`fill="${outer}" stroke="${outer}" stroke-width="1.5"`)
    +shape(`fill="${inner}" stroke="${edge}" stroke-width="${(edgeWidth/innerScale).toFixed(2)}"`,innerScale);
}
function icon(station:Station) {
  const {stale}=freshness(station,viewTime??Date.now());
  const isSelected=selected?.id===station.id;
  const fill=windColor(station.avg),stroke=windColor(station.gust??station.avg);
  const deg=degrees[station.direction];
  const size=34;
  const shape=arrowShape(deg,fill,stroke);
  const fade=stale&&!isSelected?'opacity-50 hover:opacity-100':'';
  const arrow=`<svg viewBox="-18 -18 36 36" width="${size}" height="${size}" class="block overflow-visible drop-shadow-[0_1px_2px_rgb(0_0_0/0.35)] transition hover:scale-110 ${fade}">${shape}</svg>`;
  const text=`${speed(station.avg)}${station.gust===null?'':`<span class="font-normal text-zinc-500"> / ${speed(station.gust)}</span>`}`;
  const label=`<span class="block rounded-full bg-white/95 font-semibold tabular-nums text-zinc-900 shadow-sm transition ${fade} ${isSelected?'ring-2 ring-brand':'ring-1 ring-black/10'} px-1.5 text-[11px] leading-4">${text}</span>`;
  // The label hangs from the station point, 2 px below the arrow.
  return {arrow,label,labelTop:size/2+2};
}
function label(station:Station) {
  return `${station.name} · veter ${speed(station.avg)} m/s · sunki ${speed(station.gust)} m/s · ${station.direction} · ${freshness(station,viewTime??Date.now()).label}`;
}
// A Skytech station with the same site name as a nearby vetr station is not shown.
// vetr names add a detail after " - " ("Gozd - Testna"). The distance check keeps
// same-named but different sites, like Stol (Karavanke) and Stol (Kobarid).
const siteName=(station:Station)=>station.name.split(' - ')[0].trim().toLocaleLowerCase('sl');
function hasVetrTwin(station:Station) {
  if(station.source!=='skytech'||!station.location)return false;
  const [lat,lon]=station.location;
  return stations.some(other=>other.source==='vetr'&&other.location&&siteName(other)===siteName(station)&&Math.hypot(other.location[0]-lat,(other.location[1]-lon)*Math.cos(lat*Math.PI/180))*111<5);
}
// Until the first data arrives, grey arrows spin at the stations' usual spots (lib/station-spots.ts).
const placeholders=stationSpots.map(([lat,lon])=>{
  const element=document.createElement('div');
  element.className='pointer-events-none';element.setAttribute('aria-hidden','true');
  element.innerHTML=`<svg viewBox="-18 -18 36 36" width="46" height="46" class="block animate-spin overflow-visible drop-shadow-[0_1px_2px_rgb(0_0_0/0.35)] motion-reduce:animate-none">${arrowShape(0,'#a1a1aa')}</svg>`;
  return new Marker({element}).setLngLat([lon,lat]).addTo(map);
});
function renderMarkers() {
  const seen=new Map<string,number>();
  for(const station of stations) {
    if(!station.location||hasVetrTwin(station)){
      markers.get(station.id)?.remove();markers.delete(station.id);labels.get(station.id)?.remove();labels.delete(station.id);continue;
    }
    // Stations at the same spot sit side by side.
    const spot=station.location.map(n=>n.toFixed(2)).join();
    const offset=(seen.get(spot)??0)*40;seen.set(spot,offset/40+1);
    const at:[number,number]=[station.location[1],station.location[0]];
    let marker=markers.get(station.id),labelMarker=labels.get(station.id);
    if(!marker||!labelMarker) {
      const element=document.createElement('div'),labelElement=document.createElement('div');
      element.tabIndex=0;element.setAttribute('role','button');element.className='cursor-pointer';
      labelElement.className='cursor-pointer';labelElement.setAttribute('aria-hidden','true');
      for(const target of [element,labelElement])target.addEventListener('click',event=>{event.stopPropagation();openSite(station.id);});
      element.addEventListener('keydown',event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();openSite(station.id);}});
      marker=new Marker({element}).setLngLat(at).addTo(map);
      labelMarker=new Marker({element:labelElement,anchor:'top'}).setLngLat(at).addTo(map);
      markers.set(station.id,marker);labels.set(station.id,labelMarker);
    }
    const shown=atViewTime(station);
    const {arrow,label:text,labelTop}=icon(shown);
    const element=marker.setLngLat(at).setOffset([offset,0]).getElement();
    const labelElement=labelMarker.setLngLat(at).setOffset([offset,labelTop]).getElement();
    element.innerHTML=arrow;labelElement.innerHTML=text;
    // All arrows above all labels; within each, selected above fresh above stale, so live readings are
    // not hidden by dead stations.
    const rank=selected?.id===station.id?2:freshness(shown,viewTime??Date.now()).stale?0:1;
    element.style.zIndex=String(4+rank);labelElement.style.zIndex=String(1+rank);
    element.setAttribute('title',label(shown));element.setAttribute('aria-label',label(shown));
  }
  hideStations();renderList();
}

// ---- Time ----
// Shows the arrows at an earlier time, up to trailHours back, from the history the Worker keeps (lib/trail.ts).
// Each station shows its last reading at or before that time; none → a grey dot. The site panel stays current.
// The time buttons (index.astro) step 10 minutes later or earlier; between them the time shown.
let trail:Trail={},viewTime:number|null=null,minutes=0;
const later=$<HTMLButtonElement>('time-later'),earlier=$<HTMLButtonElement>('time-earlier'),step=10;
const clock=(ms:number)=>new Intl.DateTimeFormat('sl-SI',{timeZone:'Europe/Ljubljana',hour:'2-digit',minute:'2-digit'}).format(ms);
function atViewTime(station:Station):Station {
  if(viewTime===null)return station;
  const reading=(trail[station.id]??[]).findLast(reading=>Date.parse(reading.observedAt??'')<=viewTime!);
  return {...station,...reading??{observedAt:null,avg:null,gust:null,direction:'—'}};
}
// The buttons show once the history covers trailHours. After a deploy it starts empty and fills as
// readings come in; until then they stay hidden, so the range never starts with no data.
const historyFull=()=>Object.values(trail).some(readings=>Date.parse(readings[0].observedAt??'')<=Date.now()-trailHours*3600000);
async function loadTrail() {
  try {const result=await source<Trail>('trail');if(result.data)trail=result.data;}
  catch {/* Without history, past times show grey dots. */}
}
function setTime(next:number) {
  minutes=next;viewTime=minutes<0?Date.now()+minutes*60000:null;
  later.disabled=minutes>=0;earlier.disabled=minutes<=-trailHours*60;
  // The clock time; the title says how long ago: "pred 1 h 20 min".
  const hours=Math.floor(-minutes/60),rest=-minutes%60;
  const label=$('time-label');
  label.textContent=viewTime===null?'zdaj':clock(viewTime);
  label.title=viewTime===null?'zdaj':`pred ${[hours&&`${hours} h`,rest&&`${rest} min`].filter(Boolean).join(' ')}`;
  renderMarkers();
}
for(const [button,change] of [[later,step],[earlier,-step]] as const)button.addEventListener('click',async()=>{
  setTime(Math.min(0,Math.max(-trailHours*60,minutes+change)));
  await loadTrail();renderMarkers();
});

// ---- Layers: wind, webcams, snow ----
// The map has four layers: wind (default), webcams, snow and rivers; buttons pick the active one and the choice is
// remembered. Only the active layer is shown: with another one active, the wind markers and the time buttons hide.
// Webcam and snow markers are buttons like the station labels; tapping one opens it in the panel (see "Panel").
// Their data loads when the layer is first shown.
// - Webcams: ARSO images (public/webcams.json) load only when their card opens. Alpejadran cameras link out.
// - Snow: ARSO's 20 manned stations (Worker source 'snow'): snow depth and new snow as small bar charts.
// - Rivers: ARSO's gauges that measure flow (Worker source 'rivers'): the flow, with a dot for ARSO's rating.
type Layer='wind'|'cameras'|'snow'|'rivers';
interface Webcam {name:string;region:string;location:[number,number];page:string;images:{title:string;url:string;source:string}[]}
// Webcam marker: a round lens on a stand.
const cameraPath='<circle cx="12" cy="10" r="7"/><circle cx="12" cy="10" r="2.5"/><path d="M9 16.5 7 21h10l-2-4.5"/>';
let layer=read<Layer>('layer','wind'),openMarker:Marker|null=null;
// A row in the station list (see "List"): group heading, title, a small line under it, an icon and a value on the
// right (icon and value are HTML). Each extra layer's item is its marker with its row.
interface Row {group:string;title:string;sub:string;icon:string;value:string;fade?:boolean}
interface Item {marker:Marker;row:Row}
// The open marker gets a green ring, like a selected station's label.
const markerButton=(marker:Marker)=>marker.getElement().firstElementChild as HTMLButtonElement;
function ring(marker:Marker|null,on:boolean) {
  marker&&markerButton(marker).classList.toggle('ring-2',on);marker&&markerButton(marker).classList.toggle('ring-brand',on);
}
// A webcam or snow station in the panel: title, a small meta line (HTML) and a body (HTML).
function openCard(marker:Marker,title:string,meta:string,body:string,thanks:'arso'|'alpejadran'|null='arso') {
  clearOpen();
  openMarker=marker;ring(marker,true);
  $('site-name').textContent=title;$('site-meta').innerHTML=meta;
  $('site-card').innerHTML=body;
  showContent('card');
  showThanks(thanks);renderList();
  placePanel(marker.getLngLat());
  panel.focus({preventScroll:true});
}
// A marker whose look sits on a button inside it: the marker's own element is moved by the map (CSS
// transform). Above the wind markers (z-index 1–6), below the card.
function overlayMarker([lat,lon]:[number,number],className:string,html:string,name:string,onClick:(marker:Marker)=>void) {
  const element=document.createElement('div');element.style.zIndex='7';
  element.innerHTML=`<button type="button" class="cursor-pointer bg-white/95 shadow-sm ring-1 ring-black/10 transition hover:scale-110 ${className}">${html}</button>`;
  const button=element.firstElementChild as HTMLButtonElement;
  button.setAttribute('aria-label',name);button.title=name;
  const marker=new Marker({element}).setLngLat([lon,lat]);
  button.addEventListener('click',event=>{event.stopPropagation();onClick(marker);});
  return marker;
}
const arsoLink=(url:string)=>`<a href="${escape(url)}" target="_blank" rel="noopener noreferrer" class="underline">ARSO</a>`;
async function loadCameras() {
  const icon=`<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${cameraPath}</svg>`;
  const markerClass='grid size-7 place-items-center rounded-full';
  const rowIcon=(color:string)=>`<span class="${markerClass} ${color} ring-1 ring-black/10">${icon}</span>`;
  const seen=new Map<string,number>();
  const linked=alpejadranCameras.map((cam):Item=>{
    const elevation=`${cam.elevation} m`,name=`Spletna kamera: ${cam.name}`;
    const marker=overlayMarker(cam.location,`${markerClass} text-brand hover:text-brand-dark`,icon,name,marker=>{
      const url=`https://alpejadran.si/cam/${encodeURIComponent(cam.slug)}`,note=cam.approximate?' · približna lokacija':'';
      openCard(marker,cam.name,`${elevation} · Vir: Alpejadran${note}`,
        `<a href="${url}" target="_blank" rel="noopener noreferrer" class="my-3 inline-flex min-h-11 items-center rounded-lg bg-brand px-4 text-sm font-semibold text-white hover:bg-brand-dark">Poglej spletno kamero</a>`,'alpejadran');
    });
    // Keep individual buttons clickable when two views share the same mounting site.
    const spot=cam.location.join(),count=seen.get(spot)??0;
    if(count)marker.setOffset([32*count,0]);
    seen.set(spot,count+1);
    return {row:{group:'Alpejadran',title:cam.name,sub:'Zunanja povezava',value:elevation,icon:rowIcon('text-brand')},marker};
  });
  // The link-only cameras still work if the ARSO catalog cannot load.
  const data=await fetch('/webcams.json').then(response=>response.ok?response.json():null).catch(()=>null);
  const list=Array.isArray(data)?data as Webcam[]:[];
  return list.map((cam):Item=>({row:{group:cam.region,title:cam.name,sub:cam.images.map(image=>image.title).join(' · '),value:'',
    icon:rowIcon('text-zinc-700')},
  marker:overlayMarker(cam.location,`${markerClass} text-zinc-700 hover:text-black`,icon,`Spletna kamera: ${cam.name}`,marker=>{
    // Bust browser caches once a minute so a reopened card shows a fresh image.
    const minute=Math.floor(Date.now()/60000);
    const images=cam.images.map(image=>{
      const url=`${image.url}?t=${minute}`;
      return `<figure><a href="${escape(url)}" target="_blank" rel="noopener noreferrer" class="block"><img src="${escape(url)}" alt="${escape(`${cam.name} · ${image.title}`)}" loading="lazy" class="aspect-video w-full rounded bg-zinc-100 object-cover"></a>
        <figcaption class="mt-1 text-xs text-zinc-500">${escape(image.title)} · <span data-capture>Čas posnetka se nalaga …</span></figcaption></figure>`;
    }).join('');
    openCard(marker,cam.name,`${arsoLink(cam.page)} · ${escape(cam.region)} · spletna kamera`,`<div class="grid gap-3 py-3">${images}</div>`);
    const figures=Array.from($('site-card').querySelectorAll('figure'));
    figures.forEach((figure,i)=>{
      void source<Record<string,WebcamFrame>>(cam.images[i].source).then(({data})=>{
        if(!figure.isConnected)return;
        const frame=data?.[cam.images[i].url],caption=figure.querySelector<HTMLElement>('[data-capture]')!;
        if(!frame){caption.textContent='Čas posnetka ni na voljo';return;}
        // Preload before replacing the image and its timestamp together.
        const image=figure.querySelector('img')!,next=new Image();
        next.onload=()=>{
          if(!figure.isConnected)return;
          image.src=frame.url;figure.querySelector('a')!.href=frame.url;
          const time=document.createElement('time');time.dateTime=frame.at;time.textContent=date(frame.at);
          caption.replaceChildren(time);
        };
        next.onerror=()=>{caption.textContent='Čas posnetka ni na voljo';};
        next.src=frame.url;
      }).catch(()=>{figure.querySelector('[data-capture]')!.textContent='Čas posnetka ni na voljo';});
    });
  })})).concat(linked);
}
// Each station is a pill like the list row: a snowflake, the snow depth and, in blue, the new snow ("55 cm +15").
// Stations with all readings 0 or missing are left out. The panel has both readings with their times.
const snowBars=[
  {key:'newSnow',title:'Novi sneg',unit:'cm',color:'bg-sky-300'},
  {key:'depth',title:'Snežna odeja',unit:'cm',color:'bg-sky-600'},
] as const;
async function snowItems() {
  const {data}=await source<SnowStation[]>('snow');
  if(!data)throw new Error('Snow unavailable');
  const amount=(reading:Reading|null,unit:string)=>reading?`${reading.value} ${unit}${reading.hours?`/${reading.hours} h`:''}`:'—';
  const flake='<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="text-sky-600" aria-hidden="true"><path d="M2 12h20M12 2v20M20 16l-4-4 4-4M4 8l4 4-4 4M16 4l-4 4-4-4M8 20l4-4 4 4"/></svg>';
  return data.filter(station=>snowBars.some(bar=>station[bar.key]?.value)).map((station):Item=>{
    const {depth:d,newSnow:n}=station;
    const pill=`<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" class="shrink-0 text-sky-600" aria-hidden="true"><path d="M2 12h20M12 2v20M20 16l-4-4 4-4M4 8l4 4-4 4M16 4l-4 4-4-4M8 20l4-4 4 4"/></svg>`
      +(d?.value?`<span>${d.value}<span class="font-normal text-zinc-500"> cm</span></span>`:'')
      +(n?.value?`<span class="text-sky-600">+${n.value}${d?.value?'':'<span class="font-normal"> cm</span>'}</span>`:'');
    const name=`${station.name} · ${snowBars.map(bar=>`${bar.title.toLowerCase()} ${amount(station[bar.key],bar.unit)}`).join(' · ')}`;
    const {depth,newSnow}=station,at=depth?.at??newSnow?.at;
    const row={group:'Snežna odeja',title:station.name,sub:at?date(at):'',icon:flake,
      value:`${depth?.value?`${depth.value}<span class="font-normal text-zinc-500"> cm</span>`:''}${newSnow?.value?` <span class="text-sky-600">+${newSnow.value}</span>`:''}`};
    return {row,marker:overlayMarker(station.location,'flex items-center gap-1 rounded-full px-2 text-sm leading-6 font-semibold tabular-nums whitespace-nowrap text-zinc-900',pill,name,marker=>{
      const rows=snowBars.map(bar=>{
        const reading=station[bar.key];
        return `<tr><th class="py-1 pr-3 text-left font-normal text-zinc-500"><span class="mr-1.5 inline-block size-2.5 rounded-sm ${bar.color}"></span>${bar.title}</th>
          <td class="py-1 font-semibold tabular-nums">${amount(reading,bar.unit)}</td><td class="py-1 pl-3 text-right text-xs text-zinc-500">${reading?date(reading.at):''}</td></tr>`;
      }).join('');
      openCard(marker,station.name,`${arsoLink('https://meteo.arso.gov.si/met/sl/weather/observ/surface/snow/')} · sneg`,
        `<div class="py-1"><table class="w-full text-sm"><tbody class="[&>tr]:border-b [&>tr]:border-zinc-100 [&>tr:last-child]:border-0">${rows}</tbody></table></div>`);
    })};
  });
}
// ---- Avalanche danger (ARSO and the bordering services) ----
// On the Sneg layer with the snow stations: each region coloured by its danger level (the highest, when it
// differs by height or time of day; grey once its bulletin has expired), under the map's labels. Slovenian
// regions also get a badge with the level at their middle and a list row; the neighbouring services' regions on the
// Slovenian border (Karavanke, Koralpe, Julian Alps and prealps in Friuli) only the colour. Tapping any
// rated region, or a badge, opens its panel (avalanche.ts). Unrated regions get only a faint outline. Each
// service is a source of its own, so one that is down leaves the others. Outlines: public/avalanche-regions.json
// (scripts/avalanche-regions.mjs).
type Ring=[number,number][];
interface RegionFeature {type:'Feature';properties:{id:string;name:string;provider:AvalancheProvider};geometry:{type:'MultiPolygon';coordinates:Ring[][]}}
// The badge spot: the centroid of the region's largest ring ([lat, lon]).
function regionMiddle(geometry:RegionFeature['geometry']):[number,number] {
  let best:[number,number]=[0,0],bestArea=-1;
  for(const [ring] of geometry.coordinates){
    let area=0,x=0,y=0;
    ring.forEach(([x1,y1],i)=>{const [x2,y2]=ring[(i+1)%ring.length],cross=x1*y2-x2*y1;area+=cross;x+=(x1+x2)*cross;y+=(y1+y2)*cross;});
    if(Math.abs(area)>bestArea){bestArea=Math.abs(area);best=[y/(3*area),x/(3*area)];}
  }
  return best;
}
// Per rated region: its bulletin and how to open its panel (at a map point, for regions without a badge).
const avalancheRegions=new Map<string,{item?:Item;open:(at:LngLatLike)=>void}>();
async function loadAvalanche():Promise<Item[]> {
  const providers=Object.entries(avalancheProviders) as [AvalancheProvider,typeof avalancheProviders[AvalancheProvider]][];
  const [regions,...results]=await Promise.all([
    fetch('/avalanche-regions.json').then(r=>r.json() as Promise<{features:RegionFeature[]}>),
    ...providers.map(([,{key}])=>source<Avalanche>(key).then(({data})=>data,()=>null)),
  ]);
  if(results.every(data=>!data))throw new Error('Avalanche bulletins unavailable');
  // A region's bulletin comes from its own service (Carinthia's file also covers parts of Tyrol, for example).
  const byRegion=new Map<string,AvalancheBulletin>();
  providers.forEach(([provider],i)=>{for(const bulletin of results[i]?.bulletins??[])for(const id of bulletin.regions)if(id.startsWith(provider))byRegion.set(id,bulletin);});
  avalancheRegions.clear();
  const items:Item[]=[];
  for(const {properties:{id,name,provider},geometry} of regions.features){
    const bulletin=byRegion.get(id);
    if(!bulletin)continue;
    const {name:issuer,url,english}=avalancheProviders[provider],level=bulletin.level,isStale=stale(bulletin);
    const meta=`<a href="${url}" target="_blank" rel="noopener noreferrer" class="underline">${escape(issuer)}</a> · plazovi · ${isStale?'<span class="text-amber-700">zastarelo</span>':`velja do ${escape(date(bulletin.validUntil))}`}`;
    const show=(marker:Marker)=>openCard(marker,name,meta,avalancheCard(bulletin,english),provider==='SI'?'arso':null);
    const label=`Nevarnost plazov: ${name} · ${level} ${dangerNames[level].toLowerCase()}`;
    if(provider!=='SI'){
      // No badge: a marker that never goes on the map, at the tapped point, carries the panel.
      avalancheRegions.set(id,{open:at=>show(overlayMarker([0,0],'',levelBadge(level,isStale),label,show).setLngLat(at))});
      continue;
    }
    const marker=overlayMarker(regionMiddle(geometry),'grid place-items-center rounded-md p-0.5',levelBadge(level,isStale),label,show);
    const item={marker,row:{group:'Nevarnost plazov',title:name,sub:problemsLine(bulletin.problems)||'Brez posebnih problemov',fade:isStale,
      icon:levelBadge(level,isStale),value:`${level}<span class="font-normal text-zinc-500"> · ${dangerNames[level]}</span>`}};
    avalancheRegions.set(id,{item,open:()=>markerButton(marker).click()});
    items.push(item);
  }
  // The coloured regions, once the map style is in; drawn under the first label layer.
  await mapLoaded;
  const features=regions.features.map(feature=>{
    const bulletin=byRegion.get(feature.properties.id);
    return {...feature,properties:{...feature.properties,color:!bulletin?'':stale(bulletin)?staleColor:dangerColors[bulletin.level]}};
  });
  const below=map.getStyle().layers.find(layer=>layer.type==='symbol')?.id;
  const visibility=layer==='snow'?'visible':'none';
  if(!map.getSource('avalanche'))map.addSource('avalanche',{type:'geojson',data:{type:'FeatureCollection',features} as GeoJSONSourceSpecification['data']});
  map.addLayer({id:'avalanche-fill',type:'fill',source:'avalanche',filter:['!=',['get','color'],''],layout:{visibility},paint:{'fill-color':['get','color'],'fill-opacity':0.35}},below);
  map.addLayer({id:'avalanche-line',type:'line',source:'avalanche',layout:{visibility},paint:{'line-color':'#3f3f46','line-opacity':0.45,'line-width':1}},below);
  return items;
}
function showAvalanche(on:boolean) {
  for(const id of ['avalanche-fill','avalanche-line'])if(map.getLayer(id))map.setLayoutProperty(id,'visibility',on?'visible':'none');
  $('avalanche-legend').hidden=!on;
}
// The rated region under a map click, if any.
function avalancheAt(point:{x:number;y:number}) {
  if(layer!=='snow'||!map.getLayer('avalanche-fill'))return null;
  const id=map.queryRenderedFeatures([point.x,point.y],{layers:['avalanche-fill']})[0]?.properties?.id;
  return id?avalancheRegions.get(id)??null:null;
}
for(const [event,cursor] of [['mouseenter','pointer'],['mouseleave','']] as const)map.on(event,'avalanche-fill',()=>{map.getCanvas().style.cursor=cursor;});
$('avalanche-legend').insertAdjacentHTML('beforeend',legendRows());
// Snow stations and avalanche regions; the layer fails only when both do.
async function loadSnow():Promise<Item[]> {
  const [snow,avalanche]=await Promise.allSettled([snowItems(),loadAvalanche()]);
  if(snow.status==='rejected'&&avalanche.status==='rejected')throw snow.reason;
  return [...avalanche.status==='fulfilled'?avalanche.value:[],...snow.status==='fulfilled'?snow.value:[]];
}
// River flow in m³/s: small flows with more decimals. The dot: amber low, blue normal, dark blue high, red at or
// above ARSO's first flood warning level, grey unrated.
const flowText=(n:number)=>n<1?String(+n.toFixed(2)):n<10?n.toFixed(1):String(Math.round(n));
function flowColor({flow,rating,floodFlows}:RiverStation) {
  if(floodFlows.length&&flow>=floodFlows[0])return 'bg-red-600';
  return /mal/.test(rating)?'bg-amber-400':/velik|visok/.test(rating)?'bg-blue-800':rating?'bg-sky-500':'bg-zinc-400';
}
async function loadRivers() {
  const {data}=await source<RiverStation[]>('rivers');
  if(!data)throw new Error('Rivers unavailable');
  const unit=(value:number|null,text:string)=>value===null?'—':`${value} ${text}`;
  return data.map((station):Item=>{
    const color=flowColor(station),flow=`${flowText(station.flow)} m³/s`;
    const row={group:station.river,title:station.place,sub:station.rating||'ni ocene',icon:`<span class="size-3 rounded-full ${color}"></span>`,
      value:`${flowText(station.flow)}<span class="font-normal text-zinc-500"> m³/s</span>`};
    const label=`<span class="size-2 shrink-0 rounded-full ${color}"></span>${flowText(station.flow)}`;
    const name=`${station.river} · ${station.place} · pretok ${flow}${station.rating?` · ${station.rating}`:''}`;
    return {row,marker:overlayMarker(station.location,'flex items-center gap-1 rounded-full px-1.5 text-xs leading-5 font-semibold tabular-nums whitespace-nowrap text-zinc-900',label,name,marker=>{
      const row=(title:string,value:string,note='')=>`<tr><th class="py-1 pr-3 text-left font-normal text-zinc-500">${title}</th>
        <td class="py-1 font-semibold tabular-nums">${value}</td><td class="py-1 pl-3 text-right text-xs text-zinc-500">${escape(note)}</td></tr>`;
      openCard(marker,`${station.river} · ${station.place}`,`${arsoLink('https://www.arso.gov.si/vode/podatki/amp/')} · vodomerna postaja · ${station.observedAt?escape(date(station.observedAt)):''}`,
        `<div class="py-1"><table class="w-full text-sm"><tbody class="[&>tr]:border-b [&>tr]:border-zinc-100 [&>tr:last-child]:border-0">
          ${row('Pretok',`<span class="mr-1.5 inline-block size-2.5 rounded-full ${color}"></span>${flow}`,station.rating)}
          ${row('Vodostaj',unit(station.level,'cm'))}${row('Temperatura vode',unit(station.temperature,'°C'))}
          ${station.floodFlows.length?row('Opozorilni pretoki',`${station.floodFlows.map(flowText).join(' / ')} m³/s`,'1. / 2. / 3. stopnja'):''}</tbody></table></div>`);
    })};
  });
}
// Each extra layer's markers and list rows, loaded once on first show (task: null after a failed load).
const overlays:Record<Exclude<Layer,'wind'>,{load:()=>Promise<Item[]>;task?:Promise<Item[]>|null;items:Item[];error:string}>={
  cameras:{load:loadCameras,items:[],error:'Spletne kamere niso dosegljive'},
  snow:{load:loadSnow,items:[],error:'Podatki o snegu niso dosegljivi'},
  rivers:{load:loadRivers,items:[],error:'Pretoki rek niso dosegljivi'},
};
// Wind markers, and the spinning arrows while they load, show only on the wind layer.
function hideStations() {
  for(const marker of [...markers.values(),...labels.values(),...placeholders])marker.getElement().hidden=layer!=='wind';
}
async function showLayer() {
  const shown=layer;
  closePanel();hideStations();
  $('time').classList.toggle('hidden!',layer!=='wind');$('river-legend').hidden=layer!=='rivers';showAvalanche(layer==='snow');
  for(const [name,overlay] of Object.entries(overlays))if(name!==layer)for(const {marker} of overlay.items)marker.remove();
  if(layer==='wind')return;
  const overlay=overlays[layer];
  try {overlay.items=await (overlay.task??=overlay.load());}
  catch {overlay.task=null;$('map-status').textContent=overlay.error;renderList();return;}
  // Unless another layer was picked meanwhile.
  if(layer!==shown)return;
  for(const {marker} of overlay.items)marker.addTo(map);
  // None of them in view (the phone start view has no snow station): zoom out to show them all.
  const at=overlay.items.map(({marker})=>marker.getLngLat());
  if(at.length&&!at.some(inView)){
    const {left,right,top,bottom}=freeArea(),{clientWidth:width,clientHeight:height}=map.getContainer();
    map.fitBounds(at.reduce((box,point)=>box.extend(point),new LngLatBounds(at[0],at[0])),
      {padding:{left:left+40,right:width-right+40,top:top+40,bottom:height-bottom+80},maxZoom:11});
  }
  renderList();
}
// The layer bar at the bottom (index.astro): its buttons carry their layer in data-layer.
const buttons=[...document.querySelectorAll<HTMLButtonElement>('#layers [data-layer]')];
const mark=()=>buttons.forEach(button=>button.setAttribute('aria-pressed',String(button.dataset.layer===layer)));
mark();
// Resolves once the layer's markers are on the map.
function setLayer(next:Layer) {
  if(next===layer)return Promise.resolve();
  layer=next;save('layer',layer);
  if(layer!=='wind')setTime(0);
  mark();renderList();return showLayer();
}
for(const button of buttons)button.addEventListener('click',()=>void setLayer(button.dataset.layer as Layer));
const wide=matchMedia('(min-width: 768px)');
void showLayer();

// ---- Site panel ----
let history:Snapshot<WindSample[]>|null=null;
let historyRequest=0,historyLoading=false,historyError='',selectedTime:string|null=null;
function renderHeader() {
  if(!selected)return;
  const {stale,label}=freshness(selected);
  $('site-name').textContent=selected.name;
  $('site-meta').innerHTML=`<a href="${escape(selected.url)}" target="_blank" rel="noopener noreferrer" class="underline">${sourceLabel[selected.source]}</a> · ${escape(selected.region)} · ${selected.observedAt?escape(date(selected.observedAt)):''} · <span class="${stale?'text-amber-700':''}">${escape(label)}</span>`;
}
// The panel shows the last 4 hours of readings (before the newest one).
function recent():WindSample[] {
  const all=history?.data||[],newest=Date.parse(all.at(-1)?.timestamp??'');
  return all.filter(sample=>Date.parse(sample.timestamp)>=newest-4*3600000);
}
// While the history loads, placeholders the size of the reading (two lines) and the graph with its legend
// (220 px) keep the panel at its final height, with a spinning arrow as the loading sign.
const readingPlaceholder='<span class="block py-1"><span class="block h-4 w-64 max-w-full animate-pulse rounded bg-zinc-100"></span></span>'.repeat(2);
const chartsPlaceholder=`<div class="flex h-[220px] items-center justify-center gap-2 text-sm text-zinc-500"><svg viewBox="-18 -18 36 36" width="28" height="28" class="animate-spin overflow-visible motion-reduce:animate-none" aria-hidden="true">${arrowShape(0,'#a1a1aa')}</svg>Nalaganje…</div>`;
function renderHistory() {
  const samples=recent();
  const latest=samples.at(-1);
  // Same limit as the marker (freshness): ARSO 60 min, faster sources less.
  const stale=selected&&latest&&freshness({...selected,observedAt:latest.timestamp}).stale;
  const status=$('site-history-status');
  status.textContent=historyError||(stale?'Zastarele meritve':!samples.length&&!historyLoading?'Ni meritev.':'');
  status.className=`mb-2 text-xs empty:hidden ${historyError||stale?'text-amber-700':'text-zinc-500'}`;
  if(!samples.length){
    const loading=historyLoading&&!historyError;
    $('site-reading').innerHTML=loading?readingPlaceholder:'';$('site-charts').innerHTML=loading?chartsPlaceholder:'';
    return;
  }
  const found=selectedTime?samples.findIndex(sample=>sample.timestamp===selectedTime):-1;
  const index=found<0?samples.length-1:found;
  $('site-reading').innerHTML=sampleReading(samples[index]);
  $('site-charts').innerHTML=windCharts(samples,index,$('site-charts').clientWidth||400);
}
async function loadHistory() {
  if(!selected)return;
  const request=++historyRequest;
  const [kind,...rest]=selected.id.split('-');
  historyLoading=!history?.data;historyError='';renderHistory();
  try {
    // The station listing can hold a newer reading than the graph (they are checked on their own schedules):
    // then ask for the graph now, once per listing update.
    const listing=await source<Station[]>(kind),newest=history?.data?.at(-1)?.timestamp;
    const behind=!!history&&!!listing.fetchedAt&&history.checkedAt<listing.fetchedAt&&Date.parse(selected?.observedAt??'')>Date.parse(newest??'');
    const result=await source<WindSample[]>(`history:${kind}:${rest.join('-')}`,behind);
    if(request!==historyRequest)return;
    history=result;
    historyError=result.error?(result.data?.length?'Napaka vira · zadnje shranjene meritve.':'Zgodovina ni na voljo.'):'';
  } catch {
    if(request!==historyRequest)return;
    historyError=history?.data?'Vir ni dosegljiv · zadnje shranjene meritve.':'Zgodovina ni na voljo.';
  }
  historyLoading=false;renderHistory();
}

// vetr.si stations also show a wind rose of the last hour; others hide it. Kept while a reload fails.
let roseRequest=0;
async function loadRose() {
  const request=++roseRequest,station=selected;
  if(station?.source!=='vetr'){$('site-rose').hidden=true;return;}
  try {
    const result=await source<WindRose>(`rose:vetr:${station.id.slice(5)}`);
    if(request!==roseRequest)return;
    if(result.data){$('site-rose').innerHTML=windRose(result.data,station.roseImage);$('site-rose').hidden=false;}
  } catch {/* The rose is extra; the graph shows the wind. */}
}
function openSite(id:string) {
  const station=stations.find(s=>s.id===id);
  if(!station)return;
  if(selected?.id!==id){history=null;selectedTime=null;$('site-rose').hidden=true;}
  clearOpen();
  selected=station;
  showContent('wind');
  renderHeader();renderMarkers();
  placePanel([station.location![1],station.location![0]]);
  void loadHistory();void loadRose();
  showThanks(station.source);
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
  $('site-wind').hidden=kind!=='wind';$('site-card').hidden=kind!=='card';$('site-share').hidden=kind!=='wind';
  // Wind graphs need the width; a webcam or snow card is narrower (same widths as --drawer in index.astro).
  panel.classList.toggle('md:w-[560px]',kind==='wind');panel.classList.toggle('md:w-96',kind==='card');
}
// The part of the map not covered: below the header (phones: the layer tabs), right of the desktop list column and
// left of the open desktop drawer. The phone bottom sheet doesn't count: what was seen before the tap stays put.
const list=$('list'),header=document.querySelector('header')!;
function freeArea() {
  const {clientWidth:width,clientHeight:height}=map.getContainer();
  return wide.matches
    ?{left:list.offsetWidth,right:width-(page.dataset.drawer?panel.offsetWidth:0),top:header.offsetHeight,bottom:height}
    :{left:0,right:width,top:Math.max(header.offsetHeight,$('layers').getBoundingClientRect().bottom),bottom:height};
}
// The map stays while what was opened is in sight. Otherwise it moves there (zoomed in to at least 11), into the
// middle of the free part.
function placePanel(at:LngLatLike) {
  setPanel(true);
  const {left,right,top,bottom}=freeArea(),{x,y}=map.project(at),margin=30;
  if(x>=left+margin&&x<=right-margin&&y>=top+margin&&y<=bottom-margin)return;
  const {clientWidth:width,clientHeight:height}=map.getContainer();
  map.easeTo({center:at,zoom:Math.max(map.getZoom(),11),offset:[(left+right-width)/2,(top+bottom-height)/2]});
}
// What is open (station or card) is closed, but the panel stays: something else opens in it next.
function clearOpen() {
  if(selected){selected=null;++historyRequest;renderMarkers();showThanks(null);}
  ring(openMarker,false);openMarker=null;renderList();
}
// Open/close with a slide (up on phones, from the right on desktop) and fade. data-drawer moves the map controls.
const closedPanel=['invisible','opacity-0','max-md:translate-y-full','md:translate-x-full'];
function setPanel(open:boolean) {
  if(open&&!page.dataset.drawer)setSheet(inList()?'full':'peek');
  for(const name of closedPanel)panel.classList.toggle(name,!open);
  if(open)page.dataset.drawer=kind;else delete page.dataset.drawer;
  renderList(); // The desktop drawer covers part of the map.
}
// Under the readings, thanks to the station's data source (its block in #site-thanks).
function showThanks(source:Station['source']|'alpejadran'|null) {
  const thanks=$('site-thanks');thanks.hidden=source===null;
  for(const block of thanks.querySelectorAll<HTMLElement>('[data-source]'))block.hidden=block.dataset.source!==source;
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
  if(returnFocus)(row?listItems.querySelector<HTMLElement>(`[data-id="${CSS.escape(row)}"]`):station?markers.get(station)?.getElement():marker&&markerButton(marker))?.focus({preventScroll:true});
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
// On the Sneg layer a click on a rated avalanche region opens that region instead.
map.on('click',event=>{
  if((event.originalEvent.target as Element).closest('.maplibregl-marker'))return;
  const region=avalancheAt(event.point);
  if(region)region.open(event.lngLat);else closePanel();
});
addEventListener('keydown',event=>{if(event.key==='Escape')closePanel(true);});
// Reading under the pointer: the sample whose x position on the graph is nearest.
function sampleAt(clientX:number):number {
  const chart=document.querySelector<SVGSVGElement>('#site-charts svg[data-chart]');
  if(!chart?.dataset.xs)return -1;
  const box=chart.getBoundingClientRect(),scale=chart.viewBox.baseVal.width/box.width;
  const x=(clientX-box.left)*scale,xs=chart.dataset.xs.split(',').map(Number);
  return xs.reduce((best,value,i)=>Math.abs(value-x)<Math.abs(xs[best]-x)?i:best,0);
}
function showSample(index:number) {
  const sample=recent()[index];
  if(!sample||sample.timestamp===selectedTime)return;
  selectedTime=sample.timestamp;renderHistory();
}
// Mouse: hovering shows the reading there; leaving goes back to the latest. Touch: a tap or a sideways
// slide shows it (the graph takes sideways drags, `touch-action: pan-y`; vertical swipes still scroll).
$('site-charts').addEventListener('pointermove',event=>showSample(sampleAt(event.clientX)));
$('site-charts').addEventListener('pointerleave',event=>{if(event.pointerType==='mouse'&&selectedTime!==null){selectedTime=null;renderHistory();}});
$('site-charts').addEventListener('click',event=>showSample(sampleAt(event.clientX)));
$('site-charts').addEventListener('keydown',event=>{
  const samples=recent();
  if(!samples.length)return;
  const current=selectedTime?samples.findIndex(sample=>sample.timestamp===selectedTime):samples.length-1;
  const next={ArrowLeft:current-1,ArrowRight:current+1,Home:0,End:samples.length-1}[event.key];
  if(next===undefined)return;
  event.preventDefault();
  if(samples[next]){selectedTime=samples[next].timestamp;renderHistory();}
});
addEventListener('resize',()=>{if(selected)renderHistory();});

// ---- List ----
// The open layer's stations as a list, by group (wind: region, Gorenjska first; rivers: river), stale ones last: first
// those in view on the map, then, after a "Drugje" divider, the rest. Redrawn when the map moves. Wind rows are at the picked time like the arrows. Phones switch between map and list (#mode-toggle; the map stays under the
// list); desktop shows the list as a column left of the map (index.astro). A row opens what its marker opens.
const listItems=$('list-items');
let mode=read<'map'|'list'>('mode','map');
type ListRow=Row&{id:string;layer:Layer;current:boolean;at:LngLatLike};
function rows(of:Layer=layer):ListRow[] {
  if(of!=='wind')return overlays[of].items.map(({marker,row},i)=>({...row,id:`${of}-${i}`,layer:of,current:marker===openMarker,at:marker.getLngLat()}));
  const now=viewTime??Date.now();
  return stations.filter(s=>markers.has(s.id)).map(atViewTime).map(s=>{
    const {stale,label}=freshness(s,now);
    return {id:s.id,layer:'wind' as const,current:selected?.id===s.id,at:[s.location![1],s.location![0]] as [number,number],group:s.region,title:s.name,sub:`${sourceLabel[s.source]} · ${label}`,fade:stale,
      icon:`<svg viewBox="-18 -18 36 36" width="26" height="26" class="overflow-visible" aria-hidden="true">${arrowShape(degrees[s.direction],windColor(s.avg),windColor(s.gust??s.avg))}</svg>`,
      value:`${speed(s.avg)}<span class="font-normal text-zinc-500"> / ${speed(s.gust)} m/s</span>`};
  });
}
// In view: on the free part of the map (freeArea).
function inView(at:LngLatLike) {
  const {x,y}=map.project(at),{left,right,top,bottom}=freeArea();
  return x>=left&&x<=right&&y>=top&&y<=bottom;
}
function renderList() {
  const all=rows().sort((a,b)=>Number(!!a.fade)-Number(!!b.fade)||a.title.localeCompare(b.title,'sl'));
  const near=all.filter(row=>inView(row.at)),rest=all.filter(row=>!near.includes(row));
  const byGroup=(rows:ListRow[])=>[...new Set(rows.map(row=>row.group))]
    .sort((a,b)=>Number(b==='Gorenjska')-Number(a==='Gorenjska')||a.localeCompare(b,'sl'))
    .map(group=>[group,rows.filter(row=>row.group===group)] as [string,ListRow[]]);
  const section=([heading,rows]:[string,ListRow[]])=>`<li>${heading?`<h3 class="sticky top-0 z-10 border-b border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-500">${escape(heading)}</h3>`:''}<ul>${
    rows.map(row=>`<li><button type="button" data-id="${escape(row.id)}" aria-current="${row.current}" class="flex min-h-12 w-full items-center gap-3 px-3 py-1.5 text-left hover:bg-zinc-50 aria-[current=true]:bg-brand/10">
      <span class="grid size-7 shrink-0 place-items-center ${row.fade?'opacity-50':''}">${row.icon}</span>
      <span class="min-w-0 flex-1"><span class="block truncate font-medium">${escape(row.title)}</span><span class="block truncate text-xs text-zinc-500">${escape(row.sub)}</span></span>
      <span class="shrink-0 text-sm font-semibold tabular-nums ${row.fade?'opacity-50':''}">${row.value}</span></button></li>`).join('')}</ul></li>`;
  const divider=near.length&&rest.length?'<li data-divider class="border-y border-zinc-300 bg-zinc-200 px-3 py-1.5 text-xs font-semibold text-zinc-700">Drugje</li>':'';
  // Rows are redrawn on every update; keep keyboard focus on the same row.
  const focused=listItems.contains(document.activeElement)?(document.activeElement as HTMLElement).dataset.id:undefined;
  const empty=layer!=='wind'&&overlays[layer].task===null?overlays[layer].error:'Nalaganje…';
  listItems.innerHTML=all.length?byGroup(near).map(section).join('')+divider+byGroup(rest).map(section).join('')
    :`<li class="p-3 text-sm text-zinc-500">${empty}</li>`;
  if(focused)listItems.querySelector<HTMLElement>(`[data-id="${CSS.escape(focused)}"]`)?.focus({preventScroll:true});
}
listItems.addEventListener('click',event=>{
  const id=(event.target as Element).closest<HTMLElement>('[data-id]')?.dataset.id;
  if(id)openRow(id);
});
// Opens a row's site: a wind station, or what an extra layer's marker opens.
function openRow(id:string) {
  if(layer==='wind'){openSite(id);return;}
  const item=overlays[layer].items[Number(id.slice(layer.length+1))];
  if(item)markerButton(item.marker).click();
}
const showMode=()=>{page.dataset.mode=mode;};
$('mode-toggle').addEventListener('click',()=>{mode=mode==='list'?'map':'list';save('mode',mode);showMode();});
showMode();renderList();
map.on('moveend',renderList);

// ---- Site search ----
// Matches without diacritics, so "kriska" finds "Kriška gora".
const fold=(text:string)=>text.normalize('NFD').replace(/\p{M}/gu,'').toLocaleLowerCase('sl');
const search=$<HTMLInputElement>('site-search'),results=$('search-results');
let matches:ListRow[]=[],active=0;
function renderResults() {
  const query=fold(search.value.trim());
  // Every layer's rows, as in the list (wind: stations shown on the map).
  const all=(['wind',...Object.keys(overlays)] as Layer[]).flatMap(of=>rows(of));
  matches=query?all.filter(row=>fold(`${row.title} ${row.group}`).includes(query))
    .sort((a,b)=>Number(!fold(a.title).startsWith(query))-Number(!fold(b.title).startsWith(query))||a.title.localeCompare(b.title,'sl')).slice(0,8):[];
  active=Math.min(active,Math.max(0,matches.length-1));
  results.hidden=!query;search.setAttribute('aria-expanded',String(Boolean(query)));
  results.innerHTML=matches.length?matches.map((row,i)=>`<li id="search-${i}" role="option" aria-selected="${i===active}" data-id="${escape(row.id)}" class="flex cursor-pointer items-center gap-2 px-3 py-2 ${i===active?'bg-zinc-100':''}">
    <span class="grid size-7 shrink-0 place-items-center">${row.icon}</span>
    <span class="min-w-0 flex-1 truncate">${escape(row.title)} <span class="text-xs text-zinc-500">${escape(row.group)}</span></span>
    <span class="shrink-0 text-xs text-zinc-500 tabular-nums">${row.value}</span></li>`).join('')
    :'<li class="px-3 py-2 text-zinc-500">Ni zadetkov.</li>';
  if(matches.length)search.setAttribute('aria-activedescendant',`search-${active}`);else search.removeAttribute('aria-activedescendant');
}
// The header's search button shows and hides the search box.
const searchToggle=$('search-toggle');
function showSearch(open:boolean) {
  $('map-page').toggleAttribute('data-search',open);searchToggle.setAttribute('aria-expanded',String(open));
  if(!open)return;
  search.focus();
  // Load the other layers' sites so they can be found too.
  for(const overlay of Object.values(overlays))(overlay.task??=overlay.load()).then(items=>{
    overlay.items=items;if(document.activeElement===search)renderResults();
  },()=>{overlay.task=null;});
}
searchToggle.addEventListener('click',()=>showSearch(!$('map-page').hasAttribute('data-search')));
// A search result: switches to its layer, then opens it.
async function pickRow(row:ListRow) {
  search.value='';search.blur();showSearch(false);
  await setLayer(row.layer);openRow(row.id);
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
  if(station){showSearch(false);openSite(station.id);}
  return !!station;
}
let linkPending=true;
addEventListener('hashchange',()=>void openLinked());
$('site-share').addEventListener('click',async()=>{
  const url=location.href,title=selected?.name??'Agregator';
  try {
    if(navigator.share&&matchMedia('(pointer: coarse)').matches)await navigator.share({title,url});
    else {await navigator.clipboard.writeText(url);$('site-share-status').textContent='Povezava kopirana';$('site-share').title='Kopirano';setTimeout(()=>{$('site-share').title='Deli povezavo';$('site-share-status').textContent='';},2000);}
  } catch {/* Share menu closed, or no clipboard access. */}
});

async function update() {
  const errors:string[]=[];
  await Promise.all(['vetr','skytech','arso','luftar'].map(async key=>{
    try {
      const result=await source<Station[]>(key);
      if(result.data)stations=[...stations.filter(s=>s.source!==key),...result.data];
      if(result.error)errors.push(`${key}: napaka vira`);
    } catch {errors.push(`${key}: vir ni dosegljiv`);}
  }));
  $('map-status').textContent=errors.join(' · ');
  if($('time').hidden){await loadTrail();$('time').hidden=!historyFull();}
  else if(viewTime!==null)await loadTrail();
  for(const placeholder of placeholders.splice(0))placeholder.remove();
  renderMarkers();
  // A shared link opens its site after the first load (once all four listings are in).
  if(linkPending&&stations.length){linkPending=false;openLinked();}
  if(selected) {
    selected=stations.find(s=>s.id===selected!.id)??selected;
    renderHeader();
    await Promise.all([loadHistory(),loadRose()]);
  }
}
startPolling(update,()=>{renderMarkers();renderHeader();});
