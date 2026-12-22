import { test,expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
const base=process.env.TEST_URL||'http://172.17.0.2:4324';
test('concurrent source requests reuse the same global check',async({request})=>{
  const responses=await Promise.all(Array.from({length:8},()=>request.get(`${base}/api/source?key=vetr`)));
  const data=await Promise.all(responses.map(response=>response.json()));
  expect(data[0].data.length).toBeGreaterThan(0);
  expect(new Set(data.map(snapshot=>snapshot.checkedAt)).size).toBe(1);
  // vetr's next check follows the home stations' sends: at least 20 s, at most 10 min ahead.
  expect(data[0].nextCheck-data[0].checkedAt).toBeGreaterThanOrEqual(20000);
  expect(data[0].nextCheck-data[0].checkedAt).toBeLessThanOrEqual(600000);
  expect((await request.get(`${base}/api/source?key=thermal:LJU:extra`)).status()).toBe(404);
});
test('Napoved: five regional charts plus the Ljubljana sounding, region switch, no refresh button, no station fetches',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const keys:string[]=[],errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{const url=new URL(request.url());if(url.pathname==='/api/source')keys.push(url.searchParams.get('key')||'');});
  await page.goto(`${base}/napoved/`);
  await expect(page.locator('#regional-images img, #sounding-image img')).toHaveCount(6,{timeout:45000});
  await expect(page.locator('#regional-meta')).toContainText('Napoved od ');
  // ALADIN viewer: the slider steps through frames (arrow keys when focused).
  await expect(page.locator('#forecast-image')).toBeVisible({timeout:45000});
  const position=await page.locator('#map-position').textContent();
  await expect(page.locator('#forecast-step')).toBeEnabled();
  await page.locator('#forecast-step').focus();await page.keyboard.press('ArrowRight');
  await expect(page.locator('#map-position')).not.toHaveText(position!);
  await expect(page.locator('#forecast-step')).toHaveValue(String(Number(position!.split('/')[0])));
  // One region picker on the page; it drives both the charts and the thermal forecast.
  await expect(page.locator('main select[aria-label="Regija"]')).toHaveCount(1);
  await expect(page.locator('#thermal-region-name')).toHaveText('Gorenjska');
  await page.selectOption('#chart-region','BOV');
  await expect(page.locator('#thermal-region-name')).toHaveText('Primorska');
  await expect(page.locator('#regional-images img, #sounding-image img')).toHaveCount(6,{timeout:45000});
  // No refresh button on Napoved; it refreshes on its own.
  await expect(page.locator('#refresh')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(keys).not.toContain('vetr');expect(keys).not.toContain('skytech');expect(keys).not.toContain('arso');expect(keys).not.toContain('luftar');expect(keys).not.toContain('stations');
  expect(errors).toEqual([]);
  // Text forecast and radar are shown without opening anything.
  await expect(page.locator('#aviation-text')).not.toHaveText('Nalaganje…',{timeout:30000});
  await expect(page.locator('#radar-image img')).toHaveCount(2,{timeout:30000});
  await expect(page.getByRole('heading',{level:1,name:'Napoved za jadralce'})).toBeVisible();
  await page.getByRole('button',{name:'Meni'}).click();
  await expect(page.locator('header nav a')).toHaveAttribute('aria-current','page');
  await page.keyboard.press('Escape');
  await expect(page.locator('#site-menu')).toBeHidden();
  await page.locator('header a[href="/"]').click();await expect(page).toHaveURL(/\/$/);
});
test('Zemljevid: live markers, site panel with wind graph only',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const errors:string[]=[],keys:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{const url=new URL(request.url());if(url.pathname==='/api/source')keys.push(url.searchParams.get('key')||'');});
  await page.goto(base);
  await expect(page.locator('header')).toContainText('Agregator');
  const peter=page.locator('.map-marker[title^="Sv. Peter"]');
  await expect(peter).toBeAttached({timeout:45000});
  // Skytech covers all of Slovenia; vetr, ARSO and Luftar only Gorenjska (and Kamnik).
  expect(await page.locator('.map-marker[title*=" · veter "]').count()).toBeGreaterThan(40);
  await expect(page.locator('.map-marker[title^="Donačka gora"]')).toHaveCount(1);
  await expect(page.locator('.map-marker[title^="Bilje"]')).toHaveCount(0); // ARSO outside Gorenjska stays off
  await expect(page.locator('.map-marker[title^="Velika planina"]')).toHaveCount(1); // Kamnik is included
  // Independent feeds stay accessible even at matching or nearby positions.
  await expect(page.locator('.map-marker[title^="Gozd"]')).toHaveCount(2);
  await expect(page.locator('.map-marker[title^="Vogar"]')).toHaveCount(2);
  await expect(page.locator('.map-marker[title^="Vogar - Bohinj"]')).toHaveCount(1);
  // Kriška gora: only the Luftar station; the offline Skytech one is left out.
  await expect(page.locator('.map-marker[title^="Kriška gora"]')).toHaveCount(1);
  await expect(page.locator('.map-marker[title^="Stol · veter"]').first()).toBeAttached(); // The second feed is intermittent.
  await expect(page.locator('#time')).toHaveCount(0);
  expect(keys).not.toContain('trail');
  expect(keys.some(key=>key.startsWith('avalanche'))).toBe(false);
  await expect(page.locator('button[title^="Nevarnost plazov: "]')).toHaveCount(0);
  expect(keys.some(key=>key.startsWith('history:'))).toBe(false);
  // A stalled station can have just one sample. Home needs two distinct readings.
  await page.route(url=>url.searchParams.get('key')==='history:vetr:peter',route=>{
    const now=Date.now();
    const data=[1,2].map(avg=>({avg,gust:avg+1,direction:0,timestamp:new Date(now-(2-avg)*600000).toISOString()}));
    return route.fulfill({json:{data,checkedAt:now,fetchedAt:now,nextCheck:now+60000}});
  });
  await peter.dispatchEvent('click'); // Neighbouring markers overlap at the start zoom.
  await expect(page.locator('#site')).toBeVisible();
  await expect(page.locator('#site-name')).toHaveText('Sv. Peter');
  await expect(page.locator('#site-charts [data-chart]')).toHaveCount(1,{timeout:30000});
  await expect(page.locator('#site-forecast')).toHaveCount(0);
  const latest=await page.locator('#site-reading').textContent();
  // No slider: tapping the start of the graph (or Home on the focused graph) shows the oldest reading.
  await expect(page.locator('#site-time')).toHaveCount(0);
  await page.locator('#site-charts').focus();await page.locator('#site-charts').press('Home');
  await expect(page.locator('#site-reading')).not.toHaveText(latest!);
  await page.locator('#site-close').click();await expect(page.locator('#site')).toBeHidden();
  // Clicking empty map also closes the panel (clicking a station does not).
  await peter.dispatchEvent('click');await expect(page.locator('#site')).toBeVisible();
  await page.mouse.click(30,150);await expect(page.locator('#site')).toBeHidden();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(keys).toContain('history:vetr:peter');
  expect(errors).toEqual([]);
});
test('Zemljevid: search finds a site without diacritics and opens it',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Kriška gora ·"]')).toBeAttached({timeout:45000});
  // The header's search button opens the search box.
  await expect(page.locator('#site-search')).toBeHidden();
  await page.locator('#search-toggle').click();
  await page.locator('#site-search').fill('kriska');
  await expect(page.locator('#search-results [role="option"]').first()).toContainText('Kriška gora');
  await page.locator('#site-search').press('Enter');
  await expect(page.locator('#site-name')).toContainText('Kriška gora');
  await expect(page.locator('#site-search')).toBeHidden();
  await page.locator('#site-close').click();
  await page.locator('#search-toggle').click();
  await page.locator('#site-search').fill('xyz nonexistent');
  await expect(page.locator('#search-results')).toContainText('Ni zadetkov.');
  await expect(page.locator('#site-menu')).toBeHidden();
  await page.getByRole('button',{name:'Meni'}).click();
  await page.getByRole('link',{name:'Napoved za jadralce',exact:true}).click();await expect(page).toHaveURL(/\/napoved\//);
});
test('Zemljevid: search opens combined ARSO observations',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Krvavec"]')).toBeAttached({timeout:45000});
  await page.locator('#search-toggle').click();
  await page.locator('#site-search').fill('krvavec');
  const camera=page.locator('#search-results [role="option"]',{hasText:'Krvavec'}).filter({has:page.locator('svg circle[r="3.5"]')});
  await expect(camera).toHaveCount(1,{timeout:15000});
  await camera.click();
  await expect(page.locator('#companions')).toContainText('spletna kamera');
  await expect(page.locator('#site-search')).toBeHidden();
});
test('Zemljevid: phone list opens full height and preserves the viewport',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const now=Date.now();
  const snow={name:'Zimska postaja',location:[46.39,14.25],depth:{value:12,at:new Date(now).toISOString()},newSnow:null};
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:{data:[snow],checkedAt:now,nextCheck:now+1800000,error:null}}));
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Sv. Peter"]')).toBeAttached({timeout:45000});
  await expect(page.locator('#list')).toBeHidden();
  await page.locator('#mode-toggle').click();
  await expect(page.locator('#list')).toBeVisible();
  await expect(page.locator('#mode-toggle')).toHaveAccessibleName('Zemljevid');
  await expect(page.locator('#list-items')).not.toContainText('Osorščici');
  const rows=page.locator('#list-items button');
  await expect(rows.first()).toContainText('Zimska postaja');
  await expect(rows.first()).toContainText('12 cm');
  await expect(rows.nth(1)).toContainText('m/s');
  if(await page.locator('#list-stale').isVisible())await page.locator('#list-stale summary').click(); // live data: Sv. Peter may be stale
  const view=await page.locator('#geography').getAttribute('viewBox');
  await page.locator('#list-items [data-id="vetr-peter"]').click();
  await expect(page.locator('#site-name')).toHaveText('Sv. Peter');
  await expect(page.locator('#site')).toHaveAttribute('data-sheet','full');
  await expect(page.locator('#site')).toHaveCSS('height','788px');
  await page.locator('#site-close').click();
  await expect(page.locator('#site')).toBeHidden();
  await expect(page.locator('#list')).toBeVisible();
  await page.locator('#mode-toggle').click();
  await expect(page.locator('#geography')).toHaveAttribute('viewBox',view!);
});
test('Zemljevid: opening a marker preserves map position',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  // Zoomed in on the home sites, so far stations are out of view (the desktop start view shows them all).
  await page.addInitScript(()=>{if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');localStorage.setItem('mapView',JSON.stringify({center:[14.25,46.39],zoom:11}));}});
  await page.goto(base);
  const peter=page.locator('.map-marker[title^="Sv. Peter"]');
  await expect(peter).toBeAttached({timeout:45000});
  await page.waitForTimeout(1000);
  const center=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('mapView')??'null')?.center);
  const before=await center();
  await peter.dispatchEvent('click');
  await expect(page.locator('#site-name')).toHaveText('Sv. Peter');
  await page.waitForTimeout(1000);
  expect(await center()).toEqual(before);
  await page.locator('#site-close').click();
  expect(await center()).toEqual(before);
});
test('Zemljevid: phone sheet opens at peek height, the handle makes it full',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  const peter=page.locator('.map-marker[title^="Sv. Peter"]');
  await expect(peter).toBeAttached({timeout:45000});
  await peter.dispatchEvent('click');
  const sheet=page.locator('#site');
  await expect(sheet).toHaveAttribute('data-sheet','peek');
  await expect(page.locator('#layers')).toBeHidden();
  await page.waitForTimeout(500);
  expect((await sheet.boundingBox())!.height).toBeLessThanOrEqual(844*0.45+1);
  const handle=page.locator('#site-handle');
  await handle.click();
  await expect(sheet).toHaveAttribute('data-sheet','full');
  await expect(handle).toHaveAttribute('aria-label','Pomanjšaj');
  await page.waitForTimeout(500);
  expect((await sheet.boundingBox())!.y).toBeLessThanOrEqual(57);
  await handle.click();
  await expect(sheet).toHaveAttribute('data-sheet','peek');
  await page.locator('#site-close').click();
  await expect(page.locator('#layers')).toHaveCount(0);
});
test('Zemljevid: the desktop list is always open beside the map',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  await page.goto(base);
  await expect(page.locator('#list')).toBeVisible();
  await expect(page.locator('#mode-toggle')).toBeHidden();
  const row=page.locator('#list-items [data-id="vetr-peter"]');
  await expect(row).toBeAttached({timeout:45000});
  expect((await page.locator('#list').boundingBox())!.width).toBe(320);
  await expect(page.locator('[data-zoom="1"]')).toBeVisible();
  // A row opens its panel without moving the map or closing the list.
  const view=await page.evaluate(()=>localStorage.mapView);
  await row.dispatchEvent('click');
  await expect(page.locator('#site-name')).toHaveText('Sv. Peter');
  await page.waitForTimeout(500);
  expect(await page.evaluate(()=>localStorage.mapView)).toBe(view);
  await page.locator('#site-close').click();
  // A cropped area narrows the list until it is cleared.
  const rows=page.locator('#list-items button'),all=await rows.count();
  await page.locator('#area-start').click();
  await page.locator('[data-handle="nw"]').press('ArrowDown');
  const count=Number((await page.locator('#area-apply').innerText()).match(/\d+/)?.[0]);
  await page.locator('#area-apply').click();
  await expect(rows).toHaveCount(count);
  await page.locator('#area-clear').click();
  await expect(rows).toHaveCount(all);
  // Coming from the phone's list, a wider window goes back to map and list.
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator('#list')).toBeHidden();
  await page.locator('#mode-toggle').click();
  await expect(page.locator('#list')).toBeVisible();
  await page.setViewportSize({width:1280,height:800});
  await expect(page.locator('[data-zoom="1"]')).toBeVisible();
});
test('Zemljevid: cameras within 100 m share the wind marker and remain searchable',async({page})=>{
  const cam=JSON.parse(readFileSync('public/webcams.json','utf8')).find((cam:{name:string})=>cam.name==='Krvavec');
  const [lat,lon]=cam.location;
  await page.addInitScript(center=>localStorage.setItem('mapView',JSON.stringify({center,zoom:12})),[lon,lat]);
  await page.route('**/webcams.json',route=>route.fulfill({json:[
    {...cam,name:'Blizu',location:[lat+0.0007,lon]},
    {...cam,name:'Daleč',location:[lat+0.0012,lon]},
  ]}));
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Krvavec"] [data-extra]')).toBeAttached({timeout:45000});
  await expect(page.locator('.map-marker[hidden] button[title="Spletna kamera: Blizu"]')).toHaveCount(1);
  await expect(page.locator('.map-marker:not([hidden]) button[title="Spletna kamera: Daleč"]')).toHaveCount(1);
  await page.locator('#search-toggle').click();
  await page.locator('#site-search').fill('Blizu');
  await page.locator('#search-results [role=option]').click();
  await expect(page.locator('#site-name')).toHaveText('Krvavec');
  await expect(page.locator('#companions')).toContainText('Blizu');
});
test('Zemljevid: a combined wind and camera site loads images only when opened',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const errors:string[]=[],requests:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>requests.push(request.url()));
  // Start zoomed in on Krvavec, where the ARSO camera and wind station share a spot.
  const cam=JSON.parse(readFileSync('public/webcams.json','utf8')).find((cam:{name:string})=>cam.name==='Krvavec');
  await page.addInitScript(([lat,lon])=>{if(!localStorage.getItem('mapView'))localStorage.setItem('mapView',JSON.stringify({center:[lon,lat],zoom:12}));},cam.location);
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Krvavec"]')).toBeVisible({timeout:45000});
  await expect(page.locator('.map-marker[title^="Krvavec"] [data-extra]')).toBeAttached();
  expect(requests.filter(url=>url.includes('KRVAVEC_dir'))).toHaveLength(0);
  const cardMarker=page.locator('.map-marker[title^="Krvavec"] [data-station-card]');
  await expect(cardMarker).not.toContainText('Krvavec');
  await expect(page.locator('.map-marker[title^="Sv. Peter"] [data-station-card]')).toHaveCount(0);
  await expect(cardMarker.locator('svg[viewBox="-18 -18 36 36"]')).toHaveCount(1);
  await expect(cardMarker.locator('circle[r="3.5"]')).toHaveCount(1);
  await cardMarker.click();
  // Phones: it opens in the bottom sheet, not a bubble.
  const card=page.locator('#site');
  await expect(card.locator('#site-name')).toHaveText('Krvavec');
  await expect(card.locator('#companions img')).toHaveCount(cam.images.length);
  await expect(card.locator('#site-wind')).toBeVisible();
  await page.locator('#site-close').click();
  await expect(card).toBeHidden();
  await expect(page.locator('#layers')).toHaveCount(0);
  expect(errors).toEqual([]);
});
test('Zemljevid: Kredarica hides empty ARSO cameras while keeping snow and Alpejadran',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[13.8489,46.3788],zoom:12})));
  const now=Date.now();
  const snow={name:'Kredarica',location:[46.3788,13.8489],depth:{value:100,at:new Date(now).toISOString()},newSnow:null};
  for(const key of ['arso','snow']){
    await page.route('**/api/source?key='+key,route=>route.fulfill({json:{data:key==='snow'?[snow]:[],checkedAt:now,nextCheck:now+600000,error:null}}));
  }
  await page.route('**/api/source?key=webcam*',route=>route.fulfill({json:{data:{},nextCheck:now+600000,error:null}}));
  await page.goto(base);
  const box=page.locator('.map-marker:has(button[title^="Kredarica ·"]) [data-station-card]');
  await expect(box).toBeVisible({timeout:30000});
  await expect(box).toContainText('100 cm');
  await expect(box.locator('svg')).toHaveCount(2);
  await box.click();
  await expect(page.locator('#site-name')).toHaveText('Kredarica');
  await expect(page.locator('#companions [data-webcam]')).toHaveCount(0);
  await expect(page.locator('#companions')).toContainText('Triglavski dom na Kredarici');
  await expect(page.locator('#site-card [data-snow-summary]')).toContainText('100 cm');
  await expect(box).toHaveCount(0);
});
test('Zemljevid: Alpejadran cameras link to the original page without loading media',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const requests:string[]=[];
  page.on('request',request=>{
    const url=new URL(request.url());
    if(/(^|\.)(alpejadran|panoramika)\.eu$/.test(url.hostname)||url.searchParams.get('key')?.startsWith('webcam:'))requests.push(url.href);
  });
  // Zoom in far enough to separate the two providers' pins at Kredarica.
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[13.846996,46.380077],zoom:14})));
  await page.goto(base);

  await page.getByRole('button',{name:'Spletna kamera: Triglavski dom na Kredarici',exact:true}).click();

  const card=page.locator('#site');
  const link=card.getByRole('link',{name:'Poglej spletno kamero',exact:true});
  await expect(card.locator('#site-name')).toHaveText('Triglavski dom na Kredarici');
  await expect(card.locator('#site-meta')).toHaveText('2515 m · Vir: Alpejadran');
  // The provider logo links to Alpejadran's home page.
  await expect(card.locator('#site-thanks [data-source="alpejadran"]')).toBeVisible();
  await expect(card.locator('#site-thanks a:visible')).toHaveAttribute('href','https://alpejadran.si/');
  await expect(link).toHaveText('Poglej spletno kamero');
  await expect(link).toHaveAttribute('href','https://alpejadran.si/cam/Triglavski-dom-na-Kredarici-2515-m');
  await expect(link).toHaveAttribute('target','_blank');
  // No camera images, video or frames from Alpejadran (only our copy of its logo).
  await expect(card.locator('#site-card').locator('img, iframe, video')).toHaveCount(0);

  await page.locator('#site-close').click();
  await page.locator('#mode-toggle').click();
  await page.locator('#list-items').getByRole('button',{name:/Triglavski dom na Kredarici/}).click();
  await expect(link).toBeVisible();

  await page.locator('#site-close').click();
  await expect(page.locator('#list')).toBeVisible();
  await page.locator('#mode-toggle').click();
  await page.locator('#search-toggle').click();await page.locator('#site-search').fill('Dom na Vogarju');
  await page.locator('#search-results [role=option]').first().click();
  await expect(card.locator('#site-name')).toHaveText('Dom na Vogarju');
  await expect(link).toHaveAttribute('href','https://alpejadran.si/cam/Dom-na-Vogarju-1054-m');
  expect(requests).toEqual([]);
});
test('Zemljevid: the map reaches the Alpejadran camera in Croatia',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[14.347941,44.695104],zoom:12})));
  await page.goto(base);

  await page.getByRole('button',{name:'Spletna kamera: Sveti Gaudent na Osorščici',exact:true}).click();
  await expect(page.locator('#site-meta')).toHaveText('274 m · Vir: Alpejadran');
  await expect(page.getByRole('link',{name:'Poglej spletno kamero',exact:true})).toHaveAttribute('href',
    'https://alpejadran.si/cam/Sveti-Gaudent-na-Osor%C5%A1%C4%8Dici-274-m');
});
test('Zemljevid: map shows ARSO stations with snow as pills (depth, new snow); a tap opens its readings',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  // Fixed readings: live ones are often all 0.
  const at='2026-11-06T06:00:00.000Z',now=Date.now();
  const today=Date.parse(new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Ljubljana'}).format(now));
  const day=(i:number)=>new Date(today-i*86400000).toISOString().slice(0,10);
  let histories=0;
  await page.route('**/api/source?key=temperatures',route=>route.fulfill({json:{
    data:{'46.3794,13.8539':{value:-2.3,at}},checkedAt:now,nextCheck:now+60000,
  }}));
  await page.route(url=>url.searchParams.get('key')==='snow-history:Kredarica',route=>{
    histories++;
    return route.fulfill({json:{data:{[day(29)]:0,[day(2)]:75,[day(0)]:120},ranges:{[day(29)]:{min:0},[day(3)]:{min:-2,max:3},[day(2)]:{min:-4.1,max:6.2},[day(0)]:{min:-3.2,max:1.5,through:Date.parse(day(0)+"T12:00Z")}},checkedAt:now,nextCheck:now+60000}});
  });
  const data=[
    {name:'Kredarica',location:[46.3794,13.8539],depth:{value:120,at},newSnow:{value:15,hours:24,at}},
    {name:'Ljubljana',location:[46.0658,14.5172],depth:{value:0,at},newSnow:{value:0,hours:12,at}},
    {name:'Loibl Tunnel',provider:'geosphere',location:[46.44389,14.24917],depth:{value:0,at},newSnow:null},
    {name:'Vogel',location:[46.2639,13.8456],depth:null,newSnow:null},
  ];
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:{data,fetchedAt:now,checkedAt:now,nextCheck:now+1800000,error:null}}));
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Krvavec"]')).toBeAttached({timeout:45000});
  const kredarica=page.locator('button[title^="Kredarica · novi sneg"]');
  await expect(kredarica).toHaveText('120 cm+15');
  await expect(kredarica.locator('span').first()).not.toHaveCSS('display','none');
  await expect(page.locator('button[title="Vogel · Ni podatkov"]')).toBeAttached();
  await expect(page.locator('button[title^="Ljubljana · novi sneg"]')).toHaveCount(0);
  await expect(page.locator('button[title^="Loibl Tunnel ·"]')).toHaveCount(0);
  await expect(page.locator('#list-items')).not.toContainText('Loibl Tunnel');
  // A tap opens both readings with their times in the panel.
  expect(histories).toBe(0);
  await kredarica.dispatchEvent('click');
  const panel=page.locator('#site');
  await expect(panel.locator('#site-name')).toHaveText('Kredarica');
  const summary=panel.locator('#site-card [data-snow-summary]');
  await expect(summary).toContainText(/120 cm.*\+15 cm\/24 h.*-2,3 °C/s);
  // Snow and temperature each have their time; an old one keeps its date.
  await expect(panel.locator('[data-snow-meta]')).toHaveText(/^ARSO · Zastarelo · sneg 0?6\. ?11\., 07:00 · temperatura 0?6\. ?11\., 07:00$/);
  await expect(panel.locator('[data-temperature]')).toContainText('0 °C');
  await expect(panel.locator('#site-card')).toContainText('15 cm/24 h');
  const chart=panel.getByRole('slider',{name:'Višina snežne odeje po dnevih'});
  await expect(chart).toBeVisible();
  expect(histories).toBe(1);
  for(const tick of [0,30,60,90,120]){
    await expect(panel.locator('[data-snow-history]').getByText(tick+' cm',{exact:true})).toBeVisible();
  }
  await expect(chart.locator(':scope > span')).toHaveCount(30);
  const output=panel.locator('[data-snow-history] output');
  await expect(output).toContainText('120 cm');
  await expect(panel.locator('[data-min]')).toHaveText('-3,2 °C');
  await expect(panel.locator('[data-max]')).toHaveText('1,5 °C');
  await expect(panel.locator('[data-temperature] circle')).toHaveCount(2);
  await expect(panel.locator('[data-through]')).toHaveText(/do 1[34]:00/);
  await chart.press('ArrowLeft');
  await expect(panel.locator('[data-through]')).toBeEmpty();
  await expect(output).toContainText('Ni podatka');
  await chart.press('ArrowLeft');
  await expect(output).toContainText('75 cm');
  await expect(panel.locator('[data-min]')).toHaveText('-4,1 °C');
  await expect(panel.locator('[data-max]')).toHaveText('6,2 °C');
  await chart.locator(':scope > span').first().click();
  await expect(output).toContainText(' · 0 cm');
  await expect(panel.locator('[data-min]')).toHaveText('0,0 °C');
  await expect(panel.locator('[data-max]')).toHaveText('—');
  await expect(panel.locator('#site-meta')).toBeEmpty();
  await expect(panel.locator('[data-snow-history] + [data-snow-meta]').getByRole('link',{name:'ARSO',exact:true})).toHaveAttribute('href','https://vreme.arso.gov.si/sneg/tabela');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();

  expect(errors).toEqual([]);
});
test('Zemljevid: disabling avalanche reports ignores pending requests and a failed load can be retried',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/source?key=avalanche*',async route=>{
    await pending;
    await route.fulfill({status:502,body:'down'});
  });
  await page.goto(base);
  const toggle=page.getByRole('checkbox',{name:'Nevarnost plazov'});
  const request=page.waitForRequest('**/api/source?key=avalanche');
  await toggle.check();
  await request;
  await toggle.uncheck();
  release();
  await expect(page.locator('#avalanche-status')).toBeEmpty();
  await toggle.click(); // A fast 502 can reset the checkbox before check() returns.
  await expect(page.locator('#avalanche-status')).toHaveText('Plazovno poročilo ni na voljo.');
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeEnabled();
  expect(errors).toEqual([]);
});
test('Zemljevid: map shows numbered avalanche badges without a legend and opens regional bulletins',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[14.3,46.45],zoom:8})));
  // Fixed bulletin: Savinjske Alpe split by height and time of day, Kamniške and Zahodne Julijske Alpe low; the rest unrated.
  const now=Date.now(),until=new Date(now+86400000).toISOString();
  const data={publishedAt:new Date(now-3600000).toISOString(),bulletins:[
    {regions:['SI-4'],validUntil:until,level:3,ratings:[{level:2,elevation:{below:'treeline'},period:'earlier'},{level:3,elevation:{above:'treeline'},period:'later'}],
      problems:[{type:'wet_snow',elevation:{above:'1800'},aspects:['S','SE'],period:'later'}],highlights:'Popoldne mokri plazovi',activity:'Ob otoplitvi …',snowpack:'',weather:'Toplo.',tendency:'',
      photos:[{url:'https://static.si.lawinen-warnung.eu/media_files/SI/test.webp',by:'Opazovalec',date:'2026-11-28',region:'SI-4',place:'Korošica'}]},
    {regions:['SI-3','SI-6'],validUntil:until,level:1,ratings:[{level:1,elevation:null,period:'all_day'}],problems:[],highlights:'',activity:'',snowpack:'',weather:'',tendency:'',photos:[]},
  ]};
  await page.route('**/api/source?key=avalanche',route=>route.fulfill({json:{data,fetchedAt:now,checkedAt:now,nextCheck:now+1800000,error:null}}));
  // Keep the fill target clear of live snow station pills.
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:{data:[],fetchedAt:now,checkedAt:now,nextCheck:now+1800000,error:null}}));
  // Bordering services: Friuli has Kanin at 4 (in English); Carinthia and Styria are down, the rest still shows.
  const friuli={publishedAt:data.publishedAt,bulletins:[{regions:['IT-36-UD-04'],validUntil:until,level:4,ratings:[{level:4,elevation:null,period:'all_day'}],
    problems:[{type:'new_snow',elevation:{above:'1500'},aspects:[],period:'all_day'}],highlights:'Heavy snowfall.',activity:'Line one.\nLine two.',snowpack:'',weather:'',tendency:'',photos:[]}]};
  await page.route('**/api/source?key=avalanche%3AIT-36',route=>route.fulfill({json:{data:friuli,fetchedAt:now,checkedAt:now,nextCheck:now+1800000,error:null}}));
  await page.route(/api\/source\?key=avalanche%3AAT-0[26]/,route=>route.fulfill({status:502,body:'down'}));
  let photoLoaded=false;
  await page.route('**/media_files/SI/test.webp',route=>{photoLoaded=true;return route.fulfill({status:404});});
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Krvavec"]')).toBeAttached({timeout:45000});

  const toggle=page.getByRole('checkbox',{name:'Nevarnost plazov'});
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  const badges=page.locator('button[title^="Nevarnost plazov: "]');
  await expect(badges).toHaveCount(4,{timeout:15000});
  await expect(page.locator('#avalanche-legend')).toHaveCount(0);
  const badge=page.locator('button[title^="Nevarnost plazov: Savinjske Alpe"]');
  await expect(badge).toHaveText('3');
  expect(photoLoaded).toBe(false);
  await badge.click();
  await expect(page.locator('#site-name')).toHaveText('Savinjske Alpe in Koroška');
  await page.locator('#site-close').click();
  const box=(await badge.boundingBox())!;
  await expect(async()=>{
    await page.mouse.click(box.x-12,box.y+box.height/2);
    await expect(page.locator("#map-page")).toHaveAttribute("data-drawer","card",{timeout:500});
    await expect(page.locator('#site-name')).toHaveText('Savinjske Alpe in Koroška',{timeout:500});
  }).toPass({timeout:10000});
  const panel=page.locator('#site');
  await expect(panel.locator('#site-name')).toHaveText('Savinjske Alpe in Koroška');
  await expect(panel.locator('#site-card')).toContainText('3 · Znatna');
  await expect(panel.locator('#site-card')).toContainText('Zmerna · pod gozdno mejo · dopoldne');
  await expect(panel.locator('#site-card')).toContainText('Znatna · nad gozdno mejo · popoldne');
  await expect(panel.locator('#site-card [aria-label="Pobočja: S, SE"]')).toHaveCount(1);
  await expect(panel.locator('#site-card')).toContainText('Popoldne mokri plazovi');
  await expect(panel.locator('#site-thanks [data-source="arso"]')).toBeVisible();
  // Observers' photos ("Trenutne razmere"), linked to the full photo; loaded only once a panel is open.
  const photo=panel.locator('[aria-label="Trenutne razmere"] figure');
  await expect(photo.locator('figcaption')).toHaveText('Korošica · 28. 11. · © Opazovalec');
  await expect(photo.locator('a')).toHaveAttribute('href','https://static.si.lawinen-warnung.eu/media_files/SI/test.webp');
  await page.locator('#site-close').click();
  await expect(page.locator('#list-items')).toContainText('Moker sneg nad 1800 m');
  await expect(page.locator('#list-items button').filter({hasText:/Velika|Znatna|Zmerna|Majhna/}).first()).toContainText('Velika'); // highest danger first
  const kaninRow=page.locator('#list-items').getByRole('button',{name:/Kanin.*FVG · AINEVA.*Velika/});
  await expect(kaninRow).toBeVisible();
  await expect(page.locator('#list-items')).not.toContainText('Vzhodna Koralpa'); // provider down
  await kaninRow.click();
  await expect(panel.locator('#site-name')).toHaveText('Kanin');
  await expect(panel.locator('#site-meta')).toContainText('FVG · AINEVA');
  await expect(panel.locator('#site-card')).toContainText('4 · Velika');
  await expect(panel.locator('#site-card')).toContainText('Novi sneg');
  await expect(panel.locator('#site-card')).toContainText('v angleščini');
  await expect(panel.locator('#site-thanks')).toBeHidden(); // ARSO's thanks only on Slovenian regions
  await expect(panel.locator('#site-card [lang="en"]').first()).toContainText('Heavy snowfall.');
  await toggle.uncheck();
  await expect(panel).toBeHidden();
  await expect(page.locator('#list-items')).not.toContainText('FVG · AINEVA');
  await expect(badges).toHaveCount(0);
  await toggle.check();
  await expect(badges).toHaveCount(4);


  expect(errors).toEqual([]);
});

test('Skytech site opens with its own history',async({page})=>{
  await page.goto(base);
  const site=page.locator('.map-marker[title^="Potoška gora"]');
  await expect(site).toBeAttached({timeout:45000});
  await site.dispatchEvent('click');
  await expect(page.locator('#site-name')).toHaveText('Potoška gora');
  await expect(page.locator('#site-charts [data-chart]')).toHaveCount(1,{timeout:30000});
});
test('Vetr.si page: password, then vetr.si values next to our own, per station',async({browser,request})=>{
  expect((await request.get(`${base}/vetr/`)).status()).toBe(401);
  // The password is a secret: from the environment or the local .dev.vars, never written here.
  let password:string|undefined=process.env.VETR_PASSWORD;
  try{password??=readFileSync('.dev.vars','utf8').match(/^VETR_PASSWORD=(.*)$/m)?.[1]?.trim();}catch{/* No local secrets. */}
  test.skip(!password,'VETR_PASSWORD not set');
  const page=await browser.newPage({httpCredentials:{username:'pilot',password:password!}});
  await page.setViewportSize({width:390,height:844});
  const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(`${base}/vetr/`);
  await expect(page.locator('#vetr-compare article').first()).toBeVisible({timeout:45000});
  await expect(page.locator('#vetr-compare article').first()).toContainText('Sv. Peter');
  await expect(page.locator('#vetr-compare article').first().locator('tbody tr')).toHaveCount(3);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:'test-results/vetr.png',fullPage:true});
  expect(errors).toEqual([]);
});
test('Zemljevid: a link with the site name opens it; the address follows the open site',async({page})=>{
  await page.goto(`${base}/#sv-peter`);
  await expect(page.locator('#site-name')).toHaveText('Sv. Peter',{timeout:45000});
  await expect(page).toHaveURL(`${base}/#sv-peter`);
  await expect(page.getByRole('button',{name:'Deli povezavo'})).toHaveCount(0);
  // Names without diacritics: Potoška gora is #potoska-gora.
  await page.goto(`${base}/#potoska-gora`);
  await expect(page.locator('#site-name')).toHaveText('Potoška gora',{timeout:45000});
  await page.locator('#site-close').click();
  await expect(page).toHaveURL(`${base}/`);
});

test('Zemljevid: crop stations, list the selected area and clear the area',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Sv. Peter"]')).toBeAttached({timeout:30000});
  await expect(page.locator('button[title^="Spletna kamera:"]').first()).toBeAttached();
  const dialog=page.locator('#area-dialog'),apply=page.locator('#area-apply');
  const crop=(await page.locator('#area-start').boundingBox())!;
  expect(crop.x+crop.width).toBeGreaterThan(370);
  const avalanche=(await page.locator("#avalanche-toggle").boundingBox())!;
  expect(avalanche.x).toBe(crop.x);
  expect(avalanche.y+avalanche.height).toBeLessThan(crop.y);
  await page.locator('#area-start').click();
  await expect(dialog).toBeVisible();
  const frame=page.locator('#area-frame'),before=(await frame.boundingBox())!;
  const corner=page.locator('[data-handle="nw"]');
  await corner.hover();
  await page.mouse.down();
  await page.mouse.move(before.x+110,before.y+50,{steps:10});
  await page.mouse.up();
  expect((await frame.boundingBox())!.width).toBeLessThan(before.width-90);
  const count=Number((await apply.innerText()).match(/\d+/)?.[0]);
  expect(count).toBeGreaterThan(0);
  await apply.click();
  const rows=page.locator('#list-items button');
  await expect(rows).toHaveCount(count);
  if(await page.locator('#list-stale').isVisible())await page.locator('#list-stale summary').click();
  await rows.first().click();
  await expect(page.locator('#site')).toHaveAttribute('data-sheet','full');
  await page.locator('#site-close').click();
  await expect(rows).toHaveCount(count);
  await page.locator('#area-clear').click();
  expect(await rows.count()).toBeGreaterThan(count);
  await page.locator('#mode-toggle').click();
  await expect(dialog).toBeHidden();
});

test('Zemljevid: long press opens a movable area and Escape cancels it',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  await page.goto(base);
  await expect(page.locator('#area-start')).toBeVisible({timeout:30000});
  await page.mouse.move(700,660);
  await page.mouse.down();
  await expect(page.locator('#area-dialog')).toBeVisible({timeout:2000});
  await page.mouse.up();
  const frame=page.locator('#area-frame'),before=(await frame.boundingBox())!;
  await page.locator('[data-handle="move"]').press('ArrowRight');
  expect((await frame.boundingBox())!.x).toBeCloseTo(before.x+10);
  await page.keyboard.press('Escape');
  await expect(page.locator('#area-dialog')).toBeHidden();
  await page.locator('#area-start').click();
  await page.locator('#area-cancel').click();
  await expect(page.locator('#area-dialog')).toBeHidden();
});

test('Zemljevid: pinch zoom keeps the midpoint fixed and does not start a crop',async({browser})=>{
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[14.25,46.39],zoom:11})));
  await page.goto(base);
  await expect(page.locator('#map[data-ready]')).toBeVisible();
  const client=await page.context().newCDPSession(page);
  const touch=(type:'touchStart'|'touchMove'|'touchEnd',distance:number)=>client.send('Input.dispatchTouchEvent',{
    type,touchPoints:distance?[-1,1].map((sign,id)=>({x:195+sign*distance,y:422,id})):[]
  });
  await touch('touchStart',50);
  await touch('touchMove',100);
  await touch('touchEnd',0);
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.mapView).zoom)).toBeCloseTo(12);
  const center=await page.evaluate(()=>JSON.parse(localStorage.mapView).center);
  expect(center[0]).toBeCloseTo(14.25,5);
  expect(center[1]).toBeCloseTo(46.39,5);
  await expect(page.locator('#area-dialog')).toBeHidden();
  await page.close();
});

test('Zemljevid: dragging moves terrain and stations together without redrawing each pin',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  const marker=page.locator('.map-marker[title^="Sv. Peter"]');
  await expect(marker).toBeAttached({timeout:30000});
  const position=()=>marker.evaluate(el=>{
    const {x,y}=el.getBoundingClientRect();
    const terrain=document.getElementById('relief')!.getBoundingClientRect();
    return {x,y,left:terrain.left,top:terrain.top,pin:el.style.transform};
  });
  const start=await position();
  await page.mouse.move(150,185);
  await page.mouse.down();
  await page.mouse.move(240,245,{steps:10});
  const moving=await position();
  expect(moving.pin).toBe(start.pin);
  expect(moving.left-start.left).toBeCloseTo(90);
  expect(moving.top-start.top).toBeCloseTo(60);
  expect(moving.x-start.x).toBeCloseTo(90);
  expect(moving.y-start.y).toBeCloseTo(60);
  await page.mouse.up();
  const end=await position();
  expect(end.left).toBe(start.left);
  expect(end.x).toBeCloseTo(moving.x);
  expect(end.y).toBeCloseTo(moving.y);
});

test('Zemljevid: group within 1 km, scroll through readings and separate on zoom',async({page})=>{
  const now=Date.now(),at=new Date(now).toISOString();
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[15.18,45.55],zoom:11})));
  const wind={id:'arso-TEST_',name:'Greben',source:'arso',region:'Test',location:[45.55,15.18],elevation:2000,
    avg:4,gust:7,direction:'S',observedAt:at,interval:10,note:'',url:'/'};
  const snapshot=(data:unknown[])=>({data,checkedAt:now,fetchedAt:now,nextCheck:now+600000,error:null});
  await page.route('**/api/source?key=stations',route=>route.fulfill({json:{nextCheck:now+600000,sources:{
    arso:snapshot([wind,{...wind,id:'arso-SOUTH_',name:'Jug',location:[45.545,15.18],avg:2}]),
    vetr:snapshot([]),skytech:snapshot([]),luftar:snapshot([]),
  }}}));
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:snapshot([
    {name:'Sedlo',elevation:1700,location:[45.5589,15.18],depth:{at,value:66},newSnow:null},
  ])}));
  const camera=(name:string,lon:number)=>({name,location:[45.55,lon],region:'Test',images:[{source:'webcam:test',url:'test',title:name}],page:'/'});
  await page.route('**/api/source?key=webcam*',route=>route.fulfill({json:{data:{test:{url:base+'/icon-192.png',at}},nextCheck:now+60000}}));
  await page.route('**/api/source?key=history*',route=>route.fulfill({json:snapshot([{timestamp:at,avg:3,gust:5,direction:0}])}));
  await page.route('**/webcams.json',route=>route.fulfill({json:[
    camera('Vzhod',15.186),camera('Zahod',15.174),camera('Zunaj',15.193),
  ]}));
  await page.goto(base);
  const card=page.locator('.map-marker[title^="Greben"] [data-station-card]');
  await expect(card).toHaveText('66 cm');
  await expect(card.locator('svg')).toHaveCount(3);
  const centers=await card.locator('svg').evaluateAll(icons=>icons.map(icon=>{
    const rect=icon.getBoundingClientRect();
    return rect.top+rect.height/2;
  }));
  expect(Math.max(...centers)-Math.min(...centers)).toBeLessThan(1);
  await expect(card.locator('circle[r="3.5"]')).toHaveCount(1);
  await expect(page.locator('[data-dot]')).toHaveCount(0);
  await expect(page.locator('.map-marker[title^="Jug"]')).toBeHidden();
  await card.click();
  await expect(page.locator('#nearby')).toHaveCount(0);
  await expect(page.locator('#site-snow')).toContainText('Sedlo');
  await expect(page.locator('#site-snow')).toContainText('66 cm');
  await expect(page.locator('#wind-graphs [data-chart]')).toHaveCount(2);
  await expect(page.locator('#wind-graphs')).toContainText('Jug');
  await expect(page.locator('#companions img')).toHaveCount(2);
  await expect(page.locator('#companions')).toContainText('Zahod');
  await expect(page.locator('#companions')).not.toContainText('Zunaj');
  await page.locator('#site-close').click();
  await page.locator('#mode-toggle').click();
  for(const name of ['Greben','Jug','Sedlo','Zahod','Vzhod','Zunaj'])await expect(page.locator('#list-items')).toContainText(name);
  await page.locator('#mode-toggle').click();
  await page.locator('#map').press('+');
  await expect(page.locator('.map-marker[title^="Jug"]')).toBeVisible();
  await expect(page.locator('button[title^="Sedlo ·"]')).toBeVisible();
  await expect(card).toHaveCount(0);
});

test('Zemljevid: zoom buttons work on desktop and stay hidden on phones',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[14.25,46.39],zoom:11})));
  await page.goto(base);
  await expect(page.locator('#area-start')).toBeVisible();
  const crop=(await page.locator('#area-start').boundingBox())!;
  const plus=(await page.locator('[data-zoom="1"]').boundingBox())!;
  expect(plus.y).toBeGreaterThan(crop.y+crop.height);
  const zoom=()=>page.evaluate(()=>JSON.parse(localStorage.mapView).zoom);
  await page.getByRole('button',{name:'Povečaj zemljevid'}).click();
  await expect.poll(zoom).toBe(12);
  await page.getByRole('button',{name:'Pomanjšaj zemljevid'}).click();
  await expect.poll(zoom).toBe(11);
  await page.setViewportSize({width:390,height:844});
  await expect(page.locator('[data-zoom]:visible')).toHaveCount(0);
  await expect(page.locator('#area-start')).toBeVisible();
});

test('Zemljevid: Kredarica shows snow, wind and both camera sources in one panel',async({page})=>{
  const now=Date.now(),at=new Date(now).toISOString();
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[13.8539,46.3794],zoom:13})));
  const wind={id:'arso-KREDA-ICA_',name:'Kredarica',source:'arso',region:'Gorenjska',location:[46.3794,13.8539],
    elevation:2514,temperature:{value:-12.3,at},avg:4,gust:7,direction:'S',observedAt:at,interval:10,note:'',url:'/'};
  const snapshot=(data:unknown)=>({data,checkedAt:now,fetchedAt:now,nextCheck:now+600000,error:null});
  await page.route('**/api/source?key=stations',route=>route.fulfill({json:{nextCheck:now+600000,sources:{
    arso:snapshot([wind]),vetr:snapshot([]),skytech:snapshot([]),luftar:snapshot([]),
  }}}));
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:snapshot([
    {name:'Kredarica',location:[46.3788,13.8489],depth:{at,value:195},newSnow:null},
  ])}));
  await page.route('**/api/source?key=snow-history*',route=>route.fulfill({json:snapshot({})}));
  await page.route('**/api/source?key=history*',route=>route.fulfill({json:snapshot([
    {timestamp:at,avg:4,gust:7,direction:0},
  ])}));
  const cam=JSON.parse(readFileSync('public/webcams.json','utf8')).find((c:{name:string})=>c.name==='Kredarica');
  await page.route('**/api/source?key=webcam*',route=>{
    const key=new URL(route.request().url()).searchParams.get('key');
    const index=cam.images.findIndex((img:{source:string})=>img.source===key);
    const data=index===0||index===1?{[cam.images[index].url]:{url:base+(index?'/broken.jpg':'/icon-192.png'),at}}:{};
    return route.fulfill({json:snapshot(data)});
  });
  await page.route('**/broken.jpg',route=>route.fulfill({status:404}));
  await page.goto(base);
  const marker=page.locator('.map-marker[title^="Kredarica · veter"] [data-station-card]');
  await expect(marker).toContainText('195 cm');
  await marker.click();
  const panel=page.locator('#site');
  await expect(panel.locator('#site-bar')).toHaveText('Kredarica');
  expect((await panel.locator('#site-bar').boundingBox())!.height).toBeLessThanOrEqual(46);
  await expect(panel.locator('#site-charts + #wind-meta')).toContainText('Gorenjska · 2514 m');
  await expect(panel.locator('#site-snow [data-snow-history]')).toContainText('195 cm');
  await expect(panel.locator('#site-snow [data-snow-history] + [data-snow-meta]')).toContainText(/^ARSO · /);
  await expect(panel.locator('[data-current-temp]:visible')).toHaveCount(1);
  await expect(panel.locator('#site-snow [data-snow-summary]')).toContainText('-12,3 °C');
  const tops=await panel.locator('#site-snow [data-snow-summary] > span').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().top));
  expect(Math.max(...tops)-Math.min(...tops)).toBeLessThan(4);
  await expect(panel.locator('#site-reading')).toContainText('m/s');
  await expect(panel.locator('#companions img')).toHaveCount(1);
  await expect(panel.locator('#companions')).toContainText('Triglavski dom na Kredarici');
  const credits=panel.locator('#site-thanks');
  await expect(credits.locator('a:visible')).toHaveCount(2);
  await expect(credits.getByRole('link',{name:'ARSO meteo'})).toHaveAttribute('href','https://meteo.arso.gov.si/');
  await expect(credits.getByRole('link',{name:'Alpejadran'})).toHaveAttribute('href','https://alpejadran.si/');
  const cameras=(await panel.locator('#companions').boundingBox())!;
  expect((await credits.boundingBox())!.y).toBeGreaterThanOrEqual(cameras.y+cameras.height);
  await expect(panel.getByRole('heading',{name:/^(Sneg|Veter|Kamere)$/})).toHaveCount(0);
  expect(await panel.locator('#site-snow, #site-wind, #companions').evaluateAll(nodes=>nodes.map(n=>n.id))).toEqual(['site-snow','site-wind','companions']);
  await page.locator('#site-close').click();
  await page.locator('#mode-toggle').click();
  await page.locator('#list-items [data-id="arso-KREDA-ICA_"]').click();
  await expect(panel.locator('#site-snow')).toContainText('195 cm');
  await expect(panel.locator('#site-wind')).toBeVisible();
  await expect(panel.locator('#companions img')).toHaveCount(1);
});

test('Zemljevid: Vogel loads Snežko first on demand, flags old frames and keeps ARSO on failure',async({page})=>{
  const now=Date.now(),at=new Date(now).toISOString();
  await page.clock.install({time:new Date(now)});
  const snapshot=(data:unknown)=>({data,checkedAt:now,fetchedAt:now,nextCheck:now+3600000,error:null});
  const snow={name:'Vogel',location:[46.2594,13.8396],depth:{at,value:32},newSnow:null};
  await page.route('**/api/source?key=stations',route=>route.fulfill({json:{nextCheck:now+3600000,sources:{
    arso:snapshot([]),vetr:snapshot([]),skytech:snapshot([]),luftar:snapshot([]),
  }}}));
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:snapshot([snow])}));
  await page.route('**/api/source?key=webcam*',route=>route.fulfill({json:snapshot({test:{url:base+'/icon-192.png',at}})}));
  await page.route('**/webcams.json',route=>route.fulfill({json:[{...snow,region:'Test',page:'/',images:[{source:'webcam:test',url:'test',title:'Proti Z'}]}]}));
  let requests=0;
  await page.route('**/api/source?key=vogel-camera',route=>{
    requests++;
    if(requests===3)return route.fulfill({status:503});
    return route.fulfill({path:'public/icon-192.png',headers:{'Last-Modified':new Date(requests===1?now:now-3600000).toUTCString()}});
  });
  await page.goto(base);
  const marker=page.locator('button[title^="Vogel · snežna odeja"]');
  await expect(marker).toBeAttached();
  await expect(page.locator('button[title="Spletna kamera: Vogel"]')).toBeAttached();
  expect(requests).toBe(0);
  await marker.dispatchEvent('click');
  const camera=page.locator('#companions [data-provider=vogel]');
  const credit=page.locator('#site-thanks [data-source=vogel] a');
  await expect(camera).toBeVisible();
  await expect(camera).not.toContainText('Zastarelo');
  await expect(page.locator('#companions img').first()).toHaveAttribute('alt','Vogel · Snežko Snežak');
  await expect(credit).toHaveAttribute('href','https://vogel.si/kamere/');
  await page.clock.fastForward(301000);
  await expect(camera).toContainText('Zastarelo');
  await page.clock.fastForward(301000);
  await expect(camera).toBeHidden();
  await expect(credit).toBeHidden();
  await expect(page.locator('#companions [data-webcam] img')).toBeVisible();
});

test('Zemljevid: Vogar keeps separate wind readings and temperatures on both graphs at high zoom',async({page})=>{
  const now=Date.now(),at=new Date(now).toISOString();
  await page.setViewportSize({width:360,height:800});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[13.8754,46.2946],zoom:14})));
  const station={name:'Vogar - Bohinj',id:'vetr-vogar',source:'vetr',location:[46.294683,13.875363],region:'Gorenjska',
    avg:2,gust:5,direction:'S',interval:10,observedAt:at,url:'/',note:'',temperature:{value:2.3,at}};
  const sky={...station,name:'Vogar',id:'skytech-vogar',source:'skytech',location:[46.2946,13.8754],temperature:{value:-1.5,at}};
  const snapshot=(data:unknown)=>({data,checkedAt:now,fetchedAt:now,nextCheck:now+600000,error:null});
  await page.route('**/api/source?key=stations',route=>route.fulfill({json:{nextCheck:now+600000,sources:{
    vetr:snapshot([station]),skytech:snapshot([sky]),arso:snapshot([]),luftar:snapshot([]),
  }}}));
  await page.route('**/api/source?key=rose*',route=>route.fulfill({json:snapshot(null)}));
  await page.route('**/api/source?key=history*',route=>{
    const avg=route.request().url().includes('vetr')?2:4;
    return route.fulfill({json:snapshot([0,1].map(i=>({timestamp:new Date(now-(1-i)*600000).toISOString(),avg:i+avg,gust:8,direction:90})))});
  });
  await page.goto(base);
  await page.locator('.map-marker[title^="Vogar - Bohinj · veter"]').dispatchEvent('click');
  const graphs=page.locator('#wind-graphs');
  await expect(graphs.locator('svg[data-chart]')).toHaveCount(2);
  await expect(graphs.locator('output').first()).toContainText('2,3 °C');
  await expect(graphs.locator('output').last()).toContainText('-1,5 °C');
  const second=await graphs.locator('output').last().textContent();
  await graphs.locator('#site-charts').press('Home');
  await expect(graphs.locator('output').first()).toContainText('2.0 m/s');
  await expect(graphs.locator('output').last()).toHaveText(second!);
  await expect(page.locator('#site-thanks [data-source=vetr]')).toBeVisible();
  await expect(page.locator('#site-thanks [data-source=skytech]')).toBeVisible();
  await page.locator('#site-close').click();
  await page.locator('#mode-toggle').click();
  await page.locator('#list-items [data-id=skytech-vogar]').click();
  await expect(graphs.locator('svg[data-chart]')).toHaveCount(2);
  await expect(graphs.locator('output').first()).toContainText('-1,5 °C');
});

test('Zemljevid: list ranks snow, then fresh wind, then cameras and collapses stale stations',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[14.2,46.3],zoom:11})));
  const now=Date.now(),at=new Date(now-120000).toISOString(),old=new Date(now-5*3600000).toISOString();
  const snapshot=(data:unknown)=>({data,fetchedAt:now,checkedAt:now,nextCheck:now+600000,error:null});
  const station=(id:string,name:string,avg:number,lat:number,extra={})=>({id,name,region:'Test',source:'skytech',url:'/',avg,gust:avg+1,direction:'JZ',
    observedAt:at,interval:5,note:'',location:[lat,14.2],...extra});
  await page.route('**/api/source?key=stations',route=>route.fulfill({json:{nextCheck:now+600000,sources:{vetr:snapshot([]),arso:snapshot([]),luftar:snapshot([]),skytech:snapshot([
    station('skytech-a','Šibka',1,46.28,{elevation:1234,temperature:{value:-2.3,at}}),
    station('skytech-b','Močna',6,46.30,{temperature:{value:9.9,at:old}}),
    station('skytech-c','Stara',20,46.32,{observedAt:old}),
    station('skytech-d','Zasnežena',20,46.34,{observedAt:old}),
  ])}}}));
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:snapshot([{name:'Šibka',location:[46.28,14.2],elevation:1234,depth:{value:7,at},newSnow:null},
    {name:'Zasnežena',location:[46.34,14.2],depth:{value:50,at},newSnow:null}])}));
  await page.route('**/webcams.json',route=>route.fulfill({json:[{name:'Kamera',region:'Test',location:[46.26,14.2],images:[],page:'/'}]}));
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Močna"]')).toBeAttached({timeout:45000});
  await page.locator('#mode-toggle').click();
  const fresh=page.locator('#list-fresh button');
  // Fresh snow keeps a station with stale wind in the list, without that wind.
  await expect(fresh.nth(0)).toContainText('Zasnežena');
  await expect(fresh.nth(0)).toContainText('50 cm');
  await expect(fresh.nth(0)).not.toContainText('m/s');
  for(const text of ['Šibka','7 cm','-2,3 °C','1.0 / 2.0 m/s'])await expect(fresh.nth(1)).toContainText(text);
  await expect(fresh.nth(1)).not.toContainText('1234');
  for(const text of ['Močna','JZ · 2 min','6.0 / 7.0 m/s'])await expect(fresh.nth(2)).toContainText(text);
  await expect(fresh.nth(2)).not.toContainText('°C'); // an old temperature is left out
  await expect(fresh.filter({hasText:'Kamera'})).toHaveCount(1);
  await expect(fresh.nth(3)).not.toContainText(/m\/s|cm/); // cameras follow
  const stale=page.locator('#list-stale [data-id=skytech-c]');
  await expect(page.locator('#list-stale summary')).toHaveText('Brez svežih podatkov (1)');
  await expect(stale).toBeHidden();
  await page.locator('#list-stale summary').click();
  await expect(stale).toBeVisible();
});

test('snow refresh updates an open panel without a reload',async({page})=>{
  const now=Date.now();
  await page.clock.install({time:now});
  let requests=0;
  await page.route('**/api/source?key=snow',route=>{
    requests++;
    const data=[{name:'Zimska postaja',location:[46.39,14.25],
      depth:{value:10+requests,at:new Date(now+requests*1000).toISOString()},
      newSnow:{value:2,hours:12,at:new Date(now-3600000).toISOString()}}];
    return route.fulfill({json:{data,nextCheck:now+requests*600000}});
  });
  await page.route('**/api/source?key=stations',route=>route.fulfill({json:{sources:{},nextCheck:now+3600000}}));
  await page.goto(base);
  const marker=page.locator('button[title^="Zimska postaja ·"]');
  await marker.dispatchEvent('click');
  const summary=page.locator('#site-card [data-snow-summary]');
  await expect(summary).toContainText('11 cm');
  await page.clock.fastForward(605000);
  await expect(summary).toBeVisible();
  await expect(summary).toContainText('12 cm');
  await expect(marker).toContainText('12 cm');
  await expect(page.locator('#site-card [data-snow-meta]')).toContainText('sneg ');
  expect(requests).toBe(2);
});

test('snow turns stale without new data',async({page})=>{
  const now=Date.now(),at=(minutes:number)=>new Date(now-minutes*60000).toISOString();
  await page.clock.install({time:now});
  let requests=0;
  const data=[
    {provider:'geosphere',name:'Testna',location:[46.39,14.25],depth:{value:10,at:at(50)},newSnow:null},
  ];
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:{data,nextCheck:now+ ++requests*600000}}));
  await page.route('**/api/source?key=stations',route=>route.fulfill({json:{sources:{},nextCheck:now+3600000}}));
  await page.goto(base);
  const marker=page.locator('button[title^="Testna ·"]');
  await expect(marker).not.toHaveClass(/opacity-50/);
  await page.clock.fastForward(605000);
  await expect.poll(()=>requests).toBe(2);
  await page.clock.fastForward(605000);
  await expect(marker).toHaveClass(/opacity-50/);
});

test('Napoved: the viewer survives a quick layer switch and a failed check',async({page})=>{
  const now=Date.now();
  await page.clock.install({time:now});
  let fail=false;
  await page.route('**/api/source?key=zaladin%3A3',()=>{/* Never answers. */});
  await page.route('**/api/source?key=zaladin%3A2',async route=>{
    if(fail)return route.abort();
    const response=await route.fetch();
    await route.fulfill({json:{...await response.json(),nextCheck:now+90000},headers:{'cache-control':'no-store'}});
  });
  await page.goto(`${base}/napoved/`);
  const image=page.locator('#forecast-image'),slider=page.locator('#forecast-step');
  await expect(image).toBeVisible({timeout:45000});
  await page.selectOption('#layer','3');
  await page.selectOption('#layer','2');
  await expect(slider).toBeEnabled();
  await expect(image).not.toHaveClass(/opacity-60/);
  fail=true;
  await page.clock.fastForward(121000);
  await expect(page.locator('#map-placeholder')).toHaveText('Napoved ni na voljo.');
  fail=false;
  // A check is skipped while the page's other sources are still loading, so allow a few.
  await expect(async()=>{
    await page.clock.fastForward(61000);
    await expect(image).toBeVisible({timeout:2000});
  }).toPass({timeout:30000});
  await expect(slider).toBeEnabled();
});

test('Zemljevid: the closed panel does not make the page scroll',async({page})=>{
  for(const size of [{width:390,height:844},{width:1280,height:800}]){
    await page.setViewportSize(size);
    await page.goto(base);
    await expect(page.locator('#map[data-ready]')).toHaveCount(1);
    expect(await page.evaluate(()=>{scrollTo(9999,9999);return [scrollX,scrollY];})).toEqual([0,0]);
  }
});

test('Zemljevid: zoomed out, snow comes before wind and wind before cameras',async({page})=>{
  const now=Date.now(),at=new Date(now).toISOString();
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[14.2,46.2],zoom:8})));
  const snapshot=(data:unknown[])=>({data,checkedAt:now,fetchedAt:now,nextCheck:now+600000,error:null});
  const wind=(name:string,location:number[])=>({id:'arso-'+name.toUpperCase()+'_',name,source:'arso',region:'Test',location,
    avg:4,gust:7,direction:'S',observedAt:at,interval:10,note:'',url:'/'});
  const camera=(name:string,location:number[])=>({name,location,region:'Test',images:[{source:'webcam:test',url:'test',title:name}],page:'/'});
  await page.route('**/api/source?key=stations',route=>route.fulfill({json:{nextCheck:now+600000,sources:{
    arso:snapshot([wind('Ob snegu',[46.2,14.2]),wind('Ob kameri',[45.9,14.2]),wind('Oboje',[46.4,14.2])]),
    vetr:snapshot([]),skytech:snapshot([]),luftar:snapshot([]),
  }}}));
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:snapshot([
    {name:'Sneg',location:[46.2,14.22],depth:{at,value:20},newSnow:null},
    {name:'Oboje',location:[46.4,14.2],depth:{at,value:66},newSnow:null},
  ])}));
  // Two cameras on one pin must not outrank snow or wind.
  await page.route('**/webcams.json',route=>route.fulfill({json:[
    camera('Kamera A',[46.2,14.24]),camera('Kamera B',[46.201,14.24]),camera('Kamera C',[45.9,14.22]),camera('Kamera D',[45.901,14.22]),
  ]}));
  await page.goto(base);
  await expect(page.locator('button[title^="Sneg ·"]')).toBeVisible();
  await expect(page.locator('.map-marker[title^="Ob snegu"]')).toBeHidden();
  await expect(page.locator('.map-marker[title^="Ob kameri"]')).toBeVisible();
  for(const name of ['A','B','C','D'])await expect(page.locator(`button[title="Spletna kamera: Kamera ${name}"]`)).toBeHidden();
  const both=page.locator('.map-marker[title^="Oboje"] [data-station-card]');
  await expect(both).toBeVisible();
  await expect(both).toHaveText('66 cm');
  await expect(both.locator('svg')).toHaveCount(2);
});
