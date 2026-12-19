import type { Station } from '../lib/sources';
import { $,date,read,save,source } from './weather';

interface WindFeed { stations:Station[]; checked:number }
const empty={stations:[],checked:0};
const stored=read<WindFeed>('wind-v1',empty);
export const windFeed=Array.isArray(stored?.stations)&&Number.isFinite(stored.checked)?stored:empty;
function showSaved(){
  $('saved-status').textContent=(navigator.onLine?'':'Brez povezave · ')+
    (windFeed.stations.length?'Shranjene meritve · '+date(windFeed.checked):'Ni shranjenih meritev');
}
if(windFeed.stations.length||!navigator.onLine)showSaved();
addEventListener('offline',showSaved);

export async function refreshWind(){
  const keys=['vetr','skytech','arso','luftar'];
  const results=await Promise.all(keys.map(key=>source<Station[]>(key).catch(()=>null)));
  const errors:string[]=[];
  const stations:Station[]=[];
  let checked=Infinity;
  for(const [i,result] of results.entries()){
    const data=result?.data;
    if(!Array.isArray(data)||!data.length){
      errors.push(keys[i]);
      stations.push(...windFeed.stations.filter(s=>s.source===keys[i]));
      continue;
    }
    if(result?.error)errors.push(keys[i]);
    stations.push(...data);
    checked=Math.min(checked,result?.checkedAt??Date.now());
  }
  if(!Number.isFinite(checked)){
    showSaved();
    $('map-status').textContent=navigator.onLine?'Meritve niso dosegljive.':'';
    return;
  }
  windFeed.stations=stations;
  windFeed.checked=checked;
  save('wind-v1',windFeed);
  if(navigator.onLine)$('saved-status').textContent='';
  else showSaved();
  $('map-status').textContent=errors.length?'Manjkajo nove meritve · '+errors.join(', '):'';
}
