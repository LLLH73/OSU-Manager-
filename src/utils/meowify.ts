import type { UiLanguage } from '../types';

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
const KAOMOJI_TOKENS = [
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
const MEOW_SEPS = ['~', '！', '~！', ' ', ' ', ' ~ ', '！ '] as const;

const MEOW_CACHE_MAX = 8000;
const meowCache = new Map<string, string>();
const producedMeowSet = new Set<string>();

function recordProducedMeow(text: string): void {
  if (!text) return;
  if (producedMeowSet.size >= MEOW_CACHE_MAX) {
    producedMeowSet.clear();
  }
  producedMeowSet.add(text);
}

export function isProducedMeow(text: string): boolean {
  return producedMeowSet.has(text) || producedMeowSet.has(text.trim());
}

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

export function hasReadableToken(str: string): boolean {
  return /[\p{L}\p{N}]/u.test(str);
}

/**
 * Deterministic, width-proportional cat-language generator.
 * Replaces readable strings with playful meows, hisses, "哈基米", punctuation and cat kaomoji.
 */
export function meowify(input: string): string {
  if (!input) return input;
  const match = input.match(/^(\s*)([\s\S]*?)(\s*)$/);
  if (!match) return input;
  const lead = match[1];
  const core = match[2];
  const trail = match[3];
  if (!core || !hasReadableToken(core)) return input;
  if (producedMeowSet.has(core) || producedMeowSet.has(input)) {
    return input;
  }

  const cached = meowCache.get(core);
  if (cached !== undefined) {
    const out = `${lead}${cached}${trail}`;
    recordProducedMeow(out);
    return out;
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
    const maxKaomojis = targetW >= 26 ? 2 : 1;
    let kaomojiUsed = 0;
    const kaomojiStep = includeKaomoji ? (nextInt(2) === 0 ? 1 : 2) : -1;

    let step = 0;
    while (currentW < targetW && step < 48) {
      let token: string;
      if (
        includeKaomoji &&
        kaomojiUsed < maxKaomojis &&
        (step === kaomojiStep || (targetW >= 26 && currentW > targetW * 0.58 && kaomojiUsed === 1))
      ) {
        const kao = KAOMOJI_TOKENS[nextInt(KAOMOJI_TOKENS.length)];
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

      const sep = parts.length === 0 ? '' : MEOW_SEPS[nextInt(MEOW_SEPS.length)];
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

  if (meowCache.size >= MEOW_CACHE_MAX) {
    const oldest = meowCache.keys().next().value;
    if (oldest !== undefined) meowCache.delete(oldest);
  }
  meowCache.set(core, result);
  recordProducedMeow(result);

  const full = `${lead}${result}${trail}`;
  recordProducedMeow(full);
  return full;
}

export function maybeMeow(text: string, lang: UiLanguage): string {
  return lang === 'meow' ? meowify(text) : text;
}

const SKIP_TAGS: ReadonlySet<string> = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'TEXTAREA',
  'TITLE',
]);

const TRANSLATED_ATTRS = ['placeholder', 'title', 'aria-label'] as const;

function isSkippedElement(el: Element | null): boolean {
  let cur: Element | null = el;
  while (cur) {
    if (SKIP_TAGS.has(cur.tagName)) return true;
    if (cur.getAttribute('data-no-meow') === 'true') return true;
    if (cur instanceof HTMLElement && cur.isContentEditable) return true;
    cur = cur.parentElement;
  }
  return false;
}

/**
 * Observes DOM text nodes and accessibility/tooltip attributes while in Meow mode,
 * safely translating unhandled static/dynamic labels and cleanly restoring them on exit.
 */
export function startMeowDomObserver(): () => void {
  if (typeof document === 'undefined' || !document.body) {
    return () => {};
  }

  const trackedText = new Map<Text, { raw: string; meowed: string }>();
  const trackedAttrs = new Map<Element, Map<string, { raw: string; meowed: string }>>();
  let savedTitle: { raw: string; meowed: string } | null = null;
  let applying = false;
  let stopped = false;

  const pruneDisconnected = () => {
    if (trackedText.size > 2000) {
      for (const node of trackedText.keys()) {
        if (!node.isConnected) trackedText.delete(node);
      }
    }
    if (trackedAttrs.size > 2000) {
      for (const el of trackedAttrs.keys()) {
        if (!el.isConnected) trackedAttrs.delete(el);
      }
    }
  };

  const applyTitle = () => {
    const cur = document.title;
    if (!cur || !hasReadableToken(cur)) return;
    if (savedTitle && cur === savedTitle.meowed) return;
    if (isProducedMeow(cur)) {
      savedTitle = null;
      return;
    }
    const meowed = meowify(cur);
    savedTitle = { raw: cur, meowed };
    document.title = meowed;
  };

  const processTextNode = (node: Text) => {
    const parent = node.parentElement;
    if (!parent || isSkippedElement(parent)) return;
    const cur = node.nodeValue;
    if (!cur || !hasReadableToken(cur)) return;

    const existing = trackedText.get(node);
    if (existing && cur === existing.meowed) return;

    if (isProducedMeow(cur)) {
      if (existing) trackedText.delete(node);
      return;
    }

    const meowed = meowify(cur);
    trackedText.set(node, { raw: cur, meowed });
    if (cur !== meowed) {
      node.nodeValue = meowed;
    }
  };

  const processElementAttributes = (el: Element) => {
    if (isSkippedElement(el)) return;
    for (const attr of TRANSLATED_ATTRS) {
      const cur = el.getAttribute(attr);
      if (!cur || !hasReadableToken(cur)) continue;

      let attrMap = trackedAttrs.get(el);
      const existing = attrMap?.get(attr);
      if (existing && cur === existing.meowed) continue;

      if (isProducedMeow(cur)) {
        attrMap?.delete(attr);
        continue;
      }

      const meowed = meowify(cur);
      if (!attrMap) {
        attrMap = new Map();
        trackedAttrs.set(el, attrMap);
      }
      attrMap.set(attr, { raw: cur, meowed });
      if (cur !== meowed) {
        el.setAttribute(attr, meowed);
      }
    }
  };

  const scanSubtree = (root: Node) => {
    if (root.nodeType === Node.TEXT_NODE) {
      processTextNode(root as Text);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE) return;
    const rootEl = root as Element;
    if (isSkippedElement(rootEl)) return;

    processElementAttributes(rootEl);

    const walker = document.createTreeWalker(
      rootEl,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    );
    let node: Node | null = walker.nextNode();
    while (node) {
      if (node.nodeType === Node.TEXT_NODE) {
        processTextNode(node as Text);
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        processElementAttributes(node as Element);
      }
      node = walker.nextNode();
    }
  };

  const observer = new MutationObserver((mutations) => {
    if (stopped || applying) return;
    applying = true;
    try {
      for (const m of mutations) {
        if (m.type === 'characterData') {
          if (m.target.nodeType === Node.TEXT_NODE) {
            processTextNode(m.target as Text);
          }
        } else if (m.type === 'attributes') {
          if (m.target.nodeType === Node.ELEMENT_NODE) {
            processElementAttributes(m.target as Element);
          }
        } else if (m.type === 'childList') {
          for (const added of m.addedNodes) {
            scanSubtree(added);
          }
        }
      }
      pruneDisconnected();
    } finally {
      observer.takeRecords();
      applying = false;
    }
  });

  applying = true;
  try {
    applyTitle();
    scanSubtree(document.body);
  } finally {
    applying = false;
  }

  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...TRANSLATED_ATTRS],
  });

  return () => {
    stopped = true;
    observer.disconnect();
    observer.takeRecords();

    if (savedTitle && document.title === savedTitle.meowed) {
      document.title = savedTitle.raw;
    }
    savedTitle = null;

    for (const [node, entry] of trackedText) {
      if (node.isConnected && node.nodeValue === entry.meowed) {
        node.nodeValue = entry.raw;
      }
    }
    trackedText.clear();

    for (const [el, attrMap] of trackedAttrs) {
      if (!el.isConnected) continue;
      for (const [attr, entry] of attrMap) {
        if (el.getAttribute(attr) === entry.meowed) {
          el.setAttribute(attr, entry.raw);
        }
      }
    }
    trackedAttrs.clear();
  };
}
