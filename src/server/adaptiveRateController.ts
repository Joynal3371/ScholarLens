import fs from 'fs';
import path from 'path';

export type RateControllerState = 'closed' | 'open' | 'half-open';

export interface AdaptiveRateProfile {
  minDelayMs: number;
  baseDelayMs: number;
  maxDelayMs: number;
  baseCooldownMs: number;
  maxCooldownMs: number;
  successStreakToSpeedUp: number;
  slowLatencyThresholdMs: number;
  transientErrorsToCooldown: number;
  jitterRatio: number;
}

export interface AdaptiveRateSnapshot {
  state: RateControllerState;
  currentDelayMs: number;
  consecutiveBlocks: number;
  consecutiveSuccesses: number;
  consecutiveTransientErrors: number;
  blockedUntil: number;
  latencyEmaMs: number;
  headerProfileIndex: number;
  lastUpdatedAt: number;
}

export interface BrowserHeaderProfile {
  userAgent: string;
  secChUa?: string;
  secChUaMobile?: string;
  secChUaPlatform?: string;
  acceptLanguage: string;
}

export const CONSISTENT_BROWSER_PROFILES: readonly BrowserHeaderProfile[] = [
  {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Windows"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    secChUa: '"Chromium";v="124", "Google Chrome";v="124", "Not-A.Brand";v="99"',
    secChUaMobile: '?0',
    secChUaPlatform: '"macOS"',
    acceptLanguage: 'en-US,en;q=0.9,en-GB;q=0.8',
  },
  {
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    secChUa: '"Google Chrome";v="125", "Chromium";v="125", "Not.A/Brand";v="24"',
    secChUaMobile: '?0',
    secChUaPlatform: '"Linux"',
    acceptLanguage: 'en-US,en;q=0.9',
  },
  {
    userAgent:
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:126.0) Gecko/20100101 Firefox/126.0',
    acceptLanguage: 'en-US,en;q=0.8',
  },
];

export const DEFAULT_SCHOLAR_DIRECT_PROFILE: AdaptiveRateProfile = {
  minDelayMs: 1400,
  baseDelayMs: 1800,
  maxDelayMs: 12000,
  baseCooldownMs: 90 * 1000,
  maxCooldownMs: 30 * 60 * 1000,
  successStreakToSpeedUp: 3,
  slowLatencyThresholdMs: 3800,
  transientErrorsToCooldown: 5,
  jitterRatio: 0.3,
};

export const DEFAULT_SCHOLAR_RELAY_PROFILE: AdaptiveRateProfile = {
  minDelayMs: 1200,
  baseDelayMs: 1800,
  maxDelayMs: 12000,
  baseCooldownMs: 3 * 60 * 1000,
  maxCooldownMs: 20 * 60 * 1000,
  successStreakToSpeedUp: 3,
  slowLatencyThresholdMs: 4000,
  transientErrorsToCooldown: 3,
  jitterRatio: 0.3,
};

export interface AdaptiveRateControllerOptions {
  profile: AdaptiveRateProfile;
  now?: () => number;
  random?: () => number;
  onStateChange?: (snapshot: AdaptiveRateSnapshot) => void;
}

/**
 * AIMD (Additive Increase / Multiplicative Decrease) adaptive rate controller
 * with latency-aware proactive throttling, half-open canary recovery, and
 * consistent session header rotation to minimize upstream 429/challenge blocks.
 */
export class AdaptiveRateController {
  private readonly profile: AdaptiveRateProfile;
  private readonly now: () => number;
  private readonly random: () => number;
  private readonly onStateChange?: (snapshot: AdaptiveRateSnapshot) => void;

  private currentDelayMs: number;
  private consecutiveBlocks = 0;
  private consecutiveSuccesses = 0;
  private consecutiveTransientErrors = 0;
  private blockedUntil = 0;
  private latencyEmaMs = 0;
  private headerProfileIndex = 0;
  private nextSlotAt = 0;
  private probeInFlight = false;
  private lastUpdatedAt = 0;

  constructor(options: AdaptiveRateControllerOptions) {
    this.profile = options.profile;
    this.now = options.now || (() => Date.now());
    this.random = options.random || (() => Math.random());
    this.onStateChange = options.onStateChange;
    this.currentDelayMs = options.profile.baseDelayMs;
    this.lastUpdatedAt = this.now();
  }

  public getState(): RateControllerState {
    const currentNow = this.now();
    if (this.blockedUntil <= 0) return 'closed';
    if (currentNow < this.blockedUntil) return 'open';
    return 'half-open';
  }

  public isBlocked(): boolean {
    return this.getState() === 'open';
  }

  public getBlockedUntil(): number {
    return this.isBlocked() ? this.blockedUntil : 0;
  }

  public getCurrentDelayMs(): number {
    return this.currentDelayMs;
  }

  public getSnapshot(): AdaptiveRateSnapshot {
    return {
      state: this.getState(),
      currentDelayMs: this.currentDelayMs,
      consecutiveBlocks: this.consecutiveBlocks,
      consecutiveSuccesses: this.consecutiveSuccesses,
      consecutiveTransientErrors: this.consecutiveTransientErrors,
      blockedUntil: this.blockedUntil,
      latencyEmaMs: Math.round(this.latencyEmaMs),
      headerProfileIndex: this.headerProfileIndex,
      lastUpdatedAt: this.lastUpdatedAt,
    };
  }

  public hydrate(raw: Partial<AdaptiveRateSnapshot> | null | undefined): void {
    if (!raw || typeof raw !== 'object') return;
    if (typeof raw.headerProfileIndex === 'number' && raw.headerProfileIndex >= 0) {
      this.headerProfileIndex =
        Math.floor(raw.headerProfileIndex) % CONSISTENT_BROWSER_PROFILES.length;
    }

    const currentNow = this.now();
    const isStaleSnapshot =
      typeof raw.lastUpdatedAt === 'number' &&
      raw.lastUpdatedAt > 0 &&
      currentNow - raw.lastUpdatedAt > 30 * 60 * 1000;

    if (isStaleSnapshot) {
      // Do not drag old backoff delays or cooldowns across long idle periods
      this.currentDelayMs = this.profile.baseDelayMs;
      this.consecutiveBlocks = 0;
      this.consecutiveTransientErrors = 0;
      this.blockedUntil = 0;
      this.latencyEmaMs = 0;
      this.lastUpdatedAt = currentNow;
      return;
    }

    if (
      typeof raw.currentDelayMs === 'number' &&
      Number.isFinite(raw.currentDelayMs) &&
      raw.currentDelayMs >= this.profile.minDelayMs
    ) {
      this.currentDelayMs = Math.min(this.profile.maxDelayMs, Math.round(raw.currentDelayMs));
    }
    if (typeof raw.consecutiveBlocks === 'number' && raw.consecutiveBlocks >= 0) {
      this.consecutiveBlocks = Math.min(10, Math.floor(raw.consecutiveBlocks));
    }
    if (typeof raw.blockedUntil === 'number' && Number.isFinite(raw.blockedUntil)) {
      // Only preserve active/recent cooldowns (ignore stale timestamps from long ago)
      this.blockedUntil =
        raw.blockedUntil > currentNow - this.profile.maxCooldownMs
          ? Math.max(0, raw.blockedUntil)
          : 0;
    }
    if (typeof raw.latencyEmaMs === 'number' && raw.latencyEmaMs >= 0) {
      this.latencyEmaMs = raw.latencyEmaMs;
    }
    if (typeof raw.lastUpdatedAt === 'number' && raw.lastUpdatedAt > 0) {
      this.lastUpdatedAt = raw.lastUpdatedAt;
    }
  }

  public getBrowserHeaders(): Record<string, string> {
    const bp =
      CONSISTENT_BROWSER_PROFILES[
        this.headerProfileIndex % CONSISTENT_BROWSER_PROFILES.length
      ];
    const headers: Record<string, string> = {
      'User-Agent': bp.userAgent,
      'Accept-Language': bp.acceptLanguage,
      Accept:
        'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Upgrade-Insecure-Requests': '1',
    };
    if (bp.secChUa) headers['Sec-Ch-Ua'] = bp.secChUa;
    if (bp.secChUaMobile) headers['Sec-Ch-Ua-Mobile'] = bp.secChUaMobile;
    if (bp.secChUaPlatform) headers['Sec-Ch-Ua-Platform'] = bp.secChUaPlatform;
    return headers;
  }

  private emitChange(): void {
    this.lastUpdatedAt = this.now();
    this.onStateChange?.(this.getSnapshot());
  }

  /**
   * Reserves the next request slot. Returns false if the circuit is open or
   * another half-open canary probe is already running.
   */
  public async tryAcquireSlot(): Promise<{ allowed: boolean; isCanary: boolean }> {
    const state = this.getState();
    if (state === 'open') {
      return { allowed: false, isCanary: false };
    }
    if (state === 'half-open') {
      if (this.probeInFlight) {
        return { allowed: false, isCanary: false };
      }
      this.probeInFlight = true;
      return { allowed: true, isCanary: true };
    }

    const currentNow = this.now();
    if (
      this.lastUpdatedAt > 0 &&
      currentNow - this.lastUpdatedAt > 15 * 60 * 1000 &&
      this.currentDelayMs > this.profile.baseDelayMs
    ) {
      this.currentDelayMs = this.profile.baseDelayMs;
      this.consecutiveSuccesses = 0;
      this.consecutiveTransientErrors = 0;
    }
    const waitMs = Math.max(0, this.nextSlotAt - currentNow);
    const jitterMs = Math.floor(
      this.random() * this.currentDelayMs * this.profile.jitterRatio
    );
    this.nextSlotAt =
      Math.max(currentNow, this.nextSlotAt) + this.currentDelayMs + jitterMs;

    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    // Re-check circuit after waiting in case another request tripped it
    if (this.isBlocked()) {
      return { allowed: false, isCanary: false };
    }
    return { allowed: true, isCanary: false };
  }

  public releaseCanary(): void {
    this.probeInFlight = false;
  }

  public recordSuccess(latencyMs: number): void {
    const wasBlockedOrRecovering =
      this.blockedUntil > 0 || this.consecutiveBlocks > 0;
    this.probeInFlight = false;
    this.blockedUntil = 0;
    this.consecutiveBlocks = 0;
    this.consecutiveTransientErrors = 0;
    this.consecutiveSuccesses++;

    const safeLatency = Math.max(0, latencyMs);
    this.latencyEmaMs =
      this.latencyEmaMs <= 0
        ? safeLatency
        : this.latencyEmaMs * 0.7 + safeLatency * 0.3;

    // Proactive backoff if upstream latency spikes sharply (early warning before 429)
    if (
      this.latencyEmaMs > this.profile.slowLatencyThresholdMs &&
      safeLatency > this.profile.slowLatencyThresholdMs
    ) {
      this.currentDelayMs = Math.min(
        this.profile.maxDelayMs,
        Math.round(this.currentDelayMs * 1.25)
      );
      this.consecutiveSuccesses = 0;
    } else if (this.consecutiveSuccesses >= this.profile.successStreakToSpeedUp) {
      // Gentle additive recovery toward minDelayMs
      this.currentDelayMs = Math.max(
        this.profile.minDelayMs,
        this.currentDelayMs - 200
      );
      this.consecutiveSuccesses = 0;
    }

    if (wasBlockedOrRecovering) {
      this.emitChange();
    } else {
      this.lastUpdatedAt = this.now();
    }
  }

  public recordRateLimit(retryAfterSeconds?: number): void {
    this.probeInFlight = false;
    this.consecutiveSuccesses = 0;
    this.consecutiveTransientErrors = 0;
    this.consecutiveBlocks = Math.min(this.consecutiveBlocks + 1, 6);

    // Multiplicative decrease in request rate (double delay immediately)
    this.currentDelayMs = Math.min(
      this.profile.maxDelayMs,
      Math.max(this.profile.baseDelayMs, Math.round(this.currentDelayMs * 2))
    );

    // Rotate to a new consistent browser header profile on block reset
    this.headerProfileIndex =
      (this.headerProfileIndex + 1) % CONSISTENT_BROWSER_PROFILES.length;

    const scaledCooldownMs = Math.min(
      this.profile.maxCooldownMs,
      this.profile.baseCooldownMs * Math.pow(2, this.consecutiveBlocks - 1)
    );
    const headerMs =
      typeof retryAfterSeconds === 'number' &&
      Number.isFinite(retryAfterSeconds) &&
      retryAfterSeconds > 0
        ? Math.min(this.profile.maxCooldownMs, retryAfterSeconds * 1000)
        : 0;

    // Add small cooldown jitter so recovery probes don't fire on exact clock ticks
    const jitterCooldownMs = Math.floor(this.random() * 60 * 1000);
    const targetBlockedUntil =
      this.now() + Math.max(scaledCooldownMs, headerMs) + jitterCooldownMs;
    this.blockedUntil = Math.max(this.blockedUntil, targetBlockedUntil);
    this.emitChange();
  }

  public recordTransientError(): void {
    this.probeInFlight = false;
    this.consecutiveSuccesses = 0;
    this.consecutiveTransientErrors++;

    this.currentDelayMs = Math.min(
      this.profile.maxDelayMs,
      Math.round(this.currentDelayMs * 1.4)
    );

    if (
      this.consecutiveTransientErrors >= this.profile.transientErrorsToCooldown
    ) {
      this.consecutiveTransientErrors = 0;
      const cooldownMs = Math.min(
        this.profile.maxCooldownMs,
        Math.max(5 * 60 * 1000, Math.round(this.profile.baseCooldownMs / 2))
      );
      this.blockedUntil = Math.max(this.blockedUntil, this.now() + cooldownMs);
      this.emitChange();
      return;
    }
    this.lastUpdatedAt = this.now();
  }

  /**
   * Computes an adaptive department refresh window within [minMs, maxMs] (default 1h-3h):
   * faster when upstream is healthy and automatically wider when under pressure.
   */
  public getAdaptiveRefreshWindowMs(
    minMs: number = 60 * 60 * 1000,
    baseMs: number = 2 * 60 * 60 * 1000,
    maxMs: number = 3 * 60 * 60 * 1000
  ): number {
    if (this.isBlocked() || this.consecutiveBlocks > 0) {
      return maxMs;
    }
    const pressureRatio =
      (this.currentDelayMs - this.profile.minDelayMs) /
      Math.max(1, this.profile.maxDelayMs - this.profile.minDelayMs);
    if (pressureRatio >= 0.4) {
      return Math.min(maxMs, Math.round(baseMs + (maxMs - baseMs) * Math.min(1, pressureRatio)));
    }
    if (
      this.latencyEmaMs > 0 &&
      this.latencyEmaMs < 1200 &&
      this.currentDelayMs <= this.profile.baseDelayMs
    ) {
      return Math.max(minMs, Math.round((minMs + baseMs) / 2)); // ~90 min when very healthy
    }
    return baseMs;
  }
}

export class AdaptiveRateStateStore {
  private readonly filePath: string;

  constructor(filePath?: string) {
    this.filePath =
      filePath || path.join(process.cwd(), 'src/data/adaptiveRateState.json');
  }

  public load(): Record<string, Partial<AdaptiveRateSnapshot>> {
    try {
      if (!fs.existsSync(this.filePath)) return {};
      const raw = fs.readFileSync(this.filePath, 'utf8');
      if (!raw.trim()) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  public save(state: Record<string, AdaptiveRateSnapshot>): void {
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch {
      // Ignore read-only filesystem errors (e.g., serverless deployments)
    }
  }
}
