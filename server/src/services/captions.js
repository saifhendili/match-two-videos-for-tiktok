import fs from 'node:fs';
import path from 'node:path';
import { cleanText } from './subtitles.js';

const STYLE_PRESETS = {
  quran: {
    fontSize: 82,
    outline: 2,
    shadow: 0,
    primary: '&H00E7F5FF',
    highlight: '&H0075C7E8',
    uppercase: false,
    position: 2,
    marginV: 340,
    wordsPerLine: 5,
    maxChars: 44,
  },
  hormozi: {
    fontSize: 96,
    outline: 7,
    shadow: 3,
    primary: '&H00FFFFFF',
    highlight: '&H0022E1FF',
    uppercase: true,
    position: 2,
    marginV: 420,
    wordsPerLine: 3,
    maxChars: 18,
  },
  tiktok: {
    fontSize: 74,
    outline: 5,
    shadow: 2,
    primary: '&H00FFFFFF',
    highlight: '&H0030E0FF',
    uppercase: false,
    position: 2,
    marginV: 360,
    wordsPerLine: 4,
    maxChars: 24,
  },
  minimal: {
    fontSize: 56,
    outline: 3,
    shadow: 0,
    primary: '&H00FFFFFF',
    highlight: '&H00E0FF40',
    uppercase: false,
    position: 2,
    marginV: 300,
    wordsPerLine: 5,
    maxChars: 30,
  },
};

const hexToAss = (hex) => {
  const clean = String(hex || '#00E5FF').replace('#', '').padEnd(6, '0').slice(0, 6);
  const r = clean.slice(0, 2);
  const g = clean.slice(2, 4);
  const b = clean.slice(4, 6);
  // ASS stores colours as BGR
  return `&H00${b}${g}${r}`.toUpperCase();
};

const assTime = (seconds) => {
  const clamped = Math.max(0, seconds);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = clamped % 60;
  return `${h}:${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
};

const escapeAss = (text) =>
  String(text)
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '(')
    .replace(/\}/g, ')')
    .replace(/\r?\n/g, ' ');

/**
 * Groups words into short caption chunks (3-5 words, phrase-aware).
 */
export function groupWords(words, { wordsPerLine = 3, maxChars = 18 } = {}) {
  const chunks = [];
  let current = [];

  for (const word of words) {
    if (word.captionBoundary && current.length) {
      chunks.push(current);
      current = [];
    }
    if (word.captionCue) {
      if (current.length) chunks.push(current);
      current = [];
      chunks.push([word]);
      continue;
    }
    if (current.length && word.start - current[current.length - 1].end > 0.6) {
      chunks.push(current);
      current = [];
    }
    current.push(word);
    const text = current.map((w) => w.text).join(' ');
    const endsPhrase = /[.!?،؛؟۝]$/.test(word.text) || /[,;:]$/.test(word.text);
    if (current.length >= wordsPerLine || text.length >= maxChars || endsPhrase) {
      chunks.push(current);
      current = [];
    }
  }
  if (current.length > 0) chunks.push(current);

  return chunks.filter((chunk) => chunk.length > 0);
}

/**
 * Builds the ASS subtitle file used for burned-in animated captions.
 */
export function buildAssFile({
  words,
  timeline,
  outputPath,
  style = 'hormozi',
  position = 'lower',
  highlightColor = '#00E5FF',
  quranSourceHash = '',
  hookText = '',
  resolution = { width: 1080, height: 1920 },
}) {
  const preset = STYLE_PRESETS[style] || STYLE_PRESETS.hormozi;
  const highlight = hexToAss(highlightColor);
  const fontScale = Math.min(resolution.width, resolution.height) / 1080;
  const fontSize = Math.round(preset.fontSize * fontScale);
  const bold = ['minimal', 'quran'].includes(style) ? 0 : -1;
  const font = style === 'quran' ? 'Noto Naskh Arabic' : 'DejaVu Sans';
  const align = position === 'center' ? 5 : 2;
  const marginV = position === 'center' ? 0 : Math.round(preset.marginV * (resolution.height / 1920));

  const header = [
    '[Script Info]',
    ...(style === 'quran' && quranSourceHash ? [
      '; Quran text: Tanzil Project (Uthmani), https://tanzil.net/',
      '; License: Creative Commons Attribution 3.0, https://tanzil.net/docs/text_license',
      `; Source SHA-256: ${quranSourceHash}`,
    ] : []),
    'ScriptType: v4.00+',
    `PlayResX: ${resolution.width}`,
    `PlayResY: ${resolution.height}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Caption,${font},${fontSize},${preset.primary},${highlight},&H00101010,&H80000000,${bold},0,0,0,100,100,0,0,1,${preset.outline},${preset.shadow},${align},80,80,${marginV},1`,
    `Style: Hook,DejaVu Sans,${Math.round(preset.fontSize * 0.72)},${highlight},${highlight},&H00101010,&H80000000,-1,0,0,0,100,100,0,0,1,${Math.max(3, preset.outline - 2)},${preset.shadow},5,80,80,-${Math.round(resolution.height * 0.22)},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const events = [];

  if (hookText) {
    const hookStart = timeline[0]?.start ?? 0;
    const hookEnd = Math.min(hookStart + 3.2, timeline[timeline.length - 1]?.end ?? hookStart + 3);
    // \pos places the hook in the upper third where it stays readable.
    const hookY = Math.round(resolution.height * 0.28);
    events.push(
      `Dialogue: 1,${assTime(hookStart)},${assTime(hookEnd)},Hook,,0,0,0,,` +
        `{\\an5\\pos(${Math.round(resolution.width / 2)},${hookY})\\fad(120,120)\\fscx92\\fscy92\\t(0,180,\\fscx100\\fscy100)}` +
        `${escapeAss(hookText)}`,
    );
  }

  for (const segment of timeline) {
    const segmentWords = words
      .filter((word) => word.start < segment.sourceEnd && word.end > segment.sourceStart)
      .map((word) => ({ ...word, start: Math.max(segment.sourceStart, word.start), end: Math.min(segment.sourceEnd, word.end) }));
    if (segmentWords.length === 0) continue;

    const chunks = groupWords(segmentWords, preset);
    for (const chunk of chunks) {
      const sourceStart = chunk[0].start;
      const sourceEnd = chunk[chunk.length - 1].end;
      const timelineStart = segment.outputStart + (sourceStart - segment.sourceStart);
      const timelineEnd = segment.outputStart + (sourceEnd - segment.sourceStart);
      if (timelineEnd <= timelineStart) continue;

      if (style === 'quran') {
        const text = chunk.map((word) => escapeAss(word.text)).join(' ');
        // Keep the Arabic phrase intact so shaping and diacritics are preserved.
        // Decoration is visual only; never invent verse text or verse numbers.
        const phrase = /\p{Script=Arabic}/u.test(text) ? `\u202B${text}\u202C` : text;
        const gold = preset.highlight;
        const visibleLength = [...text.replace(/\p{Mark}/gu, '')].length;
        const phraseFontSize = Math.min(fontSize, Math.floor(resolution.width * 0.72 / Math.max(1, visibleLength * 0.35)));
        const plateHeight = Math.round(fontSize * 2);
        const plateTop = Math.round(fontSize * 0.5) + (position === 'center'
          ? Math.round((resolution.height - plateHeight) / 2)
          : resolution.height - marginV - plateHeight);
        const plateLeft = Math.round(resolution.width * 0.08);
        const plateRight = resolution.width - plateLeft;
        const plateBottom = plateTop + plateHeight;
        events.push(`Dialogue: 0,${assTime(timelineStart)},${assTime(timelineEnd)},Caption,,0,0,0,,` +
          `{\\an7\\pos(0,0)\\p1\\bord1\\shad0\\1c&H121B16&\\1a&H40&\\3c${gold}\\3a&H80&}` +
          `m ${plateLeft} ${plateTop} l ${plateRight} ${plateTop} ${plateRight} ${plateBottom} ${plateLeft} ${plateBottom}{\\p0}`);
        events.push(`Dialogue: 1,${assTime(timelineStart)},${assTime(timelineEnd)},Caption,,0,0,0,,` +
          `{\\fs${phraseFontSize}\\c${gold}}﴿ {\\c${preset.primary}}${phrase}{\\c${gold}} ﴾`);
        continue;
      }

      if (style === 'minimal') {
        const phrase = chunk.map((word) => escapeAss(word.text)).join(' ');
        events.push(`Dialogue: 0,${assTime(timelineStart)},${assTime(timelineEnd)},Caption,,0,0,0,,${phrase}`);
        continue;
      }

      // One event per word: the whole phrase stays on screen while the
      // highlight travels word by word, exactly like a viral short.
      for (let index = 0; index < chunk.length; index += 1) {
        const word = chunk[index];
        const wordTimelineStart = segment.outputStart + (word.start - segment.sourceStart);
        const nextWord = chunk[index + 1];
        const wordTimelineEnd = nextWord
          ? segment.outputStart + (nextWord.start - segment.sourceStart)
          : timelineEnd;

        if (wordTimelineEnd <= wordTimelineStart) continue;

        const phrase = chunk
          .map((item, itemIndex) => {
            const text = preset.uppercase ? item.text.toUpperCase() : item.text;
            const color = itemIndex === index ? highlight : preset.primary;
            return `{\\c${color}}${escapeAss(text)}{\\c${preset.primary}}`;
          })
          .join(' ');

        const popIn =
          index === 0 && style === 'hormozi'
            ? '{\\fad(70,70)\\fscx88\\fscy88\\t(0,120,\\fscx100\\fscy100)}'
            : '';

        events.push(
          `Dialogue: 0,${assTime(wordTimelineStart)},${assTime(wordTimelineEnd)},Caption,,0,0,0,,${popIn}${phrase}`,
        );
      }
    }
  }

  const content = `${[...header, ...events].join('\n')}\n`;
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, content, 'utf8');
  return outputPath;
}

/**
 * Extracts a plain transcript string for AI prompting.
 */
export function transcriptToText(segments, maxChars = 20000) {
  return segments
    .filter((segment) => segment.text)
    .map((segment) => `[${segment.start.toFixed(1)}s] ${segment.text}`)
    .join('\n')
    .slice(0, maxChars);
}

export { cleanText, STYLE_PRESETS };
