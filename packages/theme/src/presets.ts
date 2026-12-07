// 内置预设：唯一来源是 ../presets/*.json。加载时按预设规则校验，格式出错直接抛错（构建和单测都会失败）。
import crispJson from '../presets/crisp.json' with { type: 'json' };
import paperJson from '../presets/paper.json' with { type: 'json' };
import softJson from '../presets/soft.json' with { type: 'json' };
import type { Base, Preset } from './types.ts';
import { validatePreset } from './validate.ts';

function load(raw: unknown, id: Base): Preset {
  const r = validatePreset(raw);
  if (!r.ok) throw new Error(`预设 ${id} 格式错误：${r.errors.map((e) => e.message).join('；')}`);
  if (r.value.id !== id) throw new Error(`预设文件 ${id}.json 的 id 应为 ${id}`);
  return r.value;
}

export const PRESETS: Record<Base, Preset> = {
  crisp: load(crispJson, 'crisp'),
  paper: load(paperJson, 'paper'),
  soft: load(softJson, 'soft'),
};

export const PRESET_ORDER: Base[] = ['crisp', 'paper', 'soft'];

/** 预设的一句话说明，外观设置页的卡片使用。 */
export const PRESET_NOTES: Record<Base, string> = {
  crisp: '中性灰阶、细线分区，同屏信息最多',
  paper: '暖白纸面、宋体正文，适合长文阅读',
  soft: '浅灰画布、大圆角，触屏更顺手',
};
