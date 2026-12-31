/* Optional offline regression checks. Build first with python3 build.py. */
const assert = require('node:assert/strict');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {chromium, firefox, webkit} = require('playwright');
const engines = {chromium, firefox, webkit};
const engine = process.argv[2] || 'chromium';
const file = name => pathToFileURL(path.resolve(__dirname, '../docs', name)).href;
const atlas = file('index.html');
const errors = [];

async function settled(page) {
  await page.waitForSelector('body.ready');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function selected(page, id, cards) {
  const selector = cards ? '.mcard > button[aria-expanded=true]' : '#canvas .on';
  const button = page.locator(selector);
  await page.waitForFunction(([selector, id]) => {
    const b = document.querySelector(selector);
    return b && (b.dataset.id || b.dataset.def) === id;
  }, [selector, id]);
  assert.equal(await button.count(), 1);
  assert(await button.isVisible(), id);
  const position = await button.boundingBox();
  const top = cards ? (await page.locator('.cardbar').boundingBox()).height : 0;
  assert(position.y >= top - 1 && position.y + position.height <= page.viewportSize().height + 1, id + ' is off screen');
  assert.equal(new URL(page.url()).hash, '#' + id);
  if (!cards) {
    const clipped = await page.locator('#cap').evaluate(cap => {
      const bounds = cap.getBoundingClientRect();
      return [...cap.querySelectorAll('*')].some(element => {
        const r = element.getBoundingClientRect();
        return r.height && (r.bottom > bounds.bottom + 1 || r.right > bounds.right + 1);
      });
    });
    assert(!clipped, id + ' is clipped in the poster caption');
  }
}

async function voting(page) {
  const fmt = n => n.toLocaleString('en-US');
  await page.locator('#votes summary').click();
  for (const [stage, total, positive, majority, kept] of [
    ['abstract', 8340, 1407, 1023, 601], ['full', 647, 261, 344, 219]
  ]) {
    await page.click('#' + stage);
    const rows = await page.locator('#rows tr').evaluateAll(nodes =>
      nodes.map(tr => [...tr.cells].slice(0, 3).map(c => Number(c.textContent.replaceAll(',', '')))));
    assert.deepEqual(rows.map(r => r[0]), [0,1,2,3,4,5,6,7,8,9]);
    const sum = (start, col) => rows.slice(start).reduce((s, row) => s + row[col], 0);
    assert.deepEqual([sum(0,1), sum(0,2), sum(5,1), sum(5,2)], [total, positive, majority, kept]);
    for (let k = 1; k <= 9; k++) {
      await page.selectOption('#cut', String(k));
      const retained = sum(k,2), workload = sum(k,1);
      assert.deepEqual(await page.locator('.stats strong').allTextContents(),
        [retained, positive - retained - rows[0][2], rows[0][2]].map(fmt));
      assert((await page.textContent('#workload')).includes(fmt(workload) + ' of ' + fmt(total)));
      if (k !== 5) {
        const suffix = k < 5 ? ' more' : ' fewer';
        assert((await page.textContent('#delta')).includes(fmt(Math.abs(workload - majority)) + suffix));
        assert((await page.textContent('#detail')).includes(fmt(Math.abs(retained - kept)) + suffix));
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    }
  }
}

(async () => {
  const browser = await engines[engine].launch();
  try {
    const page = await browser.newPage({viewport: {width: 1366, height: 768}, reducedMotion: 'reduce'});
    page.setDefaultTimeout(7500);
    page.on('pageerror', e => errors.push(e.message));
    await page.route(/^https?:/, route => {
      errors.push('Unexpected request ' + route.request().url());
      return route.abort();
    });
    await page.goto(atlas);
    await settled(page);
    const ids = await page.locator('.chip,.pill').evaluateAll(nodes => nodes.map(n => n.dataset.id || n.dataset.def));
    assert.equal(new Set(ids).size, ids.length);
    assert(ids.includes('B5') && ids.includes('datatiers'));
    for (const [width, height] of [[1366, 768], [390, 844]]) {
      await page.setViewportSize({width, height});
      const cards = width < 760;
      for (const id of ids) {
        await page.goto(atlas + '#' + id);
        await settled(page);
        await selected(page, id, cards);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, id);
      }
      for (const [id, hash] of [['E7', ''], ['E8', '#copies'], ['H4', '#work']]) {
        await page.goto(atlas + '#' + id);
        await settled(page);
        await page.click((cards ? '.mcard' : '#cap') + ' a[href^="votes.html"]');
        await page.waitForURL(file('votes.html') + hash);
        if (hash) assert(await page.locator(hash).isVisible());
        else await voting(page);
        await page.goBack();
        await settled(page);
        await selected(page, id, cards);
      }
    }

    // A reader who switched to cards on a laptop can visit an example and return to it.
    await page.setViewportSize({width: 1280, height: 720});
    await page.goto(file('essay.html'));
    await page.goto(atlas + '#B5');
    await settled(page);
    await selected(page, 'B5', false);
    await page.click('#mtoggle');
    await selected(page, 'B5', true);
    await page.click('.mcard a[href^="paths.html#paper/replicates/"]');
    await settled(page);
    await page.goBack();
    await settled(page);
    await selected(page, 'B5', true);

    // A cold entry, a defence, browser Back, both views, and a numbered citation.
    await page.setViewportSize({width: 390, height: 844});
    await page.goto(file('essay.html'));
    await page.goto(atlas + '#B5');
    await settled(page);
    await selected(page, 'B5', true);
    await page.click('.mcard [data-jump-def="brief"]');
    await selected(page, 'brief', true);
    await page.goBack();
    await settled(page);
    await selected(page, 'B5', true);
    await page.click('[data-view="poster"]');
    await selected(page, 'B5', false);
    await page.click('[data-view="cards"]:visible');
    await selected(page, 'B5', true);
    const ref = page.locator('.mcard a[href^="#ref-"]').first();
    const target = await ref.getAttribute('href');
    await ref.click();
    assert(await page.locator(target).evaluate(el => el.getBoundingClientRect().top < innerHeight));
    await page.goBack();
    await settled(page);
    await selected(page, 'B5', true);

    // Every example uses the same IDs as the poster and cards.
    await page.click('.mcard a[href^="paths.html#paper/replicates/"]');
    await settled(page);
    assert.match(page.url(), /paths\.html#paper\/replicates\/0$/);
    assert.equal(await page.locator('.sbtn[aria-pressed=true]').count(), 1);
    await page.click('[data-step="3"]');
    assert(await page.locator('.dtag[href^="index.html#"]').count());
    await page.click('a[href="index.html#B5"]');
    await settled(page);
    await selected(page, 'B5', true);

    await page.click('.filterlink');
    await page.click('[data-mf="data"]');
    await page.locator('.mcard [data-id="I1"]').press('Enter');
    await selected(page, 'I1', true);
    await page.keyboard.press('ArrowRight');
    await selected(page, 'I2', true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.mcard.expanded').count(), 0);
    assert(!new URL(page.url()).hash);
    assert(await page.locator('[data-mf="data"][aria-pressed=true]').isVisible());

    // Invalid fragments must leave the page usable.
    for (const fragment of ['#%E0%A4%A', '#constructor', '#missing']) {
      await page.goto(atlas + fragment);
      await settled(page);
      assert.equal(await page.locator('.mcard.expanded').count(), 0);
    }
    assert.deepEqual(errors, []);
    console.log(engine, ids.length, 'risks and defences and all 18 voting settings passed in both layouts, including navigation, Back, references and keyboard checks.');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
