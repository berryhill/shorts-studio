import { test, createHumanCursor } from '@argo-video/cli';

test('control-plane-demo', async ({ page, narration, baseURL }) => {
  test.setTimeout(120_000);
  const origin = baseURL || 'http://127.0.0.1:8444';
  const canary = process.env.AEGIS_SANDBOX_CANARY || '';
  const queueItemId = process.env.AEGIS_SANDBOX_QUEUE_ITEM || 'q-aegis-verified-001';

  // Scene 1 setup: real unauthenticated fail-closed Principal Gate
  await page.goto('/console', { waitUntil: 'domcontentloaded' });
  const authHeading = page.locator('#authentication-title').first();
  await authHeading.waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForTimeout(350);

  await narration.startRecording(page);
  const cursor = await createHumanCursor(page, { seed: 'aegis-cp-02', size: 28 });

  // Scene 1: Fail-closed principal authentication gate
  narration.mark('m_gate');
  await cursor.moveTo(authHeading, { durationMs: 850 });
  const signInBtn = page.getByRole('button', { name: /Sign in as the Aegis principal/i }).first();
  if (await signInBtn.isVisible().catch(() => false)) {
    await cursor.moveTo(signInBtn, { durationMs: 900 });
  }
  await page.waitForTimeout(900);

  // Authenticate sandbox browser session via background POST (zero password ever filmed)
  if (canary) {
    await page.request.post(`${origin}/console/login`, {
      headers: { origin },
      form: { password: canary },
    });
  }

  // Scene 2: Live Multi-Charter Graph Canvas (shorts-factory-v2)
  await page.goto('/console/graphs?record_key=shorts-factory-v2%3A1', { waitUntil: 'domcontentloaded' });
  const graphCanvas = page.locator('[data-graph-viewport]').first();
  await graphCanvas.waitFor({ state: 'visible', timeout: 20_000 });
  const graphFit = page.locator('[data-graph-fit]').first();
  if (await graphFit.isVisible().catch(() => false)) {
    await graphFit.click();
  }
  await graphCanvas.scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);

  narration.mark('m_graph');
  const nodeCount = await page.locator('[data-graph-node]').count();
  for (let i = 0; i < Math.min(nodeCount, 4); i++) {
    const nodeBtn = page.locator(`[data-graph-node="${i}"]`).first();
    if (await nodeBtn.isVisible().catch(() => false)) {
      await cursor.moveTo(nodeBtn, { durationMs: 600 });
      await page.waitForTimeout(200);
    }
  }
  await page.waitForTimeout(700);

  // Scene 3: Click author_driver node live -> Inline Pinned Loop Canvas
  const authorNode = page.locator('[data-graph-node]', { hasText: /author_driver/i }).first();
  const targetNode = (await authorNode.isVisible().catch(() => false))
    ? authorNode
    : page.locator('[data-graph-node="1"]').first();
  await cursor.click(targetNode);
  await page.waitForTimeout(350);

  const loopDrawer = page.locator('#graph-loop-drawer').first();
  if (await loopDrawer.isVisible().catch(() => false)) {
    await loopDrawer.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    const loopFit = loopDrawer.locator('[data-embedded-loop-fit]').first();
    if (await loopFit.isVisible().catch(() => false)) {
      await loopFit.click();
      await page.waitForTimeout(200);
    }
  }
  narration.mark('m_loop');
  if (await loopDrawer.isVisible().catch(() => false)) {
    const loopSteps = loopDrawer.locator('[data-embedded-loop-step]');
    const stepTotal = await loopSteps.count();
    for (const idx of [0, Math.min(3, stepTotal - 1), Math.max(0, stepTotal - 1)]) {
      const st = loopSteps.nth(idx);
      if (await st.isVisible().catch(() => false)) {
        await cursor.moveTo(st, { durationMs: 700 });
        await page.waitForTimeout(280);
      }
    }
  }
  await page.waitForTimeout(1000);

  // Scene 4: Standalone Charter v2 Trust Stanza -> Encrypted Credentials Vault (metadata-only)
  await page.goto('/console/charters?record_key=ch-shorts-author%3A1', { waitUntil: 'domcontentloaded' });
  const stanzaCard = page.locator('[data-stanza-id]').first();
  await stanzaCard.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  await stanzaCard.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(200);
  narration.mark('m_charter_vault');
  if (await stanzaCard.isVisible().catch(() => false)) {
    await cursor.moveTo(stanzaCard, { durationMs: 850 });
  }
  await page.waitForTimeout(1150);

  await page.goto('/console/credentials', { waitUntil: 'domcontentloaded' });
  const credLink = page.locator('#surface-list tbody tr:first-child a').first();
  await credLink.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  if (await credLink.isVisible().catch(() => false)) {
    const href = await credLink.getAttribute('href');
    await cursor.moveTo(credLink, { durationMs: 550 });
    if (href) {
      await page.goto(href.split('#')[0], { waitUntil: 'domcontentloaded' });
    } else {
      await cursor.click(credLink);
    }
    await page.waitForTimeout(350);
    const credVersions = page.locator('#console-inspector .credential-versions').first();
    if (await credVersions.isVisible().catch(() => false)) {
      await cursor.moveTo(credVersions, { durationMs: 750 });
    }
  }
  await page.waitForTimeout(1100);

  // Scene 5: Execution Queue -> Verified SUCCEEDED detail & Independent Verifier Receipts
  await page.goto('/console/queue', { waitUntil: 'domcontentloaded' });
  const queueLink = page.locator(`#record-${queueItemId}`).first();
  const fallbackQueueLink = page.locator('a.op-row').first();
  await fallbackQueueLink.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(200);
  narration.mark('m_queue_receipts');
  const qTarget = (await queueLink.isVisible().catch(() => false)) ? queueLink : fallbackQueueLink;
  if (await qTarget.isVisible().catch(() => false)) {
    await cursor.moveTo(qTarget, { durationMs: 700 });
    await page.waitForTimeout(550);
    await cursor.click(qTarget);
    await page.waitForLoadState('domcontentloaded');
    await page.waitForTimeout(550);
    const evidenceTab = page.locator('[data-queue-tab="evidence"]').first();
    if (await evidenceTab.isVisible().catch(() => false)) {
      await evidenceTab.scrollIntoViewIfNeeded();
      await cursor.click(evidenceTab);
      await page.waitForTimeout(450);
      const evidenceRegion = page.locator('#console-queue-evidence').first();
      if (await evidenceRegion.isVisible().catch(() => false)) {
        await cursor.moveTo(evidenceRegion, { durationMs: 850 });
      }
    }
  }
  await page.waitForTimeout(1200);

  // Scene 6: Meta outro back on the Multi-Charter Graph Canvas (generous 4s live footage)
  await page.goto('/console/graphs?record_key=shorts-factory-v2%3A1', { waitUntil: 'domcontentloaded' });
  const outroCanvas = page.locator('[data-graph-viewport]').first();
  await outroCanvas.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
  const outroFit = page.locator('[data-graph-fit]').first();
  if (await outroFit.isVisible().catch(() => false)) {
    await outroFit.click();
  }
  await outroCanvas.scrollIntoViewIfNeeded().catch(() => {});
  await page.waitForTimeout(250);

  narration.mark('m_outro');
  for (const idx of [1, 2, 3]) {
    const n = page.locator(`[data-graph-node="${idx}"]`).first();
    if (await n.isVisible().catch(() => false)) {
      await cursor.moveTo(n, { durationMs: 750 });
      await page.waitForTimeout(300);
    }
  }
  await page.waitForTimeout(1600);

  await cursor.dispose();
});
