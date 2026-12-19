import { test,expect } from '@playwright/test';

// Run against a production build on localhost or HTTPS, where service workers are available.
const base=process.env.SITE_URL||'http://localhost:4325';

test('wind and list work while the map engine is unavailable',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.route('**/_astro/map.*.js',route=>route.abort());
  await page.goto(base);
  await expect(page.locator('#early-wind button').first()).toBeVisible({timeout:20000});
  await expect(page.locator('#terrain')).toHaveJSProperty('complete',true);
  await expect(page.locator('.maplibregl-canvas')).toHaveCount(0);
  await page.locator('#mode-toggle').click();
  await expect(page.locator('#list-items')).toContainText('Sv. Peter');
  await expect(page.locator('#list-items')).toContainText('m/s');
});

test('saved wind, relief and list survive an offline reload without HTTP cache',async({page,context})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  await expect(page.locator('[title^="Sv. Peter · veter"]').first()).toBeAttached({timeout:30000});
  await page.evaluate(async()=>{await navigator.serviceWorker.ready;});
  const session=await context.newCDPSession(page);
  await session.send('Network.clearBrowserCache');
  await context.setOffline(true);
  await page.reload({waitUntil:'domcontentloaded'});
  await expect(page.locator('#saved-status')).toContainText('Shranjene meritve');
  await expect.poll(()=>page.locator('#terrain').evaluate(e=>(e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await page.locator('#mode-toggle').click();
  await expect(page.locator('#list-items')).toContainText('Sv. Peter');
  await context.setOffline(false);
  await expect(page.locator('#saved-status')).toBeEmpty({timeout:20000});
});
