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
  // Phones: both page links are in the header bar.
  await page.getByRole('link',{name:'Zemljevid',exact:true}).click();await expect(page).toHaveURL(/\/$/);
});
test('Zemljevid: live markers, site panel with wind graph only',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const errors:string[]=[],keys:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>{const url=new URL(request.url());if(url.pathname==='/api/source')keys.push(url.searchParams.get('key')||'');});
  await page.goto(base);
  await expect(page.locator('header')).toContainText('Agregator');
  const peter=page.locator('.maplibregl-marker[title^="Sv. Peter"]');
  await expect(peter).toBeAttached({timeout:45000});
  // Skytech covers all of Slovenia; vetr, ARSO and Luftar only Gorenjska (and Kamnik).
  expect(await page.locator('.maplibregl-marker[title*=" · veter "]').count()).toBeGreaterThan(40);
  await expect(page.locator('.maplibregl-marker[title^="Donačka gora"]')).toHaveCount(1);
  await expect(page.locator('.maplibregl-marker[title^="Bilje"]')).toHaveCount(0); // ARSO outside Gorenjska stays off
  await expect(page.locator('.maplibregl-marker[title^="Velika planina"]')).toHaveCount(1); // Kamnik is included
  // Gozd and Vogar have both vetr and Skytech stations; only vetr is shown.
  await expect(page.locator('.maplibregl-marker[title^="Gozd"]')).toHaveCount(1);
  await expect(page.locator('.maplibregl-marker[title^="Vogar"]')).toHaveCount(1);
  await expect(page.locator('.maplibregl-marker[title^="Vogar - Bohinj"]')).toHaveCount(1);
  // Kriška gora: only the Luftar station; the offline Skytech one is left out.
  await expect(page.locator('.maplibregl-marker[title^="Kriška gora"]')).toHaveCount(1);
  await expect(page.locator('.maplibregl-marker[title^="Stol "]')).toHaveCount(2); // Karavanke (vetr) and Kobarid (Skytech)
  expect(keys.some(key=>key.startsWith('history:'))).toBe(false);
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
  await expect(page.locator('.maplibregl-marker[title^="Kriška gora ·"]')).toBeAttached({timeout:45000});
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
  await page.getByRole('link',{name:'Napoved',exact:true}).click();await expect(page).toHaveURL(/\/napoved\//);
});
test('Zemljevid: search finds every layer\'s sites and switches to the picked one\'s layer',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  await expect(page.locator('.maplibregl-marker[title^="Krvavec"]')).toBeAttached({timeout:45000});
  await page.locator('#search-toggle').click();
  await page.locator('#site-search').fill('krvavec');
  const camera=page.locator('#search-results [role="option"]',{hasText:'Krvavec'}).filter({has:page.locator('svg circle[r="2.5"]')});
  await expect(camera).toHaveCount(1,{timeout:15000});
  await camera.click();
  await expect(page.locator('#layers [data-layer="cameras"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('#site-meta')).toContainText('spletna kamera');
  await expect(page.locator('#site-search')).toBeHidden();
});
test('Zemljevid: phones switch between map and list, for every layer; a row opens the site full screen over the list',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  await expect(page.locator('.maplibregl-marker[title^="Sv. Peter"]')).toBeAttached({timeout:45000});
  await expect(page.locator('#list')).toBeHidden();
  await page.locator('#mode-toggle').click();
  await expect(page.locator('#list')).toBeVisible();
  await expect(page.locator('#mode-toggle')).toHaveAccessibleName('Zemljevid');
  // Stations in view on the map come first (the phone start view shows the home sites), then a divider, then the rest.
  const first=page.locator('#list-items > li').first();
  await expect(first.locator('h3')).toHaveText('Gorenjska');
  const peter=first.locator('[data-id="vetr-peter"]');
  await expect(peter).toContainText('Sv. Peter');
  await expect(page.locator('#list-items > [data-divider]')).toHaveCount(1);
  await expect(first.locator('[data-id]')).not.toHaveCount(await page.locator('#list-items [data-id]').count());
  await peter.click();
  await expect(page.locator('#site-name')).toHaveText('Sv. Peter');
  await expect(peter).toHaveAttribute('aria-current','true');
  await expect(page.locator('#site')).toHaveAttribute('data-sheet','full');
  // Over the list the handle closes it (no half sheet there).
  await page.locator('#site-handle').click();
  await expect(page.locator('#site')).toBeHidden();
  await expect(page.locator('#list')).toBeVisible();
  // The mode is remembered. In list mode the layers are tabs above the list; each layer has its list.
  await page.reload();
  await expect(page.locator('#list')).toBeVisible();
  await page.getByRole('button',{name:'Kamere'}).click();
  const blegos=page.locator('#list-items [data-id^="cameras-"]',{hasText:'Blegoš'});
  await blegos.click();
  await expect(page.locator('#site-name')).toHaveText('Blegoš');
  await expect(page.locator('#site-card img').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#site')).toBeHidden();
  await expect(blegos).toBeFocused();
  await page.locator('#mode-toggle').click();
  await expect(page.locator('#list')).toBeHidden();
});
test('Zemljevid: time buttons bottom left step to an earlier time and back',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  const earlier=page.getByRole('button',{name:'Prej'}),later=page.getByRole('button',{name:'Kasneje'}),label=page.locator('#time-label');
  await expect(earlier).toBeVisible({timeout:45000});
  expect((await page.locator('#time').boundingBox())!.x).toBeLessThan(20);
  await expect(label).toHaveText('zdaj');await expect(later).toBeDisabled();
  await earlier.click();await earlier.click();
  await expect(label).toHaveAttribute('title','pred 20 min');
  await expect(label).toHaveText(/^\d\d:\d\d$/);
  await later.click();
  await expect(label).toHaveAttribute('title','pred 10 min');
  for(let i=0;i<17;i++)await earlier.click();
  await expect(label).toHaveAttribute('title','pred 3 h');await expect(earlier).toBeDisabled();
  // Hidden in list mode; back on the map it still shows the picked time.
  await page.locator('#mode-toggle').click();await expect(earlier).toBeHidden();
  await page.locator('#mode-toggle').click();await expect(label).toHaveAttribute('title','pred 3 h');
});
test('Zemljevid: opening a station moves the map only when the station is out of sight',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  // Zoomed in on the home sites, so far stations are out of view (the desktop start view shows them all).
  await page.addInitScript(()=>{if(!sessionStorage.getItem('seeded')){sessionStorage.setItem('seeded','1');localStorage.setItem('mapView',JSON.stringify({center:[14.25,46.39],zoom:11}));}});
  await page.goto(base);
  const peter=page.locator('#list-items [data-id="vetr-peter"]');
  await expect(peter).toBeVisible({timeout:45000});
  await page.waitForTimeout(1000);
  const center=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('mapView')??'null')?.center);
  const before=await center();
  await peter.click();
  await expect(page.locator('#site-name')).toHaveText('Sv. Peter');
  await page.waitForTimeout(1000);
  expect(await center()).toEqual(before);
  // A far station (after the divider): the map goes there.
  await page.locator('#site-close').click();
  const far=page.locator('#list-items > [data-divider] + li [data-id]').first();
  await far.click();
  await page.waitForTimeout(1500);
  expect(await center()).not.toEqual(before);
});
test('Zemljevid: phone sheet opens at peek height, the handle makes it full; layer tabs hide meanwhile',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  const peter=page.locator('.maplibregl-marker[title^="Sv. Peter"]');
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
  await expect(page.locator('#layers')).toBeVisible();
});
test('Zemljevid: desktop shows the station list as a column left of the map, without the switch',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  await page.goto(base);
  await expect(page.locator('#list-items [data-id="vetr-peter"]')).toBeVisible({timeout:45000});
  await expect(page.locator('#mode-toggle')).toBeHidden();
  expect((await page.locator('#list').boundingBox())!.width).toBe(320);
});
test('Zemljevid: wind layer is the default; with webcams on, wind markers hide and a camera on a station can be tapped; images load only when opened',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const errors:string[]=[],requests:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('request',request=>requests.push(request.url()));
  // Start zoomed in on Krvavec, where the ARSO camera and wind station share a spot.
  const cam=JSON.parse(readFileSync('public/webcams.json','utf8')).find((cam:{name:string})=>cam.name==='Krvavec');
  await page.addInitScript(([lat,lon])=>{if(!localStorage.getItem('mapView'))localStorage.setItem('mapView',JSON.stringify({center:[lon,lat],zoom:12}));},cam.location);
  await page.goto(base);
  await expect(page.locator('.maplibregl-marker[title^="Krvavec"]')).toBeVisible({timeout:45000});
  const button=page.getByRole('button',{name:'Kamere',exact:true});
  await expect(button).toHaveAttribute('aria-pressed','false');
  await page.waitForTimeout(1000);
  expect(requests.filter(url=>url.endsWith('/webcams.json'))).toHaveLength(0);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('.maplibregl-marker[title^="Krvavec"]')).toBeHidden();
  expect(requests.filter(url=>url.includes('KRVAVEC_dir'))).toHaveLength(0);
  // A real click: it fails if the station's arrow or label covers the camera.
  await page.getByRole('button',{name:'Spletna kamera: Krvavec'}).click();
  // Phones: it opens in the bottom sheet, not a bubble.
  const card=page.locator('#site');
  await expect(card.locator('#site-name')).toHaveText('Krvavec');
  await expect(page.locator('.maplibregl-popup')).toHaveCount(0);
  await expect(card.locator('#site-card img')).toHaveCount(cam.images.length);
  await expect(card.locator('#site-wind')).toBeHidden();
  expect(requests.some(url=>url.includes('KRVAVEC_dir'))).toBe(true);
  await page.locator('#site-close').click();
  await expect(card).toBeHidden();
  // Back to wind: stations take taps again; then cameras on again for the reload check.
  await page.getByRole('button',{name:'Veter',exact:true}).click();
  await expect(page.getByRole('button',{name:'Veter',exact:true})).toHaveAttribute('aria-pressed','true');
  await expect(button).toHaveAttribute('aria-pressed','false');
  await expect(page.getByRole('button',{name:'Spletna kamera: Krvavec'})).toHaveCount(0);
  await expect(page.locator('.maplibregl-marker[title^="Krvavec"]')).toBeVisible();
  await button.click();
  // The choice survives a reload.
  await page.reload();
  await expect(page.getByRole('button',{name:'Kamere',exact:true})).toHaveAttribute('aria-pressed','true');
  expect(errors).toEqual([]);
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
  await page.getByRole('button',{name:'Kamere',exact:true}).click();
  await page.getByRole('button',{name:'Spletna kamera: Triglavski dom na Kredarici',exact:true}).click();

  const card=page.locator('#site');
  const link=card.getByRole('link',{name:'Poglej spletno kamero',exact:true});
  await expect(card.locator('#site-name')).toHaveText('Triglavski dom na Kredarici');
  await expect(card.locator('#site-meta')).toHaveText('2515 m · Vir: Alpejadran');
  // Under the button: Alpejadran's logo, linking to its home page.
  await expect(card.locator('#site-thanks [data-source="alpejadran"]')).toBeVisible();
  await expect(card.locator('#site-thanks a:visible')).toHaveAttribute('href','https://alpejadran.si/');
  await expect(link).toHaveText('Poglej spletno kamero');
  await expect(link).toHaveAttribute('href','https://alpejadran.si/cam/Triglavski-dom-na-Kredarici-2515-m');
  await expect(link).toHaveAttribute('target','_blank');
  // No camera images, video or frames from Alpejadran (only our copy of its logo).
  await expect(card.locator('#site-card').locator('img, iframe, video')).toHaveCount(0);

  await page.locator('#site-close').click();
  await page.locator('#mode-toggle').click();
  await page.locator('#list-items').getByRole('button',{name:/Triglavski dom na Kredarici.*2515 m/}).click();
  await expect(link).toBeVisible();

  await page.locator('#site-close').click();
  await page.locator('#list-items').getByRole('button',{name:/Dom na Vogarju.*1054 m/}).click();
  await expect(card.locator('#site-name')).toHaveText('Dom na Vogarju');
  await expect(link).toHaveAttribute('href','https://alpejadran.si/cam/Dom-na-Vogarju-1054-m');
  expect(requests).toEqual([]);
});
test('Zemljevid: the camera layer reaches the Alpejadran camera in Croatia',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[14.347941,44.695104],zoom:12})));
  await page.goto(base);
  await page.getByRole('button',{name:'Kamere',exact:true}).click();
  await page.getByRole('button',{name:'Spletna kamera: Sveti Gaudent na Osorščici',exact:true}).click();
  await expect(page.locator('#site-meta')).toHaveText('274 m · Vir: Alpejadran');
  await expect(page.getByRole('link',{name:'Poglej spletno kamero',exact:true})).toHaveAttribute('href',
    'https://alpejadran.si/cam/Sveti-Gaudent-na-Osor%C5%A1%C4%8Dici-274-m');
});
test('Zemljevid: snow layer shows ARSO stations with snow as pills (depth, new snow); a tap opens its readings',async({page})=>{
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  // Fixed readings: live ones are often all 0.
  const at='2026-11-06T06:00:00.000Z',now=Date.now();
  const data=[
    {name:'Kredarica',location:[46.3794,13.8539],depth:{value:120,at},newSnow:{value:15,hours:24,at}},
    {name:'Ljubljana',location:[46.0658,14.5172],depth:{value:0,at},newSnow:{value:0,hours:12,at}},
    {name:'Vogel',location:[46.2639,13.8456],depth:null,newSnow:null},
  ];
  await page.route('**/api/source?key=snow',route=>route.fulfill({json:{data,fetchedAt:now,checkedAt:now,nextCheck:now+1800000,error:null}}));
  await page.goto(base);
  await expect(page.locator('.maplibregl-marker[title^="Krvavec"]')).toBeAttached({timeout:45000});
  const button=page.getByRole('button',{name:'Sneg',exact:true});
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed','true');
  const kredarica=page.getByRole('button',{name:'Kredarica · novi sneg 15 cm/24 h · snežna odeja 120 cm'});
  await expect(kredarica).toBeVisible();
  await expect(page.locator('.maplibregl-marker[title^="Krvavec"]')).toBeHidden();
  await expect(kredarica).toHaveText('120 cm+15'); // depth, and new snow in blue
  await expect(page.getByRole('button',{name:/^Vogel · /})).toHaveCount(0); // no readings
  await expect(page.getByRole('button',{name:/^Ljubljana · /})).toHaveCount(0);
  // A tap opens both readings with their times in the panel.
  await kredarica.dispatchEvent('click');
  const panel=page.locator('#site');
  await expect(panel.locator('#site-name')).toHaveText('Kredarica');
  await expect(panel.locator('#site-card tr')).toHaveCount(2);
  await expect(panel.locator('#site-card')).toContainText('15 cm/24 h');
  await expect(panel.locator('#site-meta').getByRole('link',{name:'ARSO',exact:true})).toHaveAttribute('href','https://vreme.arso.gov.si/sneg/tabela');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await page.getByRole('button',{name:'Veter',exact:true}).click();
  await expect(kredarica).toHaveCount(0);
  expect(errors).toEqual([]);
});
test('Zemljevid: snow layer shows avalanche danger by region; a region or its badge opens the bulletin',async({page})=>{
  await page.setViewportSize({width:1280,height:800});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  // Fixed bulletin: Savinjske Alpe split by height and time of day, Kamniške and Zahodne Julijske Alpe low; the rest unrated.
  const now=Date.now(),until=new Date(now+86400000).toISOString();
  const data={publishedAt:new Date(now-3600000).toISOString(),bulletins:[
    {regions:['SI-4'],validUntil:until,level:3,ratings:[{level:2,elevation:{below:'treeline'},period:'earlier'},{level:3,elevation:{above:'treeline'},period:'later'}],
      problems:[{type:'wet_snow',elevation:{above:'1800'},aspects:['S','SE'],period:'later'}],highlights:'Popoldne mokri plazovi',activity:'Ob otoplitvi …',snowpack:'',weather:'Toplo.',tendency:'',
      photos:[{url:'https://static.si.lawinen-warnung.eu/media_files/SI/test.webp',by:'Opazovalec',date:'2026-11-28',region:'SI-4',place:'Korošica'}]},
    {regions:['SI-3','SI-6'],validUntil:until,level:1,ratings:[{level:1,elevation:null,period:'all_day'}],problems:[],highlights:'',activity:'',snowpack:'',weather:'',tendency:'',photos:[]},
  ]};
  await page.route('**/api/source?key=avalanche',route=>route.fulfill({json:{data,fetchedAt:now,checkedAt:now,nextCheck:now+1800000,error:null}}));
  // Bordering services: Friuli has Kanin at 4 (in English); Carinthia and Styria are down, the rest still shows.
  const friuli={publishedAt:data.publishedAt,bulletins:[{regions:['IT-36-UD-04'],validUntil:until,level:4,ratings:[{level:4,elevation:null,period:'all_day'}],
    problems:[{type:'new_snow',elevation:{above:'1500'},aspects:[],period:'all_day'}],highlights:'Heavy snowfall.',activity:'Line one.\nLine two.',snowpack:'',weather:'',tendency:'',photos:[]}]};
  await page.route('**/api/source?key=avalanche%3AIT-36',route=>route.fulfill({json:{data:friuli,fetchedAt:now,checkedAt:now,nextCheck:now+1800000,error:null}}));
  await page.route(/api\/source\?key=avalanche%3AAT-0[26]/,route=>route.fulfill({status:502,body:'down'}));
  let photoLoaded=false;
  await page.route('**/media_files/SI/test.webp',route=>{photoLoaded=true;return route.fulfill({status:404});});
  await page.goto(base);
  await expect(page.locator('.maplibregl-marker[title^="Krvavec"]')).toBeAttached({timeout:45000});
  await page.getByRole('button',{name:'Sneg',exact:true}).click();
  expect(photoLoaded).toBe(false);
  const savinjske=page.getByRole('button',{name:'Nevarnost plazov: Savinjske Alpe in Koroška · 3 znatna'});
  await expect(savinjske).toBeVisible();
  await expect(page.getByRole('button',{name:/^Nevarnost plazov: Kamniške Alpe · 1 majhna/})).toBeVisible();
  await expect(page.getByRole('button',{name:/^Nevarnost plazov: /})).toHaveCount(3); // unrated regions: no badge
  await expect(page.locator('#avalanche-legend')).toBeVisible();
  await expect(page.locator('#list-items')).toContainText('Nevarnost plazov');
  await expect(page.locator('#list-items')).toContainText('Moker sneg nad 1800 m');
  // The badge opens the bulletin: highest level, the split, the problem with its slopes, the texts.
  await savinjske.click();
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
  // A tap on the region itself (beside its badge) opens it too.
  const box=(await savinjske.boundingBox())!;
  await page.mouse.click(box.x+box.width/2-30,box.y+box.height/2+15);
  await expect(panel.locator('#site-name')).toHaveText('Savinjske Alpe in Koroška');
  await page.locator('#site-close').click();
  // A bordering region has no badge or list row; tapping it opens its panel, linked to its own service.
  await expect(page.getByRole('button',{name:/^Nevarnost plazov: Kanin/})).toHaveCount(0);
  await expect(page.locator('#list-items')).not.toContainText('Kanin');
  // Reopen centred on Kanin (the Sneg layer is remembered), and tap the map's middle.
  await page.evaluate(()=>localStorage.setItem('mapView',JSON.stringify({center:[13.459,46.392],zoom:10})));
  await page.reload();
  await expect(page.getByRole('button',{name:/^Nevarnost plazov: Zahodne Julijske Alpe/})).toBeAttached({timeout:45000});
  await page.waitForTimeout(1500); // the region fill is drawn once the map style is in
  await page.mouse.click(640,400);
  await expect(panel.locator('#site-name')).toHaveText('Kanin');
  await expect(panel.locator('#site-meta')).toContainText('FVG · AINEVA');
  await expect(panel.locator('#site-card')).toContainText('4 · Velika');
  await expect(panel.locator('#site-card')).toContainText('Novi sneg');
  await expect(panel.locator('#site-card')).toContainText('v angleščini');
  await expect(panel.locator('#site-thanks')).toBeHidden(); // ARSO's thanks only on Slovenian regions
  await expect(panel.locator('#site-card [lang="en"]').first()).toContainText('Heavy snowfall.');
  await page.locator('#site-close').click();
  // Other layers: no regions, no legend.
  await page.getByRole('button',{name:'Veter',exact:true}).click();
  await expect(savinjske).toHaveCount(0);
  await expect(page.locator('#avalanche-legend')).toBeHidden();
  expect(errors).toEqual([]);
});
test('Zemljevid: rivers layer shows ARSO flows with a rating dot; tapping one opens its readings',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const errors:string[]=[];
  page.on('pageerror',error=>errors.push(error.message));
  const now=Date.now();
  const data=[
    {id:'3060',river:'Sava',place:'Litija',location:[46.0566,14.8226],observedAt:new Date(now).toISOString(),flow:612,rating:'velik pretok',level:250,temperature:8.1,floodFlows:[600,900,1200]},
    {id:'3200',river:'Sora',place:'Suha',location:[46.15,14.32],observedAt:new Date(now).toISOString(),flow:0.35,rating:'mali pretok',level:40,temperature:null,floodFlows:[]},
  ];
  await page.route('**/api/source?key=rivers',route=>route.fulfill({json:{data,fetchedAt:now,checkedAt:now,nextCheck:now+1800000,error:null}}));
  await page.addInitScript(()=>localStorage.setItem('mapView',JSON.stringify({center:[14.6,46.08],zoom:8.5})));
  await page.goto(base);
  await expect(page.locator('.maplibregl-marker[title^="Krvavec"]')).toBeAttached({timeout:45000});
  await expect(page.locator('#river-legend')).toBeHidden();
  await page.getByRole('button',{name:'Reke',exact:true}).click();
  await expect(page.locator('#river-legend')).toBeVisible();
  const litija=page.getByRole('button',{name:/^Sava · Litija · pretok 612 m³\/s/});
  await expect(litija).toBeVisible();
  await expect(litija.locator('.bg-red-600')).toHaveCount(1);
  await expect(page.getByRole('button',{name:/^Sora · Suha · pretok 0.35 m³\/s/}).locator('.bg-amber-400')).toHaveCount(1);
  await litija.click();
  await expect(page.locator('#site-name')).toHaveText('Sava · Litija');
  await expect(page.locator('#site-card tr')).toHaveCount(4);
  await expect(page.locator('#site-card')).toContainText('600 / 900 / 1200 m³/s');
  await page.locator('#site-close').click();
  await expect(page.locator('#site')).toBeHidden();
  expect(errors).toEqual([]);
});
test('Skytech site opens with its own history',async({page})=>{
  await page.goto(base);
  const site=page.locator('.maplibregl-marker[title^="Potoška gora"]');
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
test('Zemljevid: a link with the site name opens it; the address follows the open site',async({page,context})=>{
  await context.grantPermissions(['clipboard-read','clipboard-write']);
  await page.goto(`${base}/#sv-peter`);
  await expect(page.locator('#site-name')).toHaveText('Sv. Peter',{timeout:45000});
  await expect(page).toHaveURL(`${base}/#sv-peter`);
  // Desktop: the share button copies the link (browsers allow it on HTTPS or localhost only).
  if(await page.evaluate(()=>isSecureContext)) {
    await page.locator('#site-share').click();
    expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(`${base}/#sv-peter`);
  }
  // Names without diacritics: Potoška gora is #potoska-gora.
  await page.goto(`${base}/#potoska-gora`);
  await expect(page.locator('#site-name')).toHaveText('Potoška gora',{timeout:45000});
  await page.locator('#site-close').click();
  await expect(page).toHaveURL(`${base}/`);
});
