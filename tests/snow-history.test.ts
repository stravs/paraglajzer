import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recentTemperatures,parseSnowHistory,recordSnow,snowArchive,snowDates } from '../src/lib/snow-history.ts';

test('daily depth is the Sneg column, excluding precipitation, blanks and climate normals',()=>{
  const text=`  Datum     Tpovp  Tpovp_ref  Tmin  Tmin_ref  Tmaks  Tmaks_ref   Pad  Sneg   Sref  SOTr  SORf   Glob
 1.12.2026   -0.7             -2.5              1.6              0.0    58          8.0          2.19
16.12.2026    4.1     -6.2     1.2    -8.6      7.2     -3.6     0.0     0  138.3   7.0   3.4   1.83
17.12.2026    2.1     -6.3     0.5    -8.7      5.6     -3.6     0.0        140.7   1.9   3.4   1.26
18.12.2026   -3.4     -6.3    -4.3    -8.7      0.9     -3.7     0.8   151  143.0   0.0   3.4   0.29`;
  assert.deepEqual(parseSnowHistory(text),{
    depths:{'2026-12-01':58,'2026-12-16':0,'2026-12-18':151},
    ranges:{'2026-12-01':{min:-2.5,max:1.6},'2026-12-16':{min:1.2,max:7.2},
      '2026-12-17':{min:0.5,max:5.6},'2026-12-18':{min:-4.3,max:0.9}},
  });
  assert.throws(()=>parseSnowHistory('<html>Unavailable</html>'));
});
test('archive resolves ARSO station names including Tomaj–Godnje',()=>{
  assert.match(snowArchive('Kanin')!.url,/kanin\/last30days_kanin.txt$/);
  assert.match(snowArchive('Bohinjska Češnjica')!.url,/last30days_bohinjska-cesnjica.txt$/);
  assert.match(snowArchive('Trije Kralji na Pohorju')!.url,/last30days_sveti-trije-kralji.txt$/);
  assert.match(snowArchive('Godnje')!.url,/last30days_tomaj.txt$/);
  assert.equal(snowArchive('../kanin'),null);
});
test('local snow log keeps 30 calendar days across DST, preserves zero and drops stale values',()=>{
  const now=Date.parse('2026-03-29T22:30Z');
  const dates=snowDates(now);
  assert.equal(dates.length,30);
  assert.equal(dates[0],'2026-03-01');
  assert.equal(dates.at(-1),'2026-03-30');
  const station={name:'Godnje',location:[45,14] as [number,number],newSnow:null};
  const data=recordSnow({'2026-02-28':{Godnje:3},'2026-03-01':{Godnje:1}},[
    {...station,depth:{at:'2026-03-29T22:10Z',value:0}},{...station,depth:null},
  ],now);
  assert.deepEqual(data,{'2026-03-01':{Godnje:1},'2026-03-30':{Godnje:0}});
});

test('recent temperatures use Ljubljana midnight, valid readings through now and the requested station',()=>{
  const now=Date.parse('2026-07-14T01:00Z');
  const timeline=[
    {valid:'2026-07-13T21:59Z',t:'-10'},
    {valid:'2026-07-14T00:40Z',t:'0'},
    {valid:'2026-07-13T22:00Z',t:'-2.4'},
    {valid:'2026-07-14T00:50Z',t:''},
    {valid:'2026-07-14T01:10Z',t:'10'},
  ];
  const days=[
    {date:'2026-07-14',timeline},
    {date:'2026-07-13',timeline:[{valid:'2026-07-13T21:50Z',t:'0'},{valid:'2026-07-13T10:00Z',t:3.2}]},
    {date:'2026-07-12',timeline:[{valid:'2026-07-12T12:00Z',t:''}]},
  ];
  const body=JSON.stringify({features:[{properties:{title:'Kanin',days}}]});
  assert.deepEqual(recentTemperatures(body,'Kanin',now),{
    '2026-07-14':{min:-2.4,max:0,through:Date.parse('2026-07-14T00:40Z')},
    '2026-07-13':{min:0,max:3.2,through:Date.parse('2026-07-13T21:50Z')},
  });
  assert.throws(()=>recentTemperatures(body,'Kredarica',now));
});
