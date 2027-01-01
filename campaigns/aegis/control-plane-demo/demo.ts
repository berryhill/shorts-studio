import { test, createHumanCursor } from '@argo-video/cli';

test('control-plane-demo', async ({ page, narration, baseURL }) => {
  test.setTimeout(120_000);
  const origin = baseURL || 'http://127.0.0.1:8444';
  const canary = process.env.AEGIS_SANDBOX_CANARY || '';
  const queueItemId = process.env.AEGIS_SANDBOX_QUEUE_ITEM || 'q-aegis-verified-001';

  // Start on the real fail-closed Principal Authentication gate (signed out)
  await page.goto('/console', { waitUntil: 'networkidle' });
  const authHeading = page.locator('#authentication-title').first();
  await authHeading.waitFor({ state: 'visible', timeout: 20_000 });
  await page.waitForTimeout(450);

  await narration.startRecording(page);
  const cursor = await createHumanCursor(page, { seed: 'aegis-cp-01', size: 28 });

  // Scene 1: Fail-closed principal authentication gate
  narration.mark('m_gate');
  await cursor.moveTo(authHeading, { durationMs: 900 });
  const signInBtn = page.getByRole('button', { name: /Sign in as the Aegis principal/i }).first();
  if (await signInBtn.isVisible().catch(() => false)) {
    await cursor.moveTo(signInBtn, { durationMs: 950 });
  }
  await page.waitForTimeout(800);

  // Authenticate the isolated sandbox browser session via background POST (zero password rendered on screen)
  if (canary) {
    await page.request.post(`${origin}/console/login`, {
      headers: { origin },
      form: { password: canary },
    });
  }

  // Scene 2: Live Multi-Charter Graph Canvas (shorts-factory-v2 — literally this short's 4-node Graph!)
  await page.goto('/console/graphs?record_key=shorts-factory-v2%3A1', { waitUntil: 'networkidle' });
  const graphCanvas = page.locator('[data-graph-viewport]').first();
  await graphCanvas.waitFor({ state: 'visible', timeout: 20_000 });
  const graphFit = page.locator('[data-graph-fit]').first();
  if (await graphFit.isVisible().catch(() => false)) {
    await graphFit.click();
  }
  await graphCanvas.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);

  narration.mark('m_graph');
  const nodeCount = await page.locator('[data-graph-node]').count();
  for (let i = 0; i < Math.min(nodeCount, 4); i++) {
    const nodeBtn = page.locator(`[data-graph-node="${i}"]`).first();
    if (await nodeBtn.isVisible().catch(() => false)) {
      await cursor.moveTo(nodeBtn, { durationMs: 650 });
      await page.waitForTimeout(220);
    }
  }
  await page.waitForTimeout(600);

  // Scene 3: Click node live -> Inline Pinned Loop Canvas with bounded repair cycle
  narration.mark('m_loop');
  const authorNode = page.locator('[data-graph-node]', { hasText: /author_driver/i }).first();
  const targetNode = (await authorNode.isVisible().catch(() => false))
    ? authorNode
    : page.locator('[data-graph-node="1"]').first();
  await cursor.click(targetNode);
  await page.waitForTimeout(450);

  const loopDrawer = page.locator('#graph-loop-drawer').first();
  if (await loopDrawer.isVisible().catch(() => false)) {
    await loopDrawer.scrollIntoViewIfNeeded();
    await page.waitForTimeout(350);
    const loopFit = loopDrawer.locator('[data-embedded-loop-fit]').first();
    if (await loopFit.isVisible().catch(() => false)) {
      await loopFit.click();
      await page.waitForTimeout(300);
    }
    const loopSteps = loopDrawer.locator('[data-embedded-loop-step]');
    const stepTotal = await loopSteps.count();
    for (const idx of [0, Math.min(2, stepTotal - 1), Math.max(0, stepTotal - 1)]) {
      const st = loopSteps.nth(idx);
      if (await st.isVisible().catch(() => false)) {
        await cursor.moveTo(st, { durationMs: 650 });
        await page.waitForTimeout(250);
      }
    }
  }
  await page.waitForTimeout(700);

  // Scene 4: Standalone Charter v2 Trust Stanza -> Encrypted Credentials Vault (metadata-only)
  await page.goto('/console/charters?record_key=ch-shorts-author%3A1', { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  narration.mark('m_charter_vault');
  const stanzaCard = page.locator('[data-stanza-id]').first();
  if (await stanzaCard.isVisible().catch(() => false)) {
    await stanzaCard.scrollIntoViewIfNeeded();
    await cursor.moveTo(stanzaCard, { durationMs: 900 });
  }
  await page.waitForTimeout(950);

  await page.goto('/console/credentials', { waitUntil: 'networkidle' });
  await page.waitForTimeout(250);
  const firstCred = page.locator('a[data-detail-link]').first();
  if (await firstCred.isVisible().catch(() => false)) {
    await cursor.click(firstCred);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(450);
    const credInspector = page.locator('#console-inspector').first();
    if (await credInspector.isVisible().catch(() => false)) {
      await cursor.moveTo(credInspector, { durationMs: 900 });
    }
  }
  await page.waitForTimeout(1000);

  // Scene 5: Execution Queue -> Verified SUCCEEDED detail & Independent Verifier Receipts
  await page.goto('/console/queue', { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);
  narration.mark('m_queue_receipts');
  const queueLink = page.locator(`#record-${queueItemId}`).first();
  const fallbackQueueLink = page.locator('a.op-row').first();
  const qTarget = (await queueLink.isVisible().catch(() => false)) ? queueLink : fallbackQueueLink;
  if (await qTarget.isVisible().catch(() => false)) {
    await cursor.moveTo(qTarget, { durationMs: 750 });
    await page.waitForTimeout(450);
    await cursor.click(qTarget);
    await page.waitForLoadState('networkidle');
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
  await page.waitForTimeout(950);

  // Scene 6: Meta outro back on the Multi-Charter Graph Canvas
  await page.goto('/console/graphs?record_key=shorts-factory-v2%3A1', { waitUntil: 'networkidle' });
  const outroCanvas = page.locator('[data-graph-viewport]').first();
  if (await outroCanvas.isVisible().catch(() => false)) {
    const outroFit = page.locator('[data-graph-fit]').first();
    if (await outroFit.isVisible().catch(() => false)) {
      await outroFit.click();
    }
    await outroCanvas.scrollIntoViewIfNeeded();
  }
  await page.waitForTimeout(250);
  narration.mark('m_outro');
  const outroNode = page.locator('[data-graph-node="2"]').first();
  if (await outroNode.isVisible().catch(() => false)) {
    await cursor.moveTo(outroNode, { durationMs: 1100 });
  }
  await page.waitForTimeout(2200);

  await cursor.dispose();
});
