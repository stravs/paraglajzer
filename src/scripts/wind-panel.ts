import type { Station } from '../lib/sources';
import type { WindSample } from '../lib/history';
import type { WindRose } from '../lib/rose';
import { $,date,escape,freshness,source,sourceLabel,type Snapshot } from './weather';
import { degrees,arrowShape } from './wind';
import { windCharts,sampleReading } from './wind-charts';
import { windRose } from './rose';
import { temperatureValue } from './snow-chart';

// Each graph owns its history and cursor. Put the roses after all graphs so
// adjacent stations can be compared without scrolling past a rose.
export function windPanel(station:Station,index:number,multiple:boolean){
  const suffix=index?'-'+index:'';
  const section=document.createElement('section');
  section.dataset.provider=station.source;
  section.setAttribute('aria-label',station.name+' · '+sourceLabel[station.source]);
  section.className='pt-3 not-first:mt-4 not-first:border-t not-first:border-zinc-200';
  const showName=station.name.split(' - ')[0]!==$('site-name').textContent?.split(' - ')[0];
  section.innerHTML=`
    <header class="flex flex-wrap items-center justify-between gap-x-2">
      ${multiple||showName?`<h3 class="mb-1 text-sm font-semibold text-brand">${showName?escape(station.name)+' · ':''}${sourceLabel[station.source]}</h3>`:''}
      <p role="status" class="mb-1 text-xs text-amber-700 empty:hidden"></p>
    </header>
    <output id="site-reading${suffix}" for="site-charts${suffix}" class="mb-2 block text-sm tabular-nums min-[375px]:text-base"></output>
    <div id="site-charts${suffix}" tabindex="0" aria-label="Zgodovina vetra · ${escape(station.name)} · ${sourceLabel[station.source]}; s puščicama izberete meritev" class="touch-pan-y rounded outline-none focus-visible:ring-2 focus-visible:ring-brand"></div>
    <p id="wind-meta${suffix}" class="mt-2 text-xs text-zinc-500"></p>`;
  $('wind-graphs').appendChild(section);
  const reading=section.querySelector('output')!,charts=section.querySelector('div')!;
  const status=section.querySelector('p')!,meta=section.querySelector(':scope > p')!;
  const rose=document.createElement('section');
  if(station.source==='vetr'){
    rose.hidden=true;
    rose.className='mt-4 border-t border-zinc-200 pt-3';
    rose.setAttribute('aria-label','Vetrna roža · '+station.name);
    $('wind-roses').appendChild(rose);
  }
  let history:Snapshot<WindSample[]>|null=null,samples:WindSample[]=[],selectedTime:string|null=null;
  let error='',loading=true,shared=false,request=0;

  function render(){
    const latest=samples.at(-1);
    const stale=latest?freshness({...station,observedAt:latest.timestamp}).stale:freshness(station).stale;
    status.textContent=error||(stale?'Zastarele meritve':!latest&&!loading?'Ni meritev.':'');
    const found=selectedTime?samples.findIndex(s=>s.timestamp===selectedTime):-1;
    const i=found<0?samples.length-1:found;
    const sample=samples[i]??(station.observedAt?{timestamp:station.observedAt,avg:station.avg,gust:station.gust,direction:degrees[station.direction]??null}:null);
    reading.innerHTML=sample?sampleReading(sample):'';
    // Never present a live temperature as a historical observation.
    const temp=sample?.temperature!=null?{value:sample.temperature,at:sample.timestamp}
      :i===samples.length-1?station.temperature:undefined;
    if(!shared&&temp){
      const line=reading.lastElementChild??reading;
      line.classList.remove('block');
      line.classList.add('flex','items-center','justify-between','gap-1');
      line.insertAdjacentHTML('beforeend',temperatureValue(temp));
    }
    charts.innerHTML=latest?windCharts(samples,i,charts.clientWidth||400):loading?
      `<div class="flex h-[220px] items-center justify-center gap-2 text-sm text-zinc-500"><svg viewBox="-18 -18 36 36" width="28" height="28" class="animate-spin overflow-visible motion-reduce:animate-none" aria-hidden="true">${arrowShape(0,'#a1a1aa')}</svg>Nalaganje…</div>`:'';
  }
  function update(next:Station,hideTemp:boolean){
    station=next;
    shared=hideTemp;
    const {stale,label}=freshness(station);
    const temp=station.temperature;
    const extraTime=!shared&&temp&&Date.parse(temp.at)!==Date.parse(station.observedAt??'')?' · Temperatura '+date(temp.at):'';
    meta.innerHTML=`<a href="${escape(station.url)}" target="_blank" rel="noopener noreferrer" class="underline">${sourceLabel[station.source]}</a> · ${escape(station.region)}${station.elevation===undefined?'':' · '+station.elevation+' m'} · ${station.observedAt?date(station.observedAt):''} · <span class="${stale?'text-amber-700':''}">${escape(label)}</span>${extraTime}`;
    if(station.note)meta.insertAdjacentHTML('beforeend',`<span class="mt-1 block">${escape(station.note)}</span>`);
    render();
  }
  async function refresh(){
    const token=++request;
    const [kind,...rest]=station.id.split('-');
    if(kind==='vetr')void source<WindRose>('rose:vetr:'+rest.join('-')).then(({data})=>{
      if(!data||token!==request||!rose.isConnected)return;
      rose.innerHTML=windRose(data,station.roseImage);
      if(multiple)rose.querySelector('h3')!.textContent+=' · '+station.name;
      rose.hidden=false;
    }).catch(()=>{/* Keep the last rose when the provider is unavailable. */});
    try{
      const listing=await source<Station[]>(kind),newest=history?.data?.at(-1)?.timestamp;
      const behind=!!history&&!!listing.fetchedAt&&history.checkedAt<listing.fetchedAt&&Date.parse(station.observedAt??'')>Date.parse(newest??'');
      const result=await source<WindSample[]>(`history:${kind}:${rest.join('-')}`,behind);
      if(token!==request||!section.isConnected)return;
      history=result;
      const all=result.data??[],end=Date.parse(all.at(-1)?.timestamp??'');
      samples=all.filter(s=>Date.parse(s.timestamp)>=end-4*3600000);
      error=result.error?(samples.length?'Napaka vira · zadnje shranjene meritve.':'Zgodovina ni na voljo.'):'';
    }catch{
      if(token!==request||!section.isConnected)return;
      error=samples.length?'Vir ni dosegljiv · zadnje shranjene meritve.':'Zgodovina ni na voljo.';
    }
    loading=false;
    render();
  }
  function select(i:number){
    if(!samples[i]||samples[i].timestamp===selectedTime)return;
    selectedTime=samples[i].timestamp;
    render();
  }
  function point(event:MouseEvent){
    const svg=charts.querySelector<SVGSVGElement>('svg[data-chart]');
    if(!svg?.dataset.xs)return;
    const box=svg.getBoundingClientRect(),x=(event.clientX-box.left)*svg.viewBox.baseVal.width/box.width;
    const xs=svg.dataset.xs.split(',').map(Number);
    select(xs.reduce((best,value,i)=>Math.abs(value-x)<Math.abs(xs[best]-x)?i:best,0));
  }
  charts.addEventListener('pointermove',point);
  charts.addEventListener('click',point);
  charts.addEventListener('pointerleave',event=>{
    if(event.pointerType==='mouse'&&selectedTime!==null){selectedTime=null;render();}
  });
  charts.addEventListener('keydown',event=>{
    const current=selectedTime?samples.findIndex(s=>s.timestamp===selectedTime):samples.length-1;
    const next={ArrowLeft:current-1,ArrowRight:current+1,Home:0,End:samples.length-1}[event.key];
    if(next===undefined)return;
    event.preventDefault();
    select(next);
  });
  return {id:station.id,update,refresh,render};
}
