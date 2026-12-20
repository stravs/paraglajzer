import type { SnowStation, Source } from './sources.ts';

export type SnowDepths=Record<string,number>;
export type SnowLog=Record<string,SnowDepths>;
const calendar=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Ljubljana'});
export const snowDay=(time:number)=>calendar.format(time);

// Daily ARSO climate reports use fixed columns. Missing values are spaces,
// including in columns preceding Sneg, so splitting on whitespace loses data.
export interface SnowClimate {depths:SnowDepths; averages:Record<string,number>}
export function parseSnowHistory(body:string):SnowClimate{
  const lines=body.split(/\r?\n/);
  const column=lines.find(line=>line.includes('Datum')&&line.includes('Sneg'))?.indexOf('Sneg');
  if(column===undefined)throw new Error('Missing snow column');
  const depths:SnowDepths={},averages:Record<string,number>={};
  for(const line of lines){
    const date=line.match(/^\s*(\d{1,2})\.\s*(\d{1,2})\.(\d{4})\s/);
    const depth=line.slice(column,column+4).trim();
    if(!date)continue;
    const [,d,m,y]=date;
    const day=`${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')}`;
    if(/^\d+$/.test(depth))depths[day]=Number(depth);
    // Tpovp ends at column 17. Tpovp_ref next to it is the climate normal.
    const mean=line.slice(10,17).trim();
    if(/^-?\d+(?:\.\d+)?$/.test(mean))averages[day]=Number(mean);
  }
  if(!Object.keys(depths).length)throw new Error('Missing snow history');
  return {depths,averages};
}

// The archive uses shorter names than the live station table.
const aliases=new Map([
  // ARSO station record: https://meteo.arso.gov.si/uploads/probase/www/climate/text/sl/stations/godnje-tomaj.pdf
  ['Godnje','tomaj'],['Boršt Gorenja vas','borst'],['Letališče Edvarda Rusjana Maribor','letalisce-maribor'],
  ['Letališče Jožeta Pučnika Ljubljana','letalisce-ljubljana'],['Miklavž na Gorjancih','miklavz'],
  ['Murska Sobota','rakican'],['Tolmin - Volče','volce'],['Topol','topol-pri-medvodah'],
  ['Trije Kralji na Pohorju','sveti-trije-kralji'],['Trojane - Limovce','limovce'],
]);
export function snowArchive(name:string):Source|null{
  const slug=aliases.get(name)??name.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().replace(/[ -]+/g,'-');
  if(!/^[a-z-]+$/.test(slug))return null;
  return {url:`https://meteo.arso.gov.si/uploads/probase/www/climate/graph/sl/by_location/${slug}/last30days_${slug}.txt`,
    interval:10800,parse:parseSnowHistory};
}

export function snowDates(now:number){
  const today=Date.parse(snowDay(now));
  return Array.from({length:30},(_,i)=>new Date(today-(29-i)*86400000).toISOString().slice(0,10));
}

// Keep one reading per station and local day, including days before ARSO publishes its archive.
export function recordSnow(log:SnowLog,stations:SnowStation[],now:number){
  const dates=new Set(snowDates(now));
  for(const date of Object.keys(log))if(!dates.has(date))delete log[date];
  for(const {name,depth} of stations){
    if(!depth)continue;
    const date=snowDay(Date.parse(depth.at));
    if(dates.has(date))(log[date]??={})[name]=depth.value;
  }
  return log;
}
