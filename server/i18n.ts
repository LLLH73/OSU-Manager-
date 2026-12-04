import { getConfig } from './config.js';
import type { UiLanguage } from './types.js';

const SHORT_MEOWS = ['喵', '哈', '喵!', '哈!', '喵~', 'ha', '咪', '呜', 'nya'] as const;
const MID_MEOWS = [
  '喵喵',
  'meow',
  '喵呜~',
  '哈基米',
  '喵~！',
  'ha~!',
  '哈哈!',
  'meow~',
  'nya~',
  '咪~!',
  '呼噜~',
  '哈~！',
  'mew~',
] as const;
const WORD_MEOWS = [
  '喵',
  '喵喵',
  '喵呜',
  '喵嗷',
  '哈',
  '哈气',
  '哈哈',
  '哈基米',
  '咪',
  '咪呜',
  '呼噜',
  '咕噜',
  '喵喵喵',
  'meow',
  'mew',
  'meooow',
  'ha',
  'haha',
  'nya',
  'nyan',
  'purr',
  'mrrp',
  'hiss',
  'hakimi',
] as const;
const KAOMOJIS = [
  '(=^･ω･^=)',
  '(=・ω・=)',
  "(ฅ'ω'ฅ)",
  '(=^･^=)',
  '(ΦωΦ)',
  'ฅ^•ﻌ•^ฅ',
  '^._.^',
  '(=^･ｪ･^=)',
  '>ω<',
  ':3',
  '(=´∇｀=)',
  '(ﾐⓛᆽⓛﾐ)',
  'ヾ(=ﾟ･ﾟ=)ﾉ',
  '/ᐠ｡ꞈ｡ᐟ\\',
] as const;
const PUNCTS = ['~', '！', '~！', ' ', ' ', ' ~ ', '！ '] as const;

const serverMeowCache = new Map<string, string>();

function fnv1aHash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) || 1;
}

function visualWidth(str: string): number {
  let w = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code >= 0x1100) {
      w += 2;
    } else {
      w += 1;
    }
  }
  return w;
}

function hasReadableToken(str: string): boolean {
  return /[\p{L}\p{N}]/u.test(str);
}

/**
 * Deterministic width-proportional meowification for backend messages and mirror metadata.
 */
export function meowifyServer(input: string): string {
  if (!input) return input;
  const match = input.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!match) return input;
  const lead = match[1];
  const core = match[2];
  const trail = match[3];
  if (!core || !hasReadableToken(core)) return input;

  const cached = serverMeowCache.get(core);
  if (cached !== undefined) {
    return `${lead}${cached}${trail}`;
  }

  let state = fnv1aHash(core);
  const nextInt = (max: number): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) % max;
  };

  const targetW = Math.max(1, visualWidth(core));
  let result = '';

  if (targetW <= 2) {
    result = SHORT_MEOWS[nextInt(SHORT_MEOWS.length)];
  } else if (targetW <= 5) {
    result = MID_MEOWS[nextInt(MID_MEOWS.length)];
  } else {
    const parts: string[] = [];
    let currentW = 0;
    const includeKaomoji = targetW >= 7 && nextInt(100) < 55;
    const maxKaomojiCount = targetW >= 26 ? 2 : 1;
    let kaomojiUsed = 0;
    const kaomojiSlot = includeKaomoji ? (nextInt(2) === 0 ? 1 : 2) : -1;

    let step = 0;
    while (currentW < targetW && step < 48) {
      let token: string;
      if (
        includeKaomoji &&
        kaomojiUsed < maxKaomojiCount &&
        (step === kaomojiSlot || (targetW >= 26 && currentW > targetW * 0.58 && kaomojiUsed === 1))
      ) {
        const kao = KAOMOJIS[nextInt(KAOMOJIS.length)];
        const kaoW = visualWidth(kao);
        if (kaoW <= targetW * 0.58 && currentW + kaoW <= targetW + 6) {
          token = kao;
          kaomojiUsed += 1;
        } else {
          token = WORD_MEOWS[nextInt(WORD_MEOWS.length)];
        }
      } else {
        token = WORD_MEOWS[nextInt(WORD_MEOWS.length)];
      }

      const sep = parts.length === 0 ? '' : PUNCTS[nextInt(PUNCTS.length)];
      const pieceW = visualWidth(sep) + visualWidth(token);
      if (parts.length > 0 && currentW + pieceW > targetW + 3) {
        break;
      }
      if (sep) parts.push(sep);
      parts.push(token);
      currentW += pieceW;
      step += 1;
    }

    if (parts.length === 0) {
      parts.push(MID_MEOWS[nextInt(MID_MEOWS.length)]);
    }

    result = parts.join('');
    if (/[?？]$/.test(core)) {
      result += '？';
    } else if (/(\.\.\.|…)$/.test(core)) {
      result += '~...';
    } else if (/[:：]$/.test(core)) {
      result += '~：';
    } else if (/[!！]$/.test(core) && !/[!！]$/.test(result)) {
      result += '！';
    } else if (!/[!！~?？]$/.test(result) && nextInt(100) < 45) {
      result += nextInt(2) === 0 ? '~' : '！';
    }
  }

  if (serverMeowCache.size >= 4000) {
    const oldest = serverMeowCache.keys().next().value;
    if (oldest !== undefined) serverMeowCache.delete(oldest);
  }
  serverMeowCache.set(core, result);
  return `${lead}${result}${trail}`;
}

export function getServerLang(): UiLanguage {
  const lang = getConfig().language;
  return lang === 'en' ? 'en' : lang === 'meow' ? 'meow' : 'zh';
}

export function isServerEn(): boolean {
  return getServerLang() === 'en';
}

export function isServerMeow(): boolean {
  return getServerLang() === 'meow';
}

export function st(zh: string, en: string): string {
  const lang = getServerLang();
  if (lang === 'en') return en;
  if (lang === 'meow') return meowifyServer(zh);
  return zh;
}
