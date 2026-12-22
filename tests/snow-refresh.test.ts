import test from 'node:test';
import assert from 'node:assert/strict';
import {nextSnowCheck,sourceFor} from '../src/lib/sources.ts';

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
