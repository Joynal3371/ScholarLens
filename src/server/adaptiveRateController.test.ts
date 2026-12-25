import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  AdaptiveRateController,
  AdaptiveRateStateStore,
  DEFAULT_SCHOLAR_DIRECT_PROFILE,
} from './adaptiveRateController';

test('AdaptiveRateController slows down multiplicatively on 429, rotates browser headers, and recovers via half-open canary', async () => {
  let clock = Date.UTC(2026, 11, 24, 4, 0, 0);
  const controller = new AdaptiveRateController({
    profile: {
      ...DEFAULT_SCHOLAR_DIRECT_PROFILE,
      minDelayMs: 1500,
      baseDelayMs: 2000,
      maxDelayMs: 12000,
      baseCooldownMs: 10 * 60 * 1000,
      maxCooldownMs: 60 * 60 * 1000,
      successStreakToSpeedUp: 2,
      slowLatencyThresholdMs: 3000,
    },
    now: () => clock,
    random: () => 0,
  });

  const initialUa = controller.getBrowserHeaders()['User-Agent'];
  assert.equal(controller.getState(), 'closed');
  assert.equal(controller.getCurrentDelayMs(), 2000);

  // Trigger a 429 rate limit
  controller.recordRateLimit();
  assert.equal(controller.getState(), 'open');
  assert.equal(controller.isBlocked(), true);
  assert.equal(controller.getCurrentDelayMs(), 4000);
  assert.notEqual(
    controller.getBrowserHeaders()['User-Agent'],
    initialUa,
    'Header profile should rotate cleanly after a block'
  );
  assert.equal(
    controller.getAdaptiveRefreshWindowMs(),
    3 * 60 * 60 * 1000,
    'Refresh window should widen to 3h while blocked'
  );

  // While open, no slots are allowed
  const blockedSlot = await controller.tryAcquireSlot();
  assert.equal(blockedSlot.allowed, false);

  // Advance past cooldown -> half-open permits exactly one canary probe
  clock += 10 * 60 * 1000 + 1;
  assert.equal(controller.getState(), 'half-open');
  const canary1 = await controller.tryAcquireSlot();
  assert.deepEqual(canary1, { allowed: true, isCanary: true });
  const canary2 = await controller.tryAcquireSlot();
  assert.equal(canary2.allowed, false, 'Only one canary probe may run at a time');

  // Canary succeeds -> circuit closes, delay decays gently on success streak
  controller.recordSuccess(800);
  assert.equal(controller.getState(), 'closed');
  assert.equal(controller.getCurrentDelayMs(), 4000);
  controller.recordSuccess(700);
  assert.equal(controller.getCurrentDelayMs(), 3800);
});

test('AdaptiveRateController proactively backs off on sustained slow latency and persists cooldown state across restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'scholarlens-adaptive-'));
  const filePath = path.join(tmpDir, 'state.json');
  const store = new AdaptiveRateStateStore(filePath);
  let clock = Date.UTC(2026, 11, 24, 4, 0, 0);

  const c1 = new AdaptiveRateController({
    profile: {
      ...DEFAULT_SCHOLAR_DIRECT_PROFILE,
      baseDelayMs: 2000,
      slowLatencyThresholdMs: 2500,
    },
    now: () => clock,
    random: () => 0,
    onStateChange: (snap) => store.save({ 'scholar-direct': snap }),
  });

  // Healthy fast responses yield shorter ~90m adaptive refresh window
  c1.recordSuccess(600);
  assert.equal(c1.getAdaptiveRefreshWindowMs(), 90 * 60 * 1000);

  // Sustained slow responses proactively raise delay before a 429 happens
  c1.recordSuccess(4500);
  c1.recordSuccess(4800);
  assert.ok(c1.getCurrentDelayMs() > 2000);

  // Block and persist across simulated restart
  c1.recordRateLimit(1200);
  const loaded = store.load();
  const c2 = new AdaptiveRateController({
    profile: DEFAULT_SCHOLAR_DIRECT_PROFILE,
    now: () => clock,
    random: () => 0,
  });
  c2.hydrate(loaded['scholar-direct']);
  assert.equal(c2.isBlocked(), true);
  assert.ok(c2.getBlockedUntil() >= clock + 1200 * 1000);
  assert.ok(c2.getCurrentDelayMs() >= 4000);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('AdaptiveRateController respects transient error threshold without immediately tripping long cooldown', () => {
  let clock = Date.UTC(2026, 11, 24, 4, 0, 0);
  const controller = new AdaptiveRateController({
    profile: {
      ...DEFAULT_SCHOLAR_DIRECT_PROFILE,
      transientErrorsToCooldown: 3,
      baseCooldownMs: 10 * 60 * 1000,
    },
    now: () => clock,
    random: () => 0,
  });

  controller.recordTransientError();
  controller.recordTransientError();
  assert.equal(controller.isBlocked(), false);
  assert.ok(controller.getCurrentDelayMs() > 2000);

  controller.recordTransientError();
  assert.equal(controller.isBlocked(), true);
});

test('AdaptiveRateController resets stale backoff snapshots and idle elevated delays', async () => {
  let clock = Date.UTC(2026, 11, 24, 10, 0, 0);
  const controller = new AdaptiveRateController({
    profile: {
      ...DEFAULT_SCHOLAR_DIRECT_PROFILE,
      baseDelayMs: 1800,
    },
    now: () => clock,
    random: () => 0,
  });

  // Snapshot from 2 hours ago should reset delay, blocks, and cooldown
  controller.hydrate({
    state: 'open',
    currentDelayMs: 9000,
    consecutiveBlocks: 4,
    blockedUntil: clock - 60 * 60 * 1000,
    lastUpdatedAt: clock - 2 * 60 * 60 * 1000,
  });
  assert.equal(controller.getState(), 'closed');
  assert.equal(controller.getCurrentDelayMs(), 1800);

  // Elevated delay in closed state decays back to baseDelayMs after >15m idle
  controller.hydrate({
    state: 'closed',
    currentDelayMs: 6000,
    consecutiveBlocks: 0,
    blockedUntil: 0,
    lastUpdatedAt: clock - 16 * 60 * 1000,
  });
  assert.equal(controller.getCurrentDelayMs(), 6000);
  const slot = await controller.tryAcquireSlot();
  assert.equal(slot.allowed, true);
  assert.equal(controller.getCurrentDelayMs(), 1800);
});
