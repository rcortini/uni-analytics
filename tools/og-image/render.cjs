// Re-render web/og-image.png (the LinkedIn/Open Graph preview, 1200x627) from card.html.
// Usage: node tools/og-image/render.cjs   (needs Playwright with Chromium)
const path = require('path');
const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 627 } });
  await page.goto('file://' + path.join(__dirname, 'card.html'));
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(__dirname, '../../web/og-image.png') });
  await browser.close();
})();
