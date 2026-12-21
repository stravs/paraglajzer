import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLoibl,parseLoiblArchive } from '../src/lib/loibl.ts';

test('Loibl keeps measured zero, skips pending samples and starts extrema at local midnight',()=>{
  const timestamps=['2026-12-20T22:50Z','2026-12-20T23:00Z','2026-12-21T00:10Z','2026-12-21T00:20Z'];
  const parameters={sh:{data:[3,0,null,null]},tl:{data:[9,-2,0,null]}};
  const body=JSON.stringify({timestamps,features:[{properties:{station:206,parameters}}]});
  const {station,ranges}=parseLoibl(body,Date.parse(timestamps[3]));
  assert.deepEqual(station.depth,{value:0,at:timestamps[1]});
  assert.deepEqual(station.temperature,{value:0,at:timestamps[2]});
  assert.deepEqual(ranges,{'2026-12-21':{min:-2,max:0,through:Date.parse(timestamps[2])}});
  assert.equal(station.newSnow,null);
});

test('Loibl daily archive keeps snow gaps and omits unfinished temperature ranges',()=>{
  const timestamps=['2026-12-19T00:00Z','2026-12-20T00:00Z','2026-12-21T00:00Z'];
  const parameters={sh:{data:[12,null,0]},tlmin:{data:[-4,-1,null]},tlmax:{data:[0,2,null]}};
  const body=JSON.stringify({timestamps,features:[{properties:{station:206,parameters}}]});
  assert.deepEqual(parseLoiblArchive(body),{
    depths:{'2026-12-19':12,'2026-12-21':0},
    ranges:{'2026-12-19':{min:-4,max:0},'2026-12-20':{min:-1,max:2}},
  });
});
