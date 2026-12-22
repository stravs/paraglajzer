// The first view needs no detail tiles or interactive controls.
import { $,date,escape,freshness } from './weather';
import { firstView,project } from './relief';
import { windFeed,refreshWind } from './wind-feed';
import { arrowShape,degrees,speed } from './wind';
import { windColor } from './wind-charts';

const early=new AbortController();
const options={signal:early.signal};
const page=$('map-page'),markers=$('early-wind'),search=$<HTMLInputElement>('site-search');
const toggle=$<HTMLInputElement>('avalanche-toggle');
const fold=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
function render(){
  if(early.signal.aborted)return;
  firstView();
  const pins:string[]=[],rows:string[]=[];
  const occupied:{x:number;y:number}[]=[];
  const query=fold(search.value.trim());
  // Same order as the full list's wind stations: strongest wind first, stale stations last.
  const stations=windFeed.stations.slice().sort((a,b)=>
    Number(freshness(a).stale)-Number(freshness(b).stale)||(b.avg??-1)-(a.avg??-1)||a.name.localeCompare(b.name,'sl'));
  for(const s of stations){
    if(!s.location)continue;
    const {x,y}=project(s.location[1],s.location[0]);
    const visible=x>0&&x<innerWidth&&y>56&&y<innerHeight;
    const name=escape(s.name),id=escape(s.id);
    const arrow=`<svg width="26" height="26" viewBox="-18 -18 36 36" class="shrink-0">${arrowShape(degrees[s.direction],windColor(s.avg),windColor(s.gust??s.avg))}</svg>`;
    const reading=speed(s.avg)+(s.gust===null?'':' / '+speed(s.gust));
    const {stale,label}=freshness(s);
    if(visible&&!occupied.some(p=>Math.abs(p.x-x)<82&&Math.abs(p.y-y)<58)){
      occupied.push({x,y});
      pins.push(`<button data-wind="${id}" style="left:${x}px;top:${y}px" class="absolute flex -translate-x-1/2 -translate-y-3 flex-col items-center text-xs">
        ${arrow}<span class="max-w-28 truncate rounded-md bg-white/95 px-1.5 py-0.5 shadow-sm">${name}<br><b>${reading}</b>${stale?' · !':''}</span></button>`);
    }
    if(query?!fold(s.name).includes(query):!visible)continue;
    rows.push(`<li data-wind="${id}" class="flex items-center gap-2 border-b border-zinc-100 p-3">${arrow}
      <span class="min-w-0 flex-1">${name}<small class="block text-zinc-600">${s.observedAt?date(s.observedAt)+' · ':''}${label}</small></span>
      <b class="text-sm">${reading} m/s</b></li>`);
  }
  markers.innerHTML=pins.join('');
  $('list-fresh').innerHTML=rows.join('')||'<li class="p-3 text-zinc-600">Ni meritev.</li>';
}
function setMode(list:boolean){
  // On desktop the list is always open beside the map.
  page.dataset.mode=list&&innerWidth<768?'list':'map';
  if(!list){page.removeAttribute('data-search');search.value='';$('search-toggle').setAttribute('aria-expanded','false');}
  render();
}
$('mode-toggle').addEventListener('click',()=>setMode(page.dataset.mode!=='list'),options);
markers.addEventListener('click',event=>{
  const id=(event.target as Element).closest<HTMLElement>('[data-wind]')?.dataset.wind;
  if(!id)return;
  setMode(true);
  const row=$('list-items').querySelector<HTMLElement>(`[data-wind="${CSS.escape(id)}"]`);
  row?.classList.add('bg-brand/10');
  row?.scrollIntoView({block:'center'});
},options);
$('search-toggle').addEventListener('click',()=>{
  const open=!page.hasAttribute('data-search');
  setMode(open);
  if(open){page.setAttribute('data-search','');$('search-toggle').setAttribute('aria-expanded','true');search.focus();}
},options);
search.addEventListener('input',render,options);
addEventListener('resize',render,options);
toggle.disabled=true;
render();
const refresh=()=>refreshWind().then(render);
void refresh();
addEventListener('online',refresh,options);
const timer=setInterval(refresh,60000);
if(import.meta.env.PROD&&'serviceWorker' in navigator){
  const button=$<HTMLButtonElement>('save-map');
  void navigator.serviceWorker.ready.then(registration=>{
    button.hidden=false;
    button.onclick=()=>{
      button.disabled=true;
      button.textContent='Shranjujem …';
      registration.active?.postMessage('save-map');
    };
  });
  navigator.serviceWorker.addEventListener('message',event=>{
    const saved=event.data?.saved;
    if(typeof saved!=='number')return;
    button.disabled=saved>=0;
    button.textContent=saved<0?'Poskusi znova':saved===100?'Zemljevid shranjen':'Shranjujem · '+saved+' %';
  });
  void navigator.serviceWorker.register('/sw.js').catch(()=>{/* Storage may be disabled. */});
}
// Never wait for terrain, the map controls or the network before showing saved observations.
void import('./map').then(()=>{
  early.abort();
  clearInterval(timer);
  markers.remove();
  toggle.disabled=false;
  const connection=(navigator as Navigator & {connection?:{saveData?:boolean;effectiveType?:string}}).connection;
  if(import.meta.env.PROD&&'serviceWorker' in navigator&&navigator.onLine&&!connection?.saveData&&!connection?.effectiveType?.includes('2g')){
    void navigator.serviceWorker.ready.then(registration=>registration.active?.postMessage('prepare'));
  }
}).catch(error=>{
  console.error('Map startup failed',error);
  const retry=document.createElement('button');
  retry.type='button';
  retry.className='mx-auto min-h-11 rounded-lg bg-white px-3 text-sm font-medium text-brand shadow';
  retry.textContent='Samo veter · Znova naloži zemljevid';
  const reload=()=>location.reload();
  retry.onclick=reload;
  $('map-status').insertAdjacentElement('beforebegin',retry);
  if($('map-status').textContent==='Nalaganje…')$('map-status').textContent='';
  addEventListener('online',reload,{once:true});
  navigator.serviceWorker?.addEventListener('controllerchange',reload,{once:true});
});
