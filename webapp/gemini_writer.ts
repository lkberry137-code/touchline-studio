import { ShowRecord } from "./db.js";

export const ACCENT_PRESETS: Record<
  string,
  { label: string; promptDescription: string }
> = {
  neutral_uk: {
    label: "Neutral Modern British",
    promptDescription:
      "Natural, neutral modern British English. Relaxed, conversational, dry understated wit like Guardian Football Weekly. Clear and grounded—no exaggerated regional accent and no Americanisms.",
  },
  bristol_subtle: {
    label: "Subtle Bristol / West Country",
    promptDescription:
      "Authentic, natural contemporary Bristol / West Country British English (modern Bristolian accent, subtle rhotic r and warm West Country vowels—grounded and real like a fan in a pub, NEVER a caricature or pirate voice).",
  },
  northern_subtle: {
    label: "Warm Northern English",
    promptDescription:
      "Warm, natural Northern English accent (Yorkshire / Lancashire / Manchester adjacent, grounded and conversational—never exaggerated caricature and never American).",
  },
  london_crisp: {
    label: "Crisp London / South East",
    promptDescription:
      "Crisp, articulate contemporary London / Home Counties British English. Quick-talking, conversational, dry humour—never American.",
  },
  scottish_warm: {
    label: "Natural Scottish",
    promptDescription:
      "Natural, warm contemporary Scottish English (Glasgow / Edinburgh adjacent), clear and conversational football pundit cadence—never caricature.",
  },
  scouse_subtle: {
    label: "Subtle Liverpool / Merseyside",
    promptDescription:
      "Natural, understated modern Merseyside / Liverpool British English—warm, sharp football banter, never caricature.",
  },
  geordie_subtle: {
    label: "Warm North East / Geordie",
    promptDescription:
      "Warm, natural modern North East England accent—friendly, dry football supporter cadence, never caricature.",
  },
};

export const GEMINI_VOICES = [
  { id: "Charon", label: "Charon (Male — Relaxed, Informative)" },
  { id: "Orus", label: "Orus (Male — Firm, Warm)" },
  { id: "Algenib", label: "Algenib (Male — Gravelly, Veteran)" },
  { id: "Puck", label: "Puck (Male — Lively, Upbeat)" },
  { id: "Fenrir", label: "Fenrir (Male — Energetic)" },
  { id: "Iapetus", label: "Iapetus (Male — Clear, Measured)" },
  { id: "Erinome", label: "Erinome (Female — Clear, Crisp)" },
  { id: "Zephyr", label: "Zephyr (Female — Bright, Articulated)" },
  { id: "Kore", label: "Kore (Female — Firm, Direct)" },
  { id: "Sulafat", label: "Sulafat (Female — Warm)" },
];

export function buildHostProfile(
  role: "host" | "cohost",
  accentKey: string
): string {
  const accent =
    ACCENT_PRESETS[accentKey]?.promptDescription ??
    ACCENT_PRESETS.neutral_uk.promptDescription;
  const roleHint =
    role === "host"
      ? "Podcast host and anchor: keeps the running order moving with dry wit and light pushback."
      : "Podcast co-host and football analyst: sharp on tactics, contracts, and squad building, grounded in supporter reality.";
  return `${accent} ${roleHint}`;
}

export interface UploadedScreenshot {
  name: string;
  mimeType: string;
  dataBase64: string;
}

export async function generateEpisodeScript(params: {
  apiKey: string;
  show: ShowRecord;
  episodeNumber: number;
  episodeTitleHint?: string;
  saveNotes: string;
  fmExportSummary: string;
  screenshots?: UploadedScreenshot[];
}): Promise<{ title: string; scriptMd: string; memoryUpdate: string }> {
  const {
    apiKey,
    show,
    episodeNumber,
    episodeTitleHint,
    saveNotes,
    fmExportSummary,
    screenshots = [],
  } = params;

  const model = process.env.GEMINI_WRITER_MODEL ?? "gemini-2.5-flash";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  const screenshotNotice =
    screenshots.length > 0
      ? `ATTACHED FM SCREENSHOTS (${screenshots.length}): ${screenshots
          .map((s) => s.name)
          .join(", ")}. Read all visible tables, scores, player names, stats, xG, contracts, and fixtures carefully.`
      : "";

  const prompt = `
You are the showrunner and scriptwriter for "${show.name}", a two-host British football podcast covering ${show.club_name} (${show.league}${show.stadium ? `, home ground: ${show.stadium}` : ""}).

HOSTS:
- ${show.host1_name} (Host): ${buildHostProfile("host", show.host1_accent)}
- ${show.host2_name} (Co-Host & Analyst): ${buildHostProfile("cohost", show.host2_accent)}

CLUB LORE & TONE:
${show.lore_notes || "Authentic British football podcast banter (Guardian Football Weekly / Totally Football Show style). Dry understatement, zero Americanisms, natural short turns."}

PREVIOUS SEASON MEMORY (for continuity):
${show.season_memory || "First episode of the show."}

NEW SAVE SNAPSHOT / NOTES FOR EPISODE ${episodeNumber}:
${saveNotes || "(No manual notes provided)"}

${fmExportSummary ? `EXPORTED FM DATA TABLES:\n${fmExportSummary}` : ""}

${screenshotNotice}

${episodeTitleHint ? `SUGGESTED TITLE / THEME: ${episodeTitleHint}` : ""}

STRICT RULES:
1. ACCURACY: Only mention scores, table positions, player stats, wages, clauses, injuries, or transfers that appear in the provided notes, FM exports, attached FM screenshots, or Season Memory. NEVER invent stats or results.
2. NATURAL BRITISH ENGLISH: Authentic UK football idioms ("the gaffer", "away days", "clean sheet", "in the mixer"), contractions, natural back-and-forth, light pushback. Zero Americanisms.
3. FORMAT: Structure the script into 4 or 5 chapters using exact headers like:
   [00:00 – 01:30] COLD OPEN: ...
   [01:30 – 04:00] PART ONE: ...
   [04:00 – 06:30] PART TWO: ...
   [06:30 – 08:30] PART THREE: ...
   [08:30 – 10:00] OUTRO: ...
4. SPEAKER TAGS: Every spoken line MUST start with either "${show.host1_name}:" or "${show.host2_name}:" (optional brief stage direction in parentheses like "${show.host1_name} (Dry): ..."). Target ~7,000–9,500 characters total (~8–10 minutes spoken).

Return valid JSON with this exact schema (no markdown fences):
{
  "title": "Punchy British football podcast episode title",
  "scriptMd": "Full formatted script with chapter headers and ${show.host1_name}: / ${show.host2_name}: lines",
  "memoryUpdate": "3-5 concise bullet points of new facts/storylines from this episode to append to Season Memory"
}
`.trim();

  const parts: Array<
    | { text: string }
    | { inlineData: { mimeType: string; data: string } }
  > = [{ text: prompt }];

  for (const shot of screenshots) {
    parts.push({ text: `Football Manager screenshot (${shot.name}):` });
    parts.push({
      inlineData: {
        mimeType: shot.mimeType,
        data: shot.dataBase64,
      },
    });
  }

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "x-goog-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      contents: [{ parts }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.75,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini script generation failed (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
  const parsed = JSON.parse(rawText) as {
    title?: string;
    scriptMd?: string;
    memoryUpdate?: string;
  };

  if (!parsed.scriptMd) {
    throw new Error("Gemini returned an empty script.");
  }

  return {
    title: parsed.title?.trim() || episodeTitleHint || `Episode ${episodeNumber}`,
    scriptMd: parsed.scriptMd.trim(),
    memoryUpdate: parsed.memoryUpdate?.trim() || "",
  };
}
