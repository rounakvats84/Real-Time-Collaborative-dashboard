import Redis from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';
import env from '../config/env.js';

const CHANNEL_CRDT_UPDATES = 'collabmd:crdt:updates';
const CHANNEL_CONTROL = 'collabmd:control';
const WAL_TTL_SECONDS = 60;
const CONNECT_TIMEOUT_MS = 5000;

function walKey(docId, epoch = 1) {
  return `collabmd:wal:${docId}:${epoch}`;
}

export class RedisBus {
  constructor({
    redisUrl = env.redisUrl,
    disabled = env.redisDisabled,
    instanceId = env.instanceId,
  } = {}) {
    this.redisUrl = redisUrl;
    this.disabled = Boolean(disabled);
    this.instanceId = instanceId;

    this.adapterPub = null;
    this.adapterSub = null;
    this.busPub = null;
    this.busSub = null;

    this.connected = false;
    this.adapterReady = false;
    this.lastError = null;

    this.onCrdtUpdate = null;
    this.onControl = null;
  }

  setHandlers({ onCrdtUpdate, onControl } = {}) {
    if (typeof onCrdtUpdate === 'function') {
      this.onCrdtUpdate = onCrdtUpdate;
    }
    if (typeof onControl === 'function') {
      this.onControl = onControl;
    }
  }

  _createClient(label) {
    const client = new Redis(this.redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 3,
      enableReadyCheck: true,
      connectTimeout: CONNECT_TIMEOUT_MS,
      retryStrategy: (times) => {
        if (times > 5) return null;
        return Math.min(times * 250, 2000);
      },
    });

    client.on('error', (err) => {
      this.lastError = err.message;
      if (this.connected) {
        console.warn(`[Redis:${label}] Error: ${err.message}`);
      }
    });

    client.on('close', () => {
      if (label === 'busPub' || label === 'busSub') {
        this.connected = false;
      }
    });

    client.on('ready', () => {
      this.lastError = null;
    });

    return client;
  }

  async connect(io, { onCrdtUpdate, onControl } = {}) {
    this.setHandlers({ onCrdtUpdate, onControl });

    if (this.disabled || !this.redisUrl) {
      console.log('[Redis] Disabled via configuration; running in single-instance mode.');
      return false;
    }

    const adapterPub = this._createClient('adapterPub');
    const adapterSub = this._createClient('adapterSub');
    const busPub = this._createClient('busPub');
    const busSub = this._createClient('busSub');

    try {
      await Promise.all([
        adapterPub.connect(),
        adapterSub.connect(),
        busPub.connect(),
        busSub.connect(),
      ]);

      await Promise.all([adapterPub.ping(), busPub.ping()]);

      if (io) {
        io.adapter(createAdapter(adapterPub, adapterSub));
        this.adapterReady = true;
      }

      busSub.on('message', async (channel, rawMessage) => {
        try {
          const payload = JSON.parse(rawMessage);
          if (!payload || payload.originInstanceId === this.instanceId) {
            return;
          }

          if (channel === CHANNEL_CRDT_UPDATES && this.onCrdtUpdate) {
            const update = payload.updateBase64
              ? Buffer.from(payload.updateBase64, 'base64')
              : null;
            if (update && update.byteLength > 0) {
              await this.onCrdtUpdate({
                docId: payload.docId,
                update,
                userId: payload.userId || null,
              });
            }
          } else if (channel === CHANNEL_CONTROL && this.onControl) {
            await this.onControl(payload);
          }
        } catch (err) {
          console.error(`[RedisBus] Failed handling message on ${channel}:`, err.message);
        }
      });

      await busSub.subscribe(CHANNEL_CRDT_UPDATES, CHANNEL_CONTROL);

      this.adapterPub = adapterPub;
      this.adapterSub = adapterSub;
      this.busPub = busPub;
      this.busSub = busSub;
      this.connected = true;
      this.lastError = null;

      console.log(
        `[Redis] Connected (${this.redisUrl}) — Socket.io Redis Adapter & Pub/Sub bus active [${this.instanceId}]`
      );
      return true;
    } catch (err) {
      this.lastError = err.message;
      this.connected = false;
      this.adapterReady = false;
      console.warn(
        `[Redis] Could not connect to ${this.redisUrl} (${err.message}). Falling back to single-instance in-memory mode.`
      );
      await Promise.allSettled([
        adapterPub.disconnect(),
        adapterSub.disconnect(),
        busPub.disconnect(),
        busSub.disconnect(),
      ]);
      return false;
    }
  }

  async appendWal(docId, epoch, updateBytes) {
    if (!this.connected || !this.busPub || !updateBytes) return;
    try {
      const key = walKey(docId, epoch);
      const b64 = Buffer.from(updateBytes).toString('base64');
      await this.busPub.multi().rpush(key, b64).expire(key, WAL_TTL_SECONDS).exec();
    } catch (err) {
      console.warn(`[RedisBus] appendWal failed for doc ${docId}:`, err.message);
    }
  }

  async readWal(docId, epoch = 1) {
    if (!this.connected || !this.busPub) return [];
    try {
      const entries = await this.busPub.lrange(walKey(docId, epoch), 0, -1);
      if (!entries || entries.length === 0) return [];
      return entries.map((b64) => Buffer.from(b64, 'base64')).filter((b) => b.byteLength > 0);
    } catch (err) {
      console.warn(`[RedisBus] readWal failed for doc ${docId}:`, err.message);
      return [];
    }
  }

  async clearWal(docId, epoch = 1) {
    if (!this.connected || !this.busPub) return;
    try {
      await this.busPub.del(walKey(docId, epoch));
    } catch (err) {
      console.warn(`[RedisBus] clearWal failed for doc ${docId}:`, err.message);
    }
  }

  publishCrdtUpdate(docId, updateBytes, userId = null, epoch = 1) {
    if (!this.connected || !this.busPub || !updateBytes) return;

    this.appendWal(docId, epoch, updateBytes).catch(() => {});

    const message = JSON.stringify({
      originInstanceId: this.instanceId,
      docId,
      userId,
      updateBase64: Buffer.from(updateBytes).toString('base64'),
    });

    this.busPub.publish(CHANNEL_CRDT_UPDATES, message).catch((err) => {
      console.warn(`[RedisBus] publishCrdtUpdate failed for doc ${docId}:`, err.message);
    });
  }

  async publishControl(event, { executeLocally = true } = {}) {
    if (executeLocally && this.onControl) {
      await this.onControl(event);
    }

    if (!this.connected || !this.busPub) return;

    const message = JSON.stringify({
      ...event,
      originInstanceId: this.instanceId,
    });

    try {
      await this.busPub.publish(CHANNEL_CONTROL, message);
    } catch (err) {
      console.warn(`[RedisBus] publishControl(${event?.type}) failed:`, err.message);
    }
  }

  getStatus() {
    return {
      enabled: !this.disabled,
      connected: this.connected,
      adapterReady: this.adapterReady,
      instanceId: this.instanceId,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  async close() {
    this.connected = false;
    this.adapterReady = false;
    const clients = [this.busSub, this.busPub, this.adapterSub, this.adapterPub].filter(Boolean);
    this.busSub = null;
    this.busPub = null;
    this.adapterSub = null;
    this.adapterPub = null;

    await Promise.allSettled(
      clients.map(async (c) => {
        try {
          await c.quit();
        } catch {
          c.disconnect();
        }
      })
    );
  }
}

const redisBus = new RedisBus();
export default redisBus;
