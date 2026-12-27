/* Optional README capture and browser checks; no runtime dependency. */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const site = path.join(root, 'docs');
const output = path.join(root, 'assets');
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.txt': 'text/plain', '.svg': 'image/svg+xml' };

async function main() {
  await fs.mkdir(output, { recursive: true });
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://local').pathname);
      const filename = path.resolve(site, `.${pathname.endsWith('/') ? `${pathname}index.html` : pathname}`);
      if (!filename.startsWith(`${site}${path.sep}`)) { response.writeHead(403).end(); return; }
      const body = await fs.readFile(filename);
      response.setHeader('content-type', types[path.extname(filename)] || 'application/octet-stream');
      response.end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      ...(process.env.CHROMIUM_EXECUTABLE_PATH ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH } : {}),
    });
    const checks = [];
    for (const scheme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, colorScheme: scheme });
      const requests = [];
      const errors = [];
      page.on('request', (request) => requests.push(request.url()));
      page.on('pageerror', (error) => errors.push(error.message));
      await page.goto(url);
      await page.locator('#palindromes[aria-busy="false"]').waitFor();
      const count = await page.locator('#palindromes li').count();
      assert.ok(count > 0);
      const colors = await page.evaluate(() => {
        const ratio = (foreground, background) => {
          const luminance = (rgb) => rgb.match(/[\d.]+/g).slice(0, 3).map(Number)
            .map((channel) => { const s = channel / 255; return s <= .04045 ? s / 12.92 : ((s + .055) / 1.055) ** 2.4; })
            .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index], 0);
          const a = luminance(foreground), b = luminance(background);
          return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        };
        const html = getComputedStyle(document.documentElement);
        const input = getComputedStyle(document.querySelector('input'));
        const card = getComputedStyle(document.querySelector('li'));
        return {
          text: ratio(html.color, html.backgroundColor),
          muted: ratio(getComputedStyle(document.querySelector('.results')).color, html.backgroundColor),
          accent: ratio(getComputedStyle(document.querySelector('.eyebrow')).color, html.backgroundColor),
          input: ratio(input.color, input.backgroundColor),
          placeholder: ratio(getComputedStyle(document.querySelector('input'), '::placeholder').color, input.backgroundColor),
          inputBorder: ratio(input.borderTopColor, input.backgroundColor),
          card: ratio(card.color, card.backgroundColor),
        };
      });
      for (const [name, contrast] of Object.entries(colors)) assert.ok(contrast >= (name === 'inputBorder' ? 3 : 4.5), `${scheme} ${name}: ${contrast}`);
      await page.screenshot({ path: path.join(output, `preview-${scheme}.png`) });
      await page.keyboard.press('Tab');
      assert.equal(await page.locator('#search').evaluate((input) => input === document.activeElement), true);
      const focus = await page.locator('#search').evaluate((input) => getComputedStyle(input).outlineWidth);
      assert.equal(focus, '3px');
      await page.keyboard.type('roma');
      const filtered = await page.locator('#palindromes li').count();
      assert.ok(filtered > 0 && filtered < count);
      await page.locator('#search').fill('');
      assert.equal(await page.locator('#palindromes li').count(), count);
      const widths = [];
      for (const width of [320, 390, 1280]) {
        await page.setViewportSize({ width, height: 820 });
        for (const textScale of [100, 200]) {
          await page.evaluate((percent) => { document.documentElement.style.fontSize = `${percent}%`; }, textScale);
          const overflow = await page.evaluate(() => {
            const heading = document.querySelector('h1');
            return {
              heading: heading.scrollWidth > heading.clientWidth,
              page: document.documentElement.scrollWidth > innerWidth,
            };
          });
          assert.ok(!overflow.heading, `${scheme} ${width}px ${textScale}% title overflows`);
          assert.ok(!overflow.page, `${scheme} ${width}px ${textScale}% text overflows`);
          widths.push({ width, textScale });
        }
        await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
        if (width === 320 && scheme === 'light') await page.screenshot({ path: path.join(output, 'preview-mobile.png') });
      }
      assert.deepEqual(errors, []);
      assert.ok(requests.every((request) => request.startsWith(url)));
      checks.push({ scheme, count, searchResults: filtered, colors, widths, pageErrors: errors });
      await page.close();
    }
    console.log(JSON.stringify({ browser: browser.version(), checks }, null, 2));
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
