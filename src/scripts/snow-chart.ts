import { snowDates,snowDay,type SnowDepths } from '../lib/snow-history';
import type { SnowStation } from '../lib/sources';
import { read,save,source } from './weather';

const shortDate=(day:string)=>day.slice(8)+'. '+day.slice(5,7)+'.';

export async function snowChart(target:HTMLElement,{name,depth}:SnowStation){
  const key='snow-history:'+name;
  const result=await source<SnowDepths>(key).catch(()=>null);
  const saved=read<SnowDepths>(key,{});
  const days=result?.error?{...saved,...result.data}:result?.data??saved;
  if(result?.data&&!result.error)save(key,result.data);
  const dates=snowDates(Date.now());
  const current=depth&&snowDay(Date.parse(depth.at));
  const values=dates.map(day=>current===day?depth?.value:days[day]);
  const index=values.findLastIndex(value=>value!==undefined);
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
    return `<span class="relative flex h-full flex-1 items-end px-px data-active:after:absolute data-active:after:inset-x-px data-active:after:-bottom-1.5 data-active:after:h-0.5 data-active:after:rounded-full data-active:after:bg-zinc-800">
      <span class="w-full rounded-t-[2px] bg-sky-600" style="height:${height}"></span></span>`;
  }).join('');
  target.innerHTML=`
    <div class="flex items-center justify-between gap-2"><h4 class="font-semibold text-zinc-900">Snežna odeja · 30 dni</h4>
      <output class="font-medium tabular-nums text-sky-800"></output></div>
    <div class="mt-4 ml-12">
      <div class="relative h-28 bg-linear-to-t from-sky-50 to-white">
        ${ticks}
        <div role="slider" tabindex="0" aria-label="Višina snežne odeje po dnevih" aria-valuemin="1" aria-valuemax="30"
          class="absolute inset-0 flex cursor-crosshair touch-pan-y select-none focus-visible:outline-brand">
          ${bars}
        </div>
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
    const label=shortDate(dates[selected])+' · '+(value===undefined?'Ni podatka':value+' cm');
    output.textContent=label;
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
