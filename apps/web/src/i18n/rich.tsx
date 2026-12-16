import { Fragment, type ReactNode } from 'react';
import { t, type Key } from './index.ts';
import type { Params } from './core.ts';

/**
 * 带元素的整句：语言包里写 `去 {link} 查看`，代码里 rich('x', { link: <a>…</a> })。
 * 句子保持完整（译文可以调整元素位置），不要把一句话拆成几个键拼接。
 * 文本参数（字符串、数字）同 t() 一样替换；元素参数按位置插入。
 */
export function rich(key: Key, nodes: Record<string, ReactNode>, params?: Params): ReactNode {
  const text = t(key, params);
  const parts = text.split(/\{(\w+)\}/g);
  return parts.map((part, i) => (i % 2 === 1 ? <Fragment key={i}>{part in nodes ? nodes[part] : `{${part}}`}</Fragment> : part));
}
