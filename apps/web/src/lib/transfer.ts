import { request } from '../api/client';
import { t } from '../i18n';
import { getToken } from './settings';

export interface Settings { device?: string; label: string; strict: boolean; limit: number }
export interface Peer { id: string; busy?: boolean; settings: Settings & { pipelined?: boolean; restart?: boolean; no_rtc?: boolean } }
type Message =
  | { kind: 'offer'; name: string; size: number }
  | { kind: 'sdp'; sdp: string }
  | { kind: 'chunk'; data: string; offset?: number }
  | { kind: 'seen' | 'accept' | 'ack' | 'end' | 'received' | 'cancel' };
interface Envelope { from: string; job: string; message: Message }
export interface Discovery { peers: Peer[]; pairCode?: string; paired?: string | null }
interface Batch extends Discovery { messages: Envelope[] }
export interface Progress {
  peer: Peer;
  name: string;
  size: number;
  bytes: number;
  sending: boolean;
  textMode?: boolean;
  started: number;
  updated: number;
  confirming?: boolean;
  phase: 'inviting' | 'waiting' | 'connecting' | 'direct' | 'relay';
}
interface Job extends Progress {
  id: string;
  cursor: number;
  pending: Map<number, ArrayBuffer>;
  file?: File;
  pc?: RTCPeerConnection;
  parts: BlobPart[];
  buffers: ArrayBuffer[];
  timer?: number;
  fallback?: number;
}
export interface Result { text: string; download?: File; sent?: File; error?: boolean }
const MiB = 1024 * 1024;
const CHUNK = 384 * 1024;
const WINDOW = 4;
const jobState = () => ({ started: Date.now(), updated: Date.now(), cursor: 0, pending: new Map<number, ArrayBuffer>() });

// 普通内网 HTTP 页面也能使用 getRandomValues。
export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function base64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.readAsDataURL(blob);
  });
}

export class Transfer {
  private secret = randomId();
  private token = getToken();
  private controller = new AbortController();
  private current?: Job;
  private devices: Peer[] = [];
  private pipelined = false;
  private holding = false;
  private receipt?: Promise<unknown>;
  private sequence = 0;
  private lastPoll = Date.now();
  private configuring = Promise.resolve();

  get stale() {
    return Date.now() - this.lastPoll > 15000;
  }

  constructor(
    private settings: Settings,
    private discover: (state: Discovery | null) => void,
    private progress: (progress?: Progress) => void,
    private result: (result: Result) => void,
  ) {}

  private async post<T>(action: string, body = {}) {
    if (this.token !== getToken()) throw new Error('Session changed');
    const leaving = action === 'leave';
    return (await request<T>('/files/transfer', {
      method: 'POST', body: { action, secret: this.secret, ...body },
      keepalive: leaving, signal: leaving ? undefined : this.controller.signal,
    })).data;
  }

  async start() {
    while (!this.controller.signal.aborted) {
      try {
        const joined = await this.post<{pipelined?: boolean}>('join', {
          settings: { ...this.settings, pipelined: true, restart: true, no_rtc: typeof RTCPeerConnection === 'undefined' },
        });
        this.pipelined = !!joined.pipelined;
        while (!this.controller.signal.aborted) {
          const sequence = ++this.sequence;
          const batch = await this.post<Batch>('poll', { sequence }).catch(e => {
            const job = this.current;
            if (!job?.sending || !job.confirming) throw e;
            return this.post<Batch>('poll', { sequence });
          });
          this.lastPoll = Date.now();
          if (this.controller.signal.aborted) return;
          this.devices = batch.peers;
          this.discover({ peers: batch.peers, pairCode: batch.pairCode, paired: batch.paired });
          for (const event of batch.messages) await this.handle(event);
          if (this.current && !this.devices.some(p => p.id === this.current?.peer.id)) this.fail();
        }
      } catch {
        if (this.controller.signal.aborted) return;
        if (this.current) this.fail();
        this.discover(null);
        await this.post('leave').catch(() => {});
        this.secret = randomId();
        await new Promise(resolve => setTimeout(resolve, 2500));
      }
    }
  }

  configure(settings: Settings) {
    if (this.settings === settings) return this.configuring;
    this.settings = settings;
    // 顺序提交连续修改，避免慢请求覆盖最后一次设置。
    this.configuring = this.configuring.then(async () => {
      if (this.settings === settings) await this.post('configure', { settings });
    });
    return this.configuring;
  }

  async pair(code: string) {
    if (this.current || this.holding) throw new Error('Busy');
    await this.post('pair', { code });
  }

  async unpair(to: string) {
    await this.post('unpair', { to });
  }

  ready() {
    if (!this.holding) return;
    this.holding = false;
    if (this.pipelined) void Promise.resolve(this.receipt).then(() => this.post('ready')).catch(() => {
      if (!this.controller.signal.aborted) void this.post('leave').catch(() => {});
    });
  }

  close() {
    if (this.controller.signal.aborted) return;
    if (this.current) this.result({ text: t('transfer.failed'), error: true });
    this.controller.abort();
    this.reset();
    void this.post('leave').catch(() => {});
  }

  private postTo(job: Job, message: Message) {
    return this.post('send', { to: job.peer.id, job: job.id, message });
  }

  private reset() {
    const job = this.current;
    this.current = undefined;
    clearTimeout(job?.timer);
    clearTimeout(job?.fallback);
    job?.pc?.close();
    this.progress();
  }

  private fail(text = t('transfer.failed')) {
    if (this.current) void this.postTo(this.current, { kind: 'cancel' }).catch(() => {});
    this.reset();
    this.result({ text, error: true });
  }

  cancel() { this.fail(t('transfer.cancelled')); }

  private update(job: Job) {
    if (this.current !== job) return;
    clearTimeout(job.timer);
    job.updated = Date.now();
    const inviting = job.phase === 'inviting';
    job.timer = window.setTimeout(() => {
      if (this.current === job) this.fail(t(inviting ? 'transfer.unreachable' : 'transfer.timedOut'));
    }, inviting ? 10000 : 90000);
    const { peer, name, size, bytes, sending, phase } = job;
    this.progress({
      peer, name, size, bytes, sending, phase,
      textMode: job.textMode, started: job.started, updated: job.updated, confirming: job.confirming,
    });
  }

  send(peer: Peer, file: File, textMode = false) {
    if (this.current || this.holding || this.controller.signal.aborted) return;
    const limit = Math.min(this.settings.limit, peer.settings.limit);
    if (file.size > limit * MiB) {
      this.result({ text: t('transfer.tooBig', { limit }), error: true });
      return;
    }
    const job: Job = {
      ...jobState(), id: randomId(), peer, name: file.name, size: file.size, bytes: 0,
      sending: true, textMode, phase: this.pipelined && peer.settings.pipelined ? 'inviting' : 'waiting', file, parts: [], buffers: [],
    };
    this.current = job;
    this.update(job);
    void this.postTo(job, { kind: 'offer', name: file.name, size: file.size })
      .catch(() => { if (job === this.current) this.fail(); });
  }

  accept() {
    const job = this.current;
    if (!job || job.sending || job.phase !== 'waiting') return;
    job.phase = 'connecting';
    this.update(job);
    void this.postTo(job, { kind: 'accept' }).catch(() => { if (job === this.current) this.fail(); });
  }

  private async handle({ from, job: id, message }: Envelope) {
    const peer = this.devices.find(p => p.id === from);
    if (message.kind === 'offer' && peer) {
      if (this.holding || this.current || message.size > this.settings.limit * MiB) {
        await this.post('send', { to: from, job: id, message: { kind: 'cancel' } }).catch(() => {});
        return;
      }
      this.current = {
        ...jobState(), id, peer, name: message.name.replace(/[\\/\u0000-\u001f]/g, '_'), size: message.size,
        bytes: 0, sending: false, phase: 'waiting', parts: [], buffers: [],
      };
      this.update(this.current);
      if (this.pipelined && peer.settings.pipelined) {
        void this.postTo(this.current, { kind: 'seen' }).catch(() => {});
      }
      return;
    }
    const job = this.current;
    if (!job || job.id !== id || job.peer.id !== from) return;
    if (message.kind === 'cancel') {
      this.reset();
      this.result({ text: t('transfer.cancelled'), error: true });
      return;
    }
    if (job.phase === 'inviting' && message.kind === 'seen') {
      job.phase = 'waiting';
      this.update(job);
      return;
    }
    if (job.phase === 'waiting' || job.phase === 'inviting') {
      if (!job.sending || message.kind !== 'accept') return;
      job.phase = 'connecting';
      this.update(job);
      if (job.peer.settings.no_rtc || typeof RTCPeerConnection === 'undefined') return this.fallback(job);
      job.fallback = window.setTimeout(() => this.fallback(job), this.strict(job) ? 6500 : 3600);
      void this.connect(job).catch(() => this.fallback(job));
      return;
    }
    if (message.kind === 'sdp' && job.phase === 'connecting') {
      if (job.sending) {
        await job.pc?.setRemoteDescription({ type: 'answer', sdp: message.sdp }).catch(() => this.fallback(job));
      } else if (!job.pc) {
        void this.connect(job, message.sdp).catch(() => job.pc?.close());
      }
    } else if (job.sending) {
      if (message.kind === 'ack' && job.phase === 'relay' && !job.confirming && job.bytes < job.cursor) {
        job.bytes = Math.min(job.bytes + CHUNK, job.size);
        this.update(job);
        this.relay(job);
      }
      if (message.kind === 'received' && job.cursor === job.size && job.confirming) {
        this.reset();
        this.result({ text: t('transfer.sent'), sent: job.file });
      }
    } else if (message.kind === 'chunk' || message.kind === 'end') {
      if (this.strict(job)) return this.fail();
      if (job.phase === 'direct') {
        if (!job.peer.settings.restart) return this.fail();
        // 直连中断后，中转从文件开头重发，丢弃已收到的直连片段。
        job.parts = [];
        job.buffers = [];
        job.bytes = 0;
      }
      if (job.phase !== 'relay') job.started = Date.now();
      job.phase = 'relay';
      job.pc?.close();
      if (message.kind !== 'chunk') return this.finish(job);
      const offset = message.offset ?? job.bytes;
      if (!Number.isSafeInteger(offset) || offset < job.bytes || offset >= job.bytes + WINDOW * CHUNK ||
          offset % CHUNK !== 0 || job.pending.has(offset)) return this.fail();
      const binary = atob(message.data);
      if (binary.length !== Math.min(CHUNK, job.size - offset)) return this.fail();
      const buffer = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) buffer[i] = binary.charCodeAt(i);
      job.pending.set(offset, buffer.buffer);
      // 仅确认已按序拼接的分块，乱序抵达时先等待缺失块。
      while (job === this.current && job.pending.has(job.bytes)) {
        const next = job.pending.get(job.bytes)!;
        job.pending.delete(job.bytes);
        this.append(job, next);
        void this.postTo(job, { kind: 'ack' }).catch(() => { if (this.current === job) this.fail(); });
      }
    }
  }

  private strict(job: Job) { return this.settings.strict || job.peer.settings.strict; }

  // 只收集本机 host 候选。等收集结束后一次交换 SDP，避免依赖外部 STUN/TURN。
  private async connect(job: Job, offer?: string) {
    const pc = new RTCPeerConnection({ iceServers: [] });
    job.pc = pc;
    if (job.sending) {
      const channel = pc.createDataChannel('file', { ordered: true });
      channel.onopen = () => {
        if (job !== this.current || job.phase !== 'connecting') return;
        clearTimeout(job.fallback);
        job.phase = 'direct';
        job.started = Date.now();
        this.update(job);
        channel.onmessage = ({ data }) => {
          if (this.current !== job || job.phase !== 'direct' || typeof data !== 'string') return;
          const bytes = Number(data);
          if (Number.isSafeInteger(bytes) && bytes > job.bytes && bytes <= job.cursor) {
            job.bytes = bytes;
            this.update(job);
          }
        };
        channel.onclose = () => this.fallback(job);
        void this.stream(job, channel).catch(() => this.fallback(job));
      };
      await pc.setLocalDescription(await pc.createOffer());
    } else {
      pc.ondatachannel = ({ channel }) => {
        channel.binaryType = 'arraybuffer';
        channel.onmessage = ({ data }) => {
          if (this.current !== job || job.phase === 'relay') return;
          if (job.phase !== 'direct') job.started = Date.now();
          job.phase = 'direct';
          if (data === 'end') void this.finish(job);
          else if (data instanceof ArrayBuffer) {
            this.append(job, data);
            if (job === this.current && (job.bytes % (256 * 1024) === 0 || job.bytes === job.size)) {
              if (channel.readyState === 'open') channel.send(String(job.bytes));
            }
          }
          else this.fail();
        };
      };
      await pc.setRemoteDescription({ type: 'offer', sdp: offer });
      await pc.setLocalDescription(await pc.createAnswer());
    }
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>(resolve => {
        const timeout = setTimeout(resolve, 1800);
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') {
            clearTimeout(timeout);
            resolve();
          }
        };
      });
    }
    if (job === this.current && job.phase === 'connecting') {
      await this.postTo(job, { kind: 'sdp', sdp: pc.localDescription!.sdp });
    }
  }

  private async stream(job: Job, channel: RTCDataChannel) {
    const file = job.file!;
    // 一次读 1 MiB；按 32 KiB 消息发送，等待通道本身的低水位事件。
    channel.bufferedAmountLowThreshold = MiB;
    while (job.cursor < file.size) {
      const block = await file.slice(job.cursor, job.cursor + MiB).arrayBuffer();
      if (!block.byteLength) throw new Error('Empty file slice');
      for (let pos = 0; pos < block.byteLength; pos += 32768) {
        if (this.current !== job || job.phase !== 'direct') return;
        if (channel.bufferedAmount > 2 * MiB && channel.readyState === 'open') {
          await new Promise<void>(resolve => {
            const resume = () => {
              channel.removeEventListener('bufferedamountlow', resume);
              channel.removeEventListener('close', resume);
              resolve();
            };
            channel.addEventListener('bufferedamountlow', resume);
            channel.addEventListener('close', resume);
          });
        }
        if (this.current !== job || job.phase !== 'direct') return;
        const part = new Uint8Array(block, pos, Math.min(32768, block.byteLength - pos));
        channel.send(part);
        job.cursor += part.byteLength;
      }
      if (!job.peer.settings.pipelined) {
        job.bytes = Math.max(0, job.cursor - channel.bufferedAmount);
        this.update(job);
      }
    }
    channel.send('end');
    job.confirming = true;
    this.update(job);
  }

  private fallback(job: Job) {
    if (this.current !== job || job.confirming || !job.sending) return;
    if (job.phase === 'direct') {
      if (!job.peer.settings.restart) return this.fail();
      job.bytes = 0;
      job.cursor = 0;
    } else if (job.phase !== 'connecting') return;
    if (this.strict(job)) return this.fail(t('transfer.noLan'));
    job.phase = 'relay';
    job.started = Date.now();
    this.update(job);
    job.pc?.close();
    this.relay(job);
  }

  // 双方与服务端都支持偏移量时才并行，旧版逐块确认。
  private relay(job: Job) {
    const parallel = this.pipelined && job.peer.settings.pipelined;
    const failed = () => { if (this.current === job) this.fail(); };
    if (job.bytes === job.size) {
      job.confirming = true;
      this.update(job);
      void this.postTo(job, { kind: 'end' }).catch(failed);
      return;
    }
    const limit = Math.min(job.size, job.bytes + (parallel ? WINDOW : 1) * CHUNK);
    while (job.cursor < limit) {
      const offset = job.cursor;
      const part = job.file!.slice(offset, offset + CHUNK);
      if (!part.size) return failed();
      job.cursor += part.size;
      void base64(part).then(data => {
        if (this.current === job) return this.postTo(job, { kind: 'chunk', data, offset: parallel ? offset : undefined });
      }).catch(failed);
    }
  }

  private append(job: Job, part: ArrayBuffer) {
    if (!part.byteLength || job.bytes + part.byteLength > job.size) return this.fail();
    job.buffers.push(part);
    job.bytes += part.byteLength;
    if (job.buffers.length >= 32) {
      job.parts.push(new Blob(job.buffers));
      job.buffers = [];
    }
    if (job.phase !== 'direct' || job.bytes === part.byteLength || job.bytes === job.size || Date.now() - job.updated >= 80) {
      this.update(job);
    }
  }

  private finish(job: Job) {
    if (this.current !== job || job.confirming) return;
    if (job.bytes !== job.size) return this.fail();
    const download = new File([...job.parts, ...job.buffers], job.name, { type: 'application/octet-stream' });
    job.confirming = true;
    // 文件已完整到达。回执等待期间的断线或取消不能丢掉本地下载。
    const secret = this.secret;
    const acknowledge = () => this.postTo(job, { kind: 'received' });
    this.receipt = acknowledge().catch(() => {
      if (secret === this.secret && !this.controller.signal.aborted) return acknowledge();
    }).catch(() => {
      if (secret === this.secret) void this.post('leave').catch(() => {});
    });
    this.holding = true;
    this.reset();
    this.result({ text: job.phase === 'direct' ? t('transfer.gotLan') : t('transfer.gotRelay'), download });
  }
}
