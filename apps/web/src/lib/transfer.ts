import { request } from '../api/client';
import { t } from '../i18n';
import { getToken } from './settings';

export interface Settings { label: string; strict: boolean; limit: number }
export interface Peer { id: string; settings: Settings }
type Message =
  | { kind: 'offer'; name: string; size: number }
  | { kind: 'sdp'; sdp: string }
  | { kind: 'chunk'; data: string }
  | { kind: 'accept' | 'ack' | 'end' | 'received' | 'cancel' };
interface Envelope { from: string; job: string; message: Message }
interface Batch { peers: Peer[]; messages: Envelope[] }
export interface Progress {
  peer: Peer;
  name: string;
  size: number;
  bytes: number;
  sending: boolean;
  phase: 'waiting' | 'connecting' | 'direct' | 'relay';
}
interface Job extends Progress {
  id: string;
  file?: File;
  pc?: RTCPeerConnection;
  parts: BlobPart[];
  buffers: ArrayBuffer[];
  timer?: number;
  fallback?: number;
}
export interface Result { text: string; download?: File; error?: boolean }
const MiB = 1024 * 1024;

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

  constructor(
    private settings: Settings,
    private peers: (peers: Peer[] | null) => void,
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
        await this.post('join', { settings: this.settings });
        while (!this.controller.signal.aborted) {
          const batch = await this.post<Batch>('poll');
          if (this.controller.signal.aborted) return;
          this.devices = batch.peers;
          this.peers(batch.peers);
          for (const event of batch.messages) await this.handle(event);
          if (this.current && !this.devices.some(p => p.id === this.current?.peer.id)) this.fail();
        }
      } catch {
        if (this.controller.signal.aborted) return;
        if (this.current) this.fail();
        this.peers(null);
        await this.post('leave').catch(() => {});
        this.secret = randomId();
        await new Promise(resolve => setTimeout(resolve, 2500));
      }
    }
  }

  close() {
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
    job.timer = window.setTimeout(() => this.fail(), 90000);
    const { peer, name, size, bytes, sending, phase } = job;
    this.progress({ peer, name, size, bytes, sending, phase });
  }

  send(peer: Peer, file: File) {
    if (this.current) return;
    const limit = Math.min(this.settings.limit, peer.settings.limit);
    if (file.size > limit * MiB) {
      this.result({ text: t('transfer.tooBig', { limit }), error: true });
      return;
    }
    const job: Job = {
      id: randomId(), peer, name: file.name, size: file.size, bytes: 0,
      sending: true, phase: 'waiting', file, parts: [], buffers: [],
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
      if (this.current || message.size > this.settings.limit * MiB) {
        await this.post('send', { to: from, job: id, message: { kind: 'cancel' } }).catch(() => {});
        return;
      }
      this.current = {
        id, peer, name: message.name.replace(/[\\/\u0000-\u001f]/g, '_'), size: message.size,
        bytes: 0, sending: false, phase: 'waiting', parts: [], buffers: [],
      };
      this.update(this.current);
      return;
    }
    const job = this.current;
    if (!job || job.id !== id || job.peer.id !== from) return;
    if (message.kind === 'cancel') {
      this.reset();
      this.result({ text: t('transfer.cancelled'), error: true });
      return;
    }
    if (job.phase === 'waiting') {
      if (!job.sending || message.kind !== 'accept') return;
      job.phase = 'connecting';
      this.update(job);
      job.fallback = window.setTimeout(() => this.fallback(job), 6500);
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
      if (message.kind === 'ack' && job.phase === 'relay') await this.relay(job);
      if (message.kind === 'received' && job.bytes === job.size) {
        this.reset();
        this.result({ text: t('transfer.sent') });
      }
    } else if (message.kind === 'chunk' || message.kind === 'end') {
      if (this.strict(job) || job.phase === 'direct') return this.fail();
      job.phase = 'relay';
      job.pc?.close();
      if (message.kind !== 'chunk') return this.finish(job);
      const buffer = Uint8Array.from(atob(message.data), c => c.charCodeAt(0)).buffer;
      this.append(job, buffer);
      if (job === this.current) await this.postTo(job, { kind: 'ack' });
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
        void this.stream(job, channel).catch(() => { if (job === this.current) this.fail(); });
      };
      await pc.setLocalDescription(await pc.createOffer());
    } else {
      pc.ondatachannel = ({ channel }) => {
        channel.binaryType = 'arraybuffer';
        channel.onmessage = ({ data }) => {
          if (this.current !== job || job.phase === 'relay') return;
          job.phase = 'direct';
          if (data === 'end') void this.finish(job);
          else if (data instanceof ArrayBuffer) this.append(job, data);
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
    while (job.bytes < file.size) {
      while (channel.bufferedAmount > 2 * MiB && job === this.current && channel.readyState === 'open') {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      if (job !== this.current) return;
      const part = await file.slice(job.bytes, job.bytes + 32768).arrayBuffer();
      if (job !== this.current) return;
      if (!part.byteLength) throw new Error('Empty file slice');
      channel.send(part);
      job.bytes += part.byteLength;
      this.update(job);
    }
    channel.send('end');
  }

  private fallback(job: Job) {
    if (this.current !== job || job.phase !== 'connecting') return;
    if (this.strict(job)) return this.fail(t('transfer.noLan'));
    job.phase = 'relay';
    job.pc?.close();
    void this.relay(job).catch(() => { if (job === this.current) this.fail(); });
  }

  // 中转每次只允许一个分块在途，收到对端确认后再读下一块。
  private async relay(job: Job) {
    if (job.bytes === job.size) return this.postTo(job, { kind: 'end' });
    const part = job.file!.slice(job.bytes, job.bytes + 384 * 1024);
    if (!part.size) throw new Error('Empty file slice');
    const data = await base64(part);
    if (job !== this.current) return;
    job.bytes += part.size;
    this.update(job);
    await this.postTo(job, { kind: 'chunk', data });
  }

  private append(job: Job, part: ArrayBuffer) {
    if (!part.byteLength || job.bytes + part.byteLength > job.size) return this.fail();
    job.buffers.push(part);
    job.bytes += part.byteLength;
    if (job.buffers.length >= 32) {
      job.parts.push(new Blob(job.buffers));
      job.buffers = [];
    }
    this.update(job);
  }

  private async finish(job: Job) {
    if (job.bytes !== job.size) return this.fail();
    const download = new File([...job.parts, ...job.buffers], job.name, { type: 'application/octet-stream' });
    clearTimeout(job.timer);
    await this.postTo(job, { kind: 'received' }).catch(() => {});
    if (this.current !== job) return;
    this.reset();
    this.result({ text: job.phase === 'direct' ? t('transfer.gotLan') : t('transfer.gotRelay'), download });
  }
}
