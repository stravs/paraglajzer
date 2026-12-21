import type { Reading, SnowStation, Source } from './sources.ts';
import { snowDates, snowDay, type SnowClimate, type TemperatureRanges } from './snow-history.ts';

const api='https://dataset.api.hub.geosphere.at/v1/station/historical/klima-v2-';
export const loiblName='Loibl Tunnel';
export interface LoiblReport {station:SnowStation;ranges:TemperatureRanges}

function series(body:string){
  const {timestamps,features}=JSON.parse(body);
  const props=features?.[0]?.properties;
  if(props?.station!==206||!Array.isArray(timestamps))throw new Error('Missing Loibl Tunnel observations');
  return {times:timestamps as string[],params:props.parameters as Record<string,{data:(number|null)[]}>};
}

export function parseLoibl(body:string,now:number):LoiblReport{
  const {times,params}=series(body);
  let depth:Reading|null=null,temperature:Reading|undefined;
  const today=snowDay(now),ranges:TemperatureRanges={};
  // GeoSphere returns ascending UTC samples, including nulls while readings are pending.
  times.forEach((at,i)=>{
    const time=Date.parse(at);
    if(!Number.isFinite(time)||time>now)return;
    const cm=params.sh.data[i],t=params.tl.data[i];
    if(cm!=null&&Number.isFinite(cm)&&cm>=0)depth={value:Math.round(cm),at};
    if(t==null||!Number.isFinite(t))return;
    temperature={value:t,at};
    if(snowDay(time)!==today)return;
    const day=ranges[today];
    ranges[today]={min:Math.min(day?.min??t,t),max:Math.max(day?.max??t,t),through:time};
  });
  if(!depth)throw new Error('Missing Loibl Tunnel snow depth');
  return {station:{name:loiblName,provider:'geosphere',location:[46.44389,14.24917],elevation:1097,depth,newSnow:null,temperature},ranges};
}

export function loiblObservations(now:number):Source{
  const iso=(ms:number)=>new Date(ms).toISOString().slice(0,16)+'Z';
  // Cover even a 25-hour local day and retain the last reading across midnight.
  return {url:api+'10min?station_ids=206&parameters=sh,tl&start='+iso(now-25*3600000)+'&end='+iso(now),
    interval:600,parse:body=>parseLoibl(body,now)};
}

export function parseLoiblArchive(body:string):SnowClimate{
  const {times,params}=series(body);
  const result:SnowClimate={depths:{},ranges:{}};
  times.forEach((at,i)=>{
    const day=at.slice(0,10),cm=params.sh.data[i],min=params.tlmin.data[i],max=params.tlmax.data[i];
    if(cm!=null&&Number.isFinite(cm)&&cm>=0)result.depths[day]=Math.round(cm);
    if(min!=null&&max!=null&&Number.isFinite(min)&&Number.isFinite(max))result.ranges[day]={min,max};
  });
  if(!Object.keys(result.depths).length)throw new Error('Missing Loibl Tunnel history');
  return result;
}

export function loiblArchive(now:number):Source{
  const dates=snowDates(now);
  return {url:api+'1d?station_ids=206&parameters=sh,tlmin,tlmax&start='+dates[0]+'&end='+dates.at(-1),
    interval:3600,parse:parseLoiblArchive};
}
