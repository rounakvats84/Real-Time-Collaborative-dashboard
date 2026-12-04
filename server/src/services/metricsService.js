import env from '../config/env.js';

const ROLLING_WINDOW_MS = 60_000;

export class MetricsService {
  constructor({ instanceId = env.instanceId } = {}) {
    this.instanceId = instanceId;
    this.startedAt = Date.now();
    this.totalUpdates = 0;
    this.recentUpdateTimestamps = [];
    this.totalAwarenessEvents = 0;
    this.totalCompactions = 0;
    this.totalRollbacks = 0;
    this.totalRbacRejected = 0;
  }

  _pruneWindow(now) {
    const cutoff = now - ROLLING_WINDOW_MS;
    while (this.recentUpdateTimestamps.length > 0 && this.recentUpdateTimestamps[0] < cutoff) {
      this.recentUpdateTimestamps.shift();
    }
  }

  recordUpdate() {
    const now = Date.now();
    this.totalUpdates += 1;
    this.recentUpdateTimestamps.push(now);
    if (this.recentUpdateTimestamps.length > 10000) {
      this._pruneWindow(now);
    }
  }

  recordAwareness() {
    this.totalAwarenessEvents += 1;
  }

  recordCompaction() {
    this.totalCompactions += 1;
  }

  recordRollback() {
    this.totalRollbacks += 1;
  }

  recordRbacRejected() {
    this.totalRbacRejected += 1;
  }

  getSnapshot({ io = null, store = null, bus = null } = {}) {
    const now = Date.now();
    this._pruneWindow(now);
    const windowSec = Math.min(60, Math.max(1, (now - this.startedAt) / 1000));
    const updatesPerSec = Number((this.recentUpdateTimestamps.length / windowSec).toFixed(2));
    const mem = process.memoryUsage();
    const storeStats = store?.getStats?.() || { activeRooms: 0, totalLocalRoomSockets: 0 };

    return {
      instanceId: this.instanceId,
      uptimeSec: Math.floor((now - this.startedAt) / 1000),
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        rssMB: Number((mem.rss / (1024 * 1024)).toFixed(2)),
        heapUsedMB: Number((mem.heapUsed / (1024 * 1024)).toFixed(2)),
      },
      activeRooms: storeStats.activeRooms,
      connectedSockets: io?.engine?.clientsCount ?? io?.sockets?.sockets?.size ?? 0,
      redis: bus?.getStatus?.() || { enabled: false, connected: false, adapterReady: false },
      crdt: {
        totalUpdates: this.totalUpdates,
        updatesPerSec,
        totalCompactions: this.totalCompactions,
        totalRollbacks: this.totalRollbacks,
        totalRbacRejected: this.totalRbacRejected,
      },
      awareness: {
        totalEvents: this.totalAwarenessEvents,
      },
      timestamp: new Date().toISOString(),
    };
  }
}

const metricsService = new MetricsService();
export default metricsService;
