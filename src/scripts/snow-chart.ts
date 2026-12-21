import { snowDates,snowDay,type SnowDepths,type TemperatureRanges } from '../lib/snow-history';
import type { Reading,SnowStation } from '../lib/sources';
import { read,save,source,type Snapshot } from './weather';

const shortDate=(day:string)=>day.slice(8)+'. '+day.slice(5,7)+'.';

export const celsius=(value:number)=>value.toFixed(1).replace('.',',')+' °C';

export function temperatureValue(reading?:Reading){
  return `<span class="inline-flex items-center gap-1 whitespace-nowrap font-semibold tabular-nums" data-current-temp>
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" class="text-orange-600"><path d="M9 14V5a3 3 0 0 1 6 0v9a5 5 0 1 1-6 0Z"/><path d="M12 9v9"/><circle cx="12" cy="18" r="1" fill="currentColor"/></svg>
    <span class="sr-only">Temperatura </span>${reading?celsius(reading.value):'—'}</span>`;
}

function temperatureLines(values:TemperatureRanges[string][]){
  const samples=values.flatMap(day=>[day.min,day.max]).filter((t):t is number=>Number.isFinite(t));
  if(!samples.length)return '';
  const low=Math.min(0,...samples),high=Math.max(0,...samples);
  const step=[1,2,5,10,15,20].find(n=>Math.ceil(high/n)-Math.floor(low/n)<=4)??30;
  const bottom=Math.floor(low/step)*step;
  const top=low===high?step:Math.ceil(high/step)*step;
  const y=(t:number)=>100*(top-t)/(top-bottom);
  const ticks=Array.from({length:1+(top-bottom)/step},(_,i)=>{
    const t=bottom+i*step;
    return `<span class="absolute left-full ml-1.5 -translate-y-1/2 whitespace-nowrap text-[11px] tabular-nums ${t===0?'font-semibold text-zinc-700':'text-zinc-500'}" style="top:${y(t)}%">${t} °C</span>`;
  }).join('');
  // Centre on each day's bar. Start a new segment after a missing day.
  function line(key:'min'|'max',color:string){
    const path=values.map((day,i)=>{
      const t=day[key];
      if(t===undefined)return '';
      const command=values[i-1]?.[key]===undefined?'M':'L';
      return command+(10*i+5)+' '+y(t)+'l0 0';
    }).join('');
    const last=values.at(-1)?.[key];
    return `<path d="${path}" stroke="white" stroke-width="4" vector-effect="non-scaling-stroke"/>
      <path d="${path}" stroke="${color}" stroke-width="2.2" vector-effect="non-scaling-stroke"/>
      ${last===undefined?'':`<circle cx="295" cy="${y(last)}" r="3" fill="${color}" stroke="white"/>`}`;
  }
  return `<div class="pointer-events-none absolute inset-0" data-temperature>
    ${ticks}
    <svg class="h-full w-full overflow-visible" viewBox="0 0 300 100" preserveAspectRatio="none" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M0 ${y(0)}H300" stroke="#52525b" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
      ${line('min','#0891b2')}
      ${line('max','#dc2626')}
    </svg>
  </div>`;
}

export async function snowChart(target:HTMLElement,{name,depth}:SnowStation){
  const key='snow-history:'+name;
  const result:(Snapshot<SnowDepths>&{ranges?:TemperatureRanges})|null=await source<SnowDepths>(key).catch(()=>null);
  const tempKey='snow-ranges:'+name;
  const ranges=result?.ranges??read<TemperatureRanges>(tempKey,{});
  if(result?.ranges)save(tempKey,result.ranges);
  const saved=read<SnowDepths>(key,{});
  const days=result?.error?{...saved,...result.data}:result?.data??saved;
  if(result?.data&&!result.error)save(key,result.data);
  const dates=snowDates(Date.now());
  const current=depth&&snowDay(Date.parse(depth.at));
  const values=dates.map(day=>current===day?depth?.value:days[day]);
  const temperatures=dates.map(day=>ranges[day]??{});
  const line=temperatureLines(temperatures);
  const index=values.findLastIndex((value,i)=>value!==undefined||ranges[dates[i]]!==undefined);
  if(index<0){
    target.textContent='Zgodovina snežne odeje ni na voljo.';
    return;
  }
  const peak=Math.max(1,...values.map(value=>value??0));
  const step=[1,2,5,10,15,20,25,30,40,50,75,100,150,200].find(n=>n*4>=peak)??Math.ceil(peak/4);
  const intervals=Math.max(2,Math.ceil(peak/step));
  const max=step*intervals;
  const ticks=Array.from({length:intervals+1},(_,i)=>`
    <div class="absolute inset-x-0 border-t border-zinc-200" style="bottom:${100*i/intervals}%">
      <span class="absolute right-full mr-2 -translate-y-1/2 whitespace-nowrap text-[11px] tabular-nums">${i*step} cm</span>
    </div>`).join('');
  const bars=values.map(value=>{
    const height=value===undefined?'0':value===0?'2px':`max(3px, ${100*value/max}%)`;
    return `<span class="relative flex h-full flex-1 items-end px-px data-active:after:absolute data-active:after:inset-x-px data-active:after:-top-1.5 data-active:after:h-0.5 data-active:after:rounded-full data-active:after:bg-zinc-800">
      <span class="w-full rounded-t-[2px] bg-sky-600" style="height:${height}"></span></span>`;
  }).join('');
  target.innerHTML=`
    <div class="flex flex-wrap items-center justify-between gap-x-2"><h4 class="font-semibold text-zinc-900">Snežna odeja · 30 dni</h4>
      <output class="font-medium tabular-nums text-sky-800"></output></div>
    ${line?`<div class="mt-1 flex flex-wrap gap-x-4 text-xs font-medium tabular-nums">
      <span class="flex items-center gap-1.5 text-cyan-800"><span class="h-0.5 w-4 bg-cyan-600"></span>Min. <span data-min></span></span>
      <span class="flex items-center gap-1.5 text-red-700"><span class="h-0.5 w-4 bg-red-600"></span>Maks. <span data-max></span></span>
      <span class="text-zinc-500" data-through></span>
    </div>`:''}
    <div class="mt-4 ml-12 ${line?'mr-11':''}">
      <div class="relative h-28 bg-linear-to-t from-sky-50 to-white">
        ${ticks}
        <div role="slider" tabindex="0" aria-label="Višina snežne odeje po dnevih" aria-valuemin="1" aria-valuemax="30"
          class="absolute inset-0 flex cursor-crosshair touch-pan-y select-none focus-visible:outline-brand">
          ${bars}
        </div>
        ${line}
      </div>
      <div class="mt-2 flex justify-between text-xs tabular-nums">${[0,9,19,29].map(i=>`<span>${shortDate(dates[i])}</span>`).join('')}</div>
    </div>
    ${!result?.data||result.error?'<p class="mt-1 text-xs">Zadnje shranjene meritve</p>':''}`;
  const chart=target.querySelector<HTMLElement>('[role=slider]')!;
  const output=target.querySelector('output')!;
  let selected=index;
  function show(i:number){
    chart.children[selected].removeAttribute('data-active');
    selected=Math.max(0,Math.min(29,i));
    chart.children[selected].setAttribute('data-active','');
    const value=values[selected];
    let label=shortDate(dates[selected])+' · '+(value===undefined?'Ni podatka':value+' cm');
    output.textContent=label;
    if(line){
      const {min,max,through}=temperatures[selected];
      const cutoff=through?'do '+new Date(through).toLocaleTimeString('sl-SI',{timeZone:'Europe/Ljubljana',hour:'2-digit',minute:'2-digit'}):'';
      target.querySelector('[data-through]')!.textContent=cutoff;
      const low=min===undefined?'—':celsius(min),high=max===undefined?'—':celsius(max);
      target.querySelector('[data-min]')!.textContent=low;
      target.querySelector('[data-max]')!.textContent=high;
      label+=' · Min. '+low+' · Maks. '+high+(cutoff?' · '+cutoff:'');
    }
    chart.setAttribute('aria-valuenow',String(selected+1));
    chart.setAttribute('aria-valuetext',label);
  }
  function inspect(e:PointerEvent){
    const box=chart.getBoundingClientRect();
    show(Math.floor(30*(e.clientX-box.left)/box.width));
  }
  chart.addEventListener('pointerdown',e=>{chart.setPointerCapture(e.pointerId);inspect(e);});
  chart.addEventListener('pointermove',inspect);
  chart.addEventListener('keydown',e=>{
    const i={ArrowLeft:selected-1,ArrowRight:selected+1,ArrowDown:selected-1,ArrowUp:selected+1,Home:0,End:29}[e.key];
    if(i!==undefined){e.preventDefault();show(i);}
  });
  show(index);
}
