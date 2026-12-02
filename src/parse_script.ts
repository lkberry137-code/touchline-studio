export type SpeakerId = string;

export interface PronunciationRule {
  pattern: string;
  flags?: string;
  replacement: string;
}

export interface DialogueTurn {
  index: number;
  speaker: SpeakerId;
  text: string;
  stageDirection?: string;
  chapterTitle?: string;
  /** True when the turn ends with an interruption em-dash (shorter pause before next speaker). */
  isInterrupted?: boolean;
  /** Optional explicit pause override in ms (e.g. from [PAUSE: 800]). */
  pauseAfterMsOverride?: number;
}

export interface ScriptChapter {
  index: number;
  title: string;
  turns: DialogueTurn[];
}

const PAUSE_TAG_RE = /\[PAUSE:\s*(\d+)\s*\]/gi;
const CHAPTER_HEADER_RE =
  /^(?:##+\s+(.+)|\[?\d{2}:\d{2}\s*[–-]\s*\d{2}:\d{2}\]?\s*(.+))$/;

function buildSpeakerRegex(speakers: string[]): RegExp {
  const escaped = speakers.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const alternation = escaped.join("|");
  return new RegExp(
    `^\\s*(?:\\*\\*|\\[)?(${alternation})(?:\\*\\*|\\])?(?:\\s*\\(([^)]+)\\))?(?:\\*\\*)?\\s*:\\s*(.+)$`,
    "i"
  );
}

function buildNonDialogueRegex(speakers: string[]): RegExp {
  const escaped = speakers.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const alternation = escaped.join("|");
  return new RegExp(
    `^(?:#|---|\\[?\\d{2}:\\d{2}\\s*[–-]\\s*\\d{2}:\\d{2}\\]?|\\[SFX:|THE GASLIGHT WEEKLY\\b|VOCAL & ACCENT PRODUCTION NOTES|Episode Title:|Format:|Tone:|Accent:|Role:|Vocal Habits:|(?:${alternation})\\s*\\([^)]*\\)\\s*:\\s*$)`,
    "i"
  );
}

function cleanSpokenText(raw: string): {
  text: string;
  pauseOverride?: number;
} {
  let pauseOverride: number | undefined;

  const withoutPause = raw.replace(PAUSE_TAG_RE, (_match, ms: string) => {
    const parsed = Number.parseInt(ms, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      pauseOverride = parsed;
    }
    return " ";
  });

  const text = withoutPause
    .replace(/\[SFX:[^\]]*\]/gi, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();

  return { text, pauseOverride };
}

export function applyPronunciations(
  text: string,
  rules: PronunciationRule[]
): string {
  let result = text;
  for (const rule of rules) {
    const regex = new RegExp(rule.pattern, rule.flags ?? "g");
    result = result.replace(regex, rule.replacement);
  }
  return result;
}

function splitIntoChunks(text: string, maxChars = 450): string[] {
  if (text.length <= maxChars) return [text];

  const sentences = text.split(/(?<=[.!?])\s+/);
  const chunks: string[] = [];
  let current = "";

  for (const s of sentences) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    if ((current + " " + trimmed).trim().length <= maxChars) {
      current = current ? `${current} ${trimmed}` : trimmed;
    } else {
      if (current) chunks.push(current);
      current = trimmed;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

export function parseScript(
  markdown: string,
  pronunciations: PronunciationRule[] = [],
  speakers: string[] = ["LUKE", "FRED"],
  maxCharsPerChunk = 450
): DialogueTurn[] {
  const speakerRe = buildSpeakerRegex(speakers);
  const nonDialogueRe = buildNonDialogueRegex(speakers);

  const turns: DialogueTurn[] = [];
  let activeSpeaker: SpeakerId | null = null;
  let activeDirection: string | undefined;
  let currentChapter = "Episode";
  let buffer: string[] = [];

  const flush = () => {
    if (!activeSpeaker || buffer.length === 0) return;
    const { text: cleaned, pauseOverride } = cleanSpokenText(buffer.join(" "));
    if (cleaned) {
      const normalized = applyPronunciations(cleaned, pronunciations);
      const chunks =
        maxCharsPerChunk > 0
          ? splitIntoChunks(normalized, maxCharsPerChunk)
          : [normalized];
      chunks.forEach((chunk, chunkIdx) => {
        const isLastChunk = chunkIdx === chunks.length - 1;
        turns.push({
          index: turns.length,
          speaker: activeSpeaker!,
          text: chunk,
          stageDirection: chunkIdx === 0 ? activeDirection : undefined,
          chapterTitle: currentChapter,
          isInterrupted: isLastChunk && /—\s*$/.test(chunk),
          pauseAfterMsOverride: isLastChunk ? pauseOverride : 80,
        });
      });
    }
    buffer = [];
    activeDirection = undefined;
  };

  for (const rawLine of markdown.split(/\r?\n/)) {
    const trimmed = rawLine.trim();

    if (trimmed === "") {
      if (activeSpeaker && buffer.length > 0) {
        flush();
        activeSpeaker = null;
      }
      continue;
    }

    const chapterMatch = trimmed.match(CHAPTER_HEADER_RE);
    if (chapterMatch) {
      flush();
      activeSpeaker = null;
      currentChapter = (chapterMatch[1] || chapterMatch[2] || "Section").trim();
      continue;
    }

    if (nonDialogueRe.test(trimmed)) {
      flush();
      activeSpeaker = null;
      continue;
    }

    const match = trimmed.match(speakerRe);
    if (match) {
      flush();
      activeSpeaker = match[1].toUpperCase();
      activeDirection = match[2]?.trim();
      buffer.push(match[3].trim());
    } else if (activeSpeaker) {
      buffer.push(trimmed);
    }
  }

  flush();
  return turns;
}

export function parseChapters(
  markdown: string,
  pronunciations: PronunciationRule[] = [],
  speakers: string[] = ["LUKE", "FRED"]
): ScriptChapter[] {
  // Don't artificially split single speaker turns at 450 chars in multi-speaker chapter mode
  const turns = parseScript(markdown, pronunciations, speakers, 0);
  const chapters: ScriptChapter[] = [];

  for (const turn of turns) {
    const title = turn.chapterTitle ?? "Episode";
    const last = chapters[chapters.length - 1];
    if (!last || last.title !== title) {
      chapters.push({ index: chapters.length, title, turns: [turn] });
    } else {
      last.turns.push(turn);
    }
  }

  return chapters;
}
