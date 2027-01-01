import { test, createHumanCursor } from '@argo-video/cli';

test('control-plane-demo', async ({ page, narration, baseURL }) => {
  test.setTimeout(120_000);
  const origin = baseURL || 'http://127.0.0.1:8444';
  const canary = process.env.AEGIS_SANDBOX_CANARY || '';
  const queueItemId = process.env.AEGIS_SANDBOX_QUEUE_ITEM || 'q-aegis-verified-001';

  // Authenticate the isolated sandbox browser session BEFORE recording starts (zero password ever filmed)
  if (canary) {
    await page.request.post(`${origin}/console/login`, {
      headers: { origin },
      form: { password: canary },
    });
  }

  // Open live Multi-Charter Graph Canvas at y=0 so the full left sidebar is visible from frame 0
  await page.goto('/console/graphs?record_key=shorts-factory-v2%3A1', { waitUntil: 'domcontentloaded' });
  const graphCanvas = page.locator('[data-graph-viewport]').first();
  await graphCanvas.waitFor({ state: 'visible', timeout: 20_000 });
  const graphFit = page.locator('[data-graph-fit]').first();
  if (await graphFit.isVisible().catch(() => false)) {
    await graphFit.click();
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(350);

  await narration.startRecording(page);
  const cursor = await createHumanCursor(page, { seed: 'aegis-v2-story', size: 28 });

  // Scene 1: Full Console (left sidebar visible) + 4-node workflow graph
  narration.mark('m_hook_graph');
  const nodeCount = await page.locator('[data-graph-node]').count();
  for (let i = 0; i < Math.min(nodeCount, 4); i++) {
    const nodeBtn = page.locator(`[data-graph-node="${i}"]`).first();
    if (await nodeBtn.isVisible().catch(() => false)) {
      await cursor.moveTo(nodeBtn, { durationMs: 650 });
      await page.waitForTimeout(180);
    }
  }
  await page.waitForTimeout(550);

  // Scene 2: Click Loops in left sidebar -> isolated step Loop Canvas with bounded retry limits at y=0
  const loopsNav = page.locator('nav.nav-rail a[data-route="loops"]').first();
  if (await loopsNav.isVisible().catch(() => false)) {
    await cursor.moveTo(loopsNav, { durationMs: 450 });
  }
  await page.goto('/console/loops?record_key=shorts-author-driver%3A1', { waitUntil: 'domcontentloaded' });
  const loopCanvas = page.locator('[data-loop-viewport], .loop-canvas-viewport, .loop-viewport').first();
  await loopCanvas.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  const loopFit = page.locator('[data-loop-fit]').first();
  if (await loopFit.isVisible().catch(() => false)) {
    await loopFit.click();
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);

  narration.mark('m_step_loop');
  const loopNodes = page.locator('[data-loop-step], .loop-node, .loop-svg-node');
  const lCount = await loopNodes.count();
  for (const idx of [0, Math.min(2, lCount - 1), Math.max(0, lCount - 1)]) {
    const el = loopNodes.nth(idx);
    if (await el.isVisible().catch(() => false)) {
      await cursor.moveTo(el, { durationMs: 650 });
      await page.waitForTimeout(200);
    }
  }
  await page.waitForTimeout(700);

  // Scene 3: Click Charters in left sidebar -> exact tools, files, and runtimes at y=0
  const chartersNav = page.locator('nav.nav-rail a[data-route="charters"]').first();
  if (await chartersNav.isVisible().catch(() => false)) {
    await cursor.moveTo(chartersNav, { durationMs: 450 });
  }
  await page.goto('/console/charters?record_key=ch-shorts-author%3A1', { waitUntil: 'domcontentloaded' });
  const stanzaCard = page.locator('[data-stanza-id]').first();
  await stanzaCard.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);

  narration.mark('m_charter_rules');
  if (await stanzaCard.isVisible().catch(() => false)) {
    await cursor.moveTo(stanzaCard, { durationMs: 950 });
  }
  await page.waitForTimeout(1600);

  // Scene 4: Click Credentials in left sidebar -> encrypted vault the model never sees at y=0
  const credsNav = page.locator('nav.nav-rail a[data-route="credentials"]').first();
  if (await credsNav.isVisible().catch(() => false)) {
    await cursor.moveTo(credsNav, { durationMs: 450 });
  }
  await page.goto('/console/credentials', { waitUntil: 'domcontentloaded' });
  const credTable = page.locator('#surface-list').first();
  await credTable.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);

  narration.mark('m_secret_vault');
  const firstCred = page.locator('#surface-list tbody tr:first-child a').first();
  if (await firstCred.isVisible().catch(() => false)) {
    await cursor.moveTo(firstCred, { durationMs: 750 });
    await page.waitForTimeout(300);
  }
  const credNotice = page.locator('#console-inspector').first();
  if (await credNotice.isVisible().catch(() => false)) {
    await cursor.moveTo(credNotice, { durationMs: 800 });
  }
  await page.waitForTimeout(1000);

  // Scene 5: Click Execution Queue in left sidebar -> green SUCCEEDED run & independent verified outcome card at y=0
  const queueNav = page.locator('nav.nav-rail a[data-route="queue"]').first();
  if (await queueNav.isVisible().catch(() => false)) {
    await cursor.moveTo(queueNav, { durationMs: 450 });
  }
  await page.goto('/console/queue', { waitUntil: 'domcontentloaded' });
  const qLink = page.locator(`#record-${queueItemId}`).first();
  const fallbackQ = page.locator('a.op-row').first();
  await fallbackQ.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);

  narration.mark('m_queue_checks');
  const qTarget = (await qLink.isVisible().catch(() => false)) ? qLink : fallbackQ;
  if (await qTarget.isVisible().catch(() => false)) {
    await cursor.moveTo(qTarget, { durationMs: 750 });
    await page.waitForTimeout(550);
    await cursor.click(qTarget);
    await page.waitForLoadState('domcontentloaded');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    const outcomeCard = page.locator('[data-queue-outcome]').first();
    if (await outcomeCard.isVisible().catch(() => false)) {
      await cursor.moveTo(outcomeCard, { durationMs: 850 });
    }
  }
  await page.waitForTimeout(1100);

  // Scene 6: Click Graphs in left sidebar -> clean hero outro on shorts-factory-v2 with full left sidebar visible
  const graphsNav = page.locator('nav.nav-rail a[data-route="graphs"]').first();
  if (await graphsNav.isVisible().catch(() => false)) {
    await cursor.moveTo(graphsNav, { durationMs: 450 });
  }
  await page.goto('/console/graphs?record_key=shorts-factory-v2%3A1', { waitUntil: 'domcontentloaded' });
  const outroCanvas = page.locator('[data-graph-viewport]').first();
  await outroCanvas.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  const outroFit = page.locator('[data-graph-fit]').first();
  if (await outroFit.isVisible().catch(() => false)) {
    await outroFit.click();
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(250);

  narration.mark('m_outro');
  const authorNode = page.locator('[data-graph-node]', { hasText: /author_driver/i }).first();
  if (await authorNode.isVisible().catch(() => false)) {
    await cursor.click(authorNode);
    await page.waitForTimeout(450);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  const verifyNode = page.locator('[data-graph-node="3"]').first();
  if (await verifyNode.isVisible().catch(() => false)) {
    await cursor.moveTo(verifyNode, { durationMs: 950 });
  }
  await page.waitForTimeout(1800);

  await cursor.dispose();
});
