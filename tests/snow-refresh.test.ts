import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeSnow,nextSnowCheck,parseSnowTable,sourceFor,type SnowStation} from '../src/lib/sources.ts';

test('evening ARSO observations replace only older snow reports, not precipitation-only rows',()=>{
  const reports=parseSnowTable(`
    <div class="2026-12-22 18:00:00.0"><table>
      <tr><td class="meteoSI-th">Kredarica</td><td>3 mm /12 h</td><td>3 cm /12 h</td><td>190 cm</td></tr>
      <tr><td>Vogel</td><td>3 mm /12 h</td><td>&nbsp;</td><td>&nbsp;</td></tr>
      <tr><td>Airport</td><td>2 mm /12 h</td><td>0 cm /12 h</td><td>0 cm</td></tr>
    </table></div>
    <div class="2026-12-22 06:00:00.0"><table>
      <tr><td>Kredarica</td><td></td><td>0 cm /12 h</td><td>195 cm</td></tr>
    </table></div>`);
  const morning:SnowStation[]=['Kredarica','Vogel','Airport'].map(name=>({
    name,location:[46,14],depth:{at:'2026-12-22T06:00:00.000Z',value:195},newSnow:null,
  }));
  const at='2026-12-22T18:00:00.000Z';
  const merged=mergeSnow(morning,reports);
  assert.deepEqual(merged,[
    {...morning[0],depth:{value:190,at},newSnow:{value:3,hours:12,at}},
    morning[1],
    {...morning[2],depth:{value:0,at},newSnow:{value:0,hours:12,at}},
  ]);
  assert.deepEqual(mergeSnow(merged,reports),merged);
});

test('official reports follow UTC in winter and summer, with retries until every station has reported',()=>{
  for(const date of ['2026-12-21','2026-06-21']){
    const time=(hm:string)=>Date.parse(date+'T'+hm+'Z');
    assert.equal(nextSnowCheck([],time('06:15')),time('06:16'));
    assert.equal(nextSnowCheck([],time('06:16')),time('06:21'));
    assert.equal(nextSnowCheck([],time('07:11')),time('07:16'));
    assert.equal(nextSnowCheck([],time('07:16')),time('07:46'));
    assert.equal(nextSnowCheck([],time('17:50')),time('18:16'));
    const report=(hm:string)=>({depth:{at:new Date(time(hm)).toISOString(),value:0},newSnow:null});
    const morning=[report('06:00')],partial=[report('06:00'),{...report('06:00'),depth:{at:new Date(time('06:00')-43200000).toISOString(),value:3}}];
    assert.equal(nextSnowCheck(partial,time('06:16')),time('06:21'));
    assert.equal(nextSnowCheck(partial,time('07:16')),time('18:16'));
    assert.equal(nextSnowCheck(morning,time('06:16')),time('18:16'));
    assert.equal(nextSnowCheck(morning,time('18:16')),time('18:21'));
    assert.equal(nextSnowCheck(morning,time('19:16')),time('19:46'));
    assert.equal(sourceFor('temperatures')!.next!(null,time('07:06')),time('07:16'));
  }
});
