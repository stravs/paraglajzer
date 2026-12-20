import { test,expect } from '@playwright/test';
const base=process.env.TEST_URL||'http://172.17.0.2:4324';
test('shots',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.goto(base);
  await expect(page.locator('.map-marker[title^="Sv. Peter"]')).toBeAttached({timeout:45000});
  await page.locator('#mode-toggle').click();
  await page.screenshot({path:test.info().outputPath('d-wind.png')});
});
