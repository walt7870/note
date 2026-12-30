import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { ImageIcon } from 'lucide-react';
import { t } from '../i18n';

async function decode(source: HTMLVideoElement | ImageBitmap, canvas: HTMLCanvasElement) {
  const { default: jsQR } = await import('jsqr');
  const camera = source instanceof HTMLVideoElement;
  const w = camera ? source.videoWidth : source.width;
  const h = camera ? source.videoHeight : source.height;
  if (!w || !h) return;
  // 只读取取景框内的正方形。相册图片保留全幅，限制识别开销。
  const width = camera ? Math.min(w, h) : w;
  const height = camera ? width : h;
  const scale = Math.min(1, (camera ? 640 : 1800) / Math.max(width, height));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(source, (w - width) / 2, (h - height) / 2, width, height, 0, 0, canvas.width, canvas.height);
  const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(frame.data, frame.width, frame.height, { inversionAttempts: 'dontInvert' })?.data;
}

export function TransferScanner({ onScan, onClose }: { onScan: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [image, setImage] = useState<File>();
  const [error, setError] = useState(false);
  const found = useEffectEvent(onScan);

  useEffect(() => {
    let active = true;
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    const canvas = document.createElement('canvas');
    const preview = video.current;
    function stop() {
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      if (preview) preview.srcObject = null;
    }
    async function scan() {
      if (!active || !preview) return;
      try {
        const text = await decode(preview, canvas);
        if (!active) return;
        if (text) {
          stop();
          found(text);
        } else {
          timer = window.setTimeout(scan, 180);
        }
      } catch {
        stop();
        if (active) setUnavailable(true);
      }
    }
    async function start() {
      if (image) {
        try {
          const bitmap = await createImageBitmap(image);
          try {
            const text = await decode(bitmap, canvas);
            if (active && text) return found(text);
          } finally {
            bitmap.close();
          }
        } catch { /* 无法解码的图片允许重新选择。 */ }
        if (active) {
          setError(true);
          setImage(undefined);
        }
        return;
      }
      if (!preview || unavailable || !active) return;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
        if (!active) return stop();
        preview.srcObject = stream;
        await preview.play();
        void scan();
      } catch {
        stop();
        if (active) setUnavailable(true);
      }
    }
    function suspend() {
      if (!document.hidden || image || unavailable) return;
      active = false;
      stop();
      setUnavailable(true);
    }
    document.addEventListener('visibilitychange', suspend);
    queueMicrotask(() => { if (active) void start(); });
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', suspend);
      stop();
    };
  }, [image, unavailable]);

  return <section className="transfer-scanner">
    <strong>{t('transfer.aim')}</strong>
    {image ? <p role="status">{t('transfer.reading')}</p> : unavailable
      ? <p className="hint" role="status">{t('transfer.noCamera')}</p>
      : <video ref={video} muted playsInline />}
    {error && <p className="field-error" role="alert">{t('transfer.noCode')}</p>}
    <input ref={input} hidden type="file" accept="image/*" onChange={event => {
      setError(false);
      setImage(event.target.files?.[0]);
      event.target.value = '';
    }} />
    <div className="transfer-actions">
      <button className="btn" onClick={onClose}>{t('common.cancel')}</button>
      <button className="btn btn-primary" disabled={!!image} onClick={() => input.current?.click()}>
        <ImageIcon size={17} />{t('transfer.album')}
      </button>
    </div>
  </section>;
}
