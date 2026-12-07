import { useMemo } from 'react';
import qrcode from 'qrcode-generator';

/** 四周静区（QR 规范要求至少 4 个模块宽）。 */
const QUIET = 4;

/**
 * 本地生成的二维码（qrcode-generator，不请求任何外部服务）。
 * 无论浅色还是深色主题都固定为白底黑码并自带静区，深色界面下也能被扫码软件识别。
 * 每行连续的深色模块合并成一段路径，SVG 体积小，缩放不糊。
 */
export function QrCode({ text, size = 132, label }: { text: string; size?: number; label: string }) {
  const { d, n } = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const count = q.getModuleCount();
    let path = '';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (!q.isDark(r, c)) continue;
        let len = 1;
        while (c + len < count && q.isDark(r, c + len)) len++;
        path += `M${c + QUIET} ${r + QUIET}h${len}v1h-${len}z`;
        c += len - 1;
      }
    }
    return { d: path, n: count + QUIET * 2 };
  }, [text]);
  return (
    <svg className="qr" role="img" aria-label={label} viewBox={`0 0 ${n} ${n}`} width={size} height={size} shapeRendering="crispEdges">
      <rect width={n} height={n} fill="#ffffff" />
      <path d={d} fill="#000000" />
    </svg>
  );
}
