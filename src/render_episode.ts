import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  parseChapters,
  parseScript,
  PronunciationRule,
  SpeakerId,
} from "./parse_script.js";
import {
  synthesizeEdgeMp3,
  synthesizeGeminiMp3,
  synthesizeGeminiMultiSpeakerMp3,
  synthesizeSpeechMp3,
  TtsProvider,
  VoiceConfig,
} from "./tts_client.js";

interface RawVoiceRule {
  envKey: string;
  stability: number;
  similarity_boost: number;
  style: number;
  use_speaker_boost: boolean;
  pauseAfterMs: number;
  geminiVoice: string;
  geminiProfile: string;
  edgeVoice: string;
  edgeRate: string;
  edgePitch: string;
}

interface PronunciationConfig {
  rules: PronunciationRule[];
}

interface TimelineEntry {
  index: number;
  speaker: SpeakerId;
  text: string;
  stageDirection?: string;
  startSec: number;
  endSec: number;
}

function hasFfmpeg(): boolean {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function getAudioDurationSec(filePath: string): number {
  const out = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ],
    { encoding: "utf8" }
  ).trim();
  const dur = Number.parseFloat(out);
  return Number.isFinite(dur) ? dur : 0;
}

function ensureSilenceMp3(silenceDir: string, durationMs: number): string {
  const filePath = path.join(silenceDir, `silence_${durationMs}ms.mp3`);
  if (fs.existsSync(filePath)) return filePath;
  const seconds = (durationMs / 1000).toFixed(3);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=mono",
      "-t",
      seconds,
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      filePath,
    ],
    { stdio: "ignore" }
  );
  return filePath;
}

function loadPronunciations(): PronunciationRule[] {
  const configPath = path.resolve("config/pronunciations.json");
  if (!fs.existsSync(configPath)) return [];
  const parsed = JSON.parse(
    fs.readFileSync(configPath, "utf8")
  ) as PronunciationConfig;
  return parsed.rules ?? [];
}

function buildSegmentHash(
  provider: TtsProvider,
  speaker: SpeakerId,
  voice: VoiceConfig,
  modelId: string,
  text: string,
  stageDirection?: string
): string {
  const key =
    provider === "gemini"
      ? JSON.stringify({
          provider,
          speaker,
          modelId,
          geminiVoice: voice.geminiVoice,
          geminiProfile: voice.geminiProfile,
          stageDirection: stageDirection ?? "",
          text,
        })
      : provider === "edge"
        ? JSON.stringify({
            provider,
            speaker,
            edgeVoice: voice.edgeVoice,
            edgeRate: voice.edgeRate,
            edgePitch: voice.edgePitch,
            text,
          })
        : JSON.stringify({
            provider,
            speaker,
            voiceId: voice.voiceId,
            modelId,
            stability: voice.stability,
            similarity_boost: voice.similarity_boost,
            style: voice.style,
            use_speaker_boost: voice.use_speaker_boost,
            text,
          });
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function buildChapterHash(
  modelId: string,
  voices: Record<string, VoiceConfig>,
  lines: Array<{ speaker: string; text: string }>
): string {
  const key = JSON.stringify({
    mode: "gemini_multispeaker",
    modelId,
    voices: Object.fromEntries(
      Object.entries(voices).map(([k, v]) => [
        k,
        { geminiVoice: v.geminiVoice, geminiProfile: v.geminiProfile },
      ])
    ),
    lines,
  });
  return crypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
}

function parseProviderArg(args: string[]): TtsProvider {
  const idx = args.indexOf("--provider");
  const raw =
    idx !== -1 && args[idx + 1]
      ? args[idx + 1]
      : args.find((a) => a.startsWith("--provider="))?.split("=")[1];

  if (raw) {
    const val = raw.toLowerCase();
    if (val === "gemini" || val === "edge" || val === "elevenlabs") return val;
    throw new Error(
      `Unsupported --provider "${val}". Use "gemini", "elevenlabs", or "edge".`
    );
  }

  if (process.env.GEMINI_API_KEY) return "gemini";
  if (process.env.ELEVENLABS_API_KEY) return "elevenlabs";
  return "edge";
}

function getPositionalArgs(args: string[]): string[] {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--provider") {
      i++;
      continue;
    }
    if (a.startsWith("--")) continue;
    positional.push(a);
  }
  return positional;
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<void>
): Promise<void> {
  let cursor = 0;
  const runners = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        await worker(items[idx], idx);
      }
    }
  );
  await Promise.all(runners);
}

function stitchAndFinalize(
  entries: Array<{ file: string; pauseMs: number }>,
  timeline: TimelineEntry[],
  outArg: string,
  provider: TtsProvider,
  modelId: string,
  totalDurationSec: number
) {
  const silenceDir = path.resolve("output/silence");
  fs.mkdirSync(silenceDir, { recursive: true });

  const listPath = path.resolve("output/concat_list.txt");
  const concatEntries: string[] = [];

  for (let i = 0; i < entries.length; i++) {
    const seg = entries[i];
    concatEntries.push(`file '${seg.file.replace(/'/g, "'\\''")}'`);
    if (i < entries.length - 1 && seg.pauseMs > 0) {
      const sil = ensureSilenceMp3(silenceDir, seg.pauseMs);
      concatEntries.push(`file '${sil.replace(/'/g, "'\\''")}'`);
    }
  }

  fs.writeFileSync(listPath, concatEntries.join("\n") + "\n", "utf8");

  const outPath = path.resolve(outArg);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listPath,
      "-af",
      "loudnorm=I=-16:TP=-1.5:LRA=11",
      "-ar",
      "44100",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      outPath,
    ],
    { stdio: "inherit" }
  );

  const compactPath = outPath.replace(/\.mp3$/i, "_compact.mp3");
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      outPath,
      "-ar",
      "22050",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "24k",
      compactPath,
    ],
    { stdio: "ignore" }
  );

  const timelinePath = outPath.replace(/\.mp3$/i, ".timeline.json");
  fs.writeFileSync(
    timelinePath,
    JSON.stringify(
      {
        episodeTitle:
          "The 55-Goal Box, The £4.5m Clause & A Cold Tuesday at the Mem",
        provider,
        modelId,
        totalDurationSec: Number(totalDurationSec.toFixed(2)),
        turns: timeline,
      },
      null,
      2
    ),
    "utf8"
  );

  console.log(`\nDone! Episode rendered to: ${outArg}`);
  console.log(
    `Compact (<2MB) copy:       ${path.relative(process.cwd(), compactPath)}`
  );
  console.log(
    `Timeline saved to:         ${path.relative(process.cwd(), timelinePath)}`
  );
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const singleSpeakerFlag = args.includes("--single-speaker");
  const provider = parseProviderArg(args);
  const positional = getPositionalArgs(args);

  const scriptArg = positional[0] ?? "scripts/ep01_luke_fred.md";
  const outArg = positional[1] ?? "output/ep01_gaslight_weekly.mp3";

  const voiceRules = JSON.parse(
    fs.readFileSync(path.resolve("config/voices.json"), "utf8")
  ) as Record<SpeakerId, RawVoiceRule>;

  const speakerNames = Object.keys(voiceRules);
  const resolvedVoices: Record<
    SpeakerId,
    VoiceConfig & { pauseAfterMs: number }
  > = {};

  for (const speaker of speakerNames) {
    const rule = voiceRules[speaker];
    resolvedVoices[speaker] = {
      ...rule,
      voiceId: process.env[rule.envKey] ?? (dryRun ? `DRY_RUN_${speaker}` : ""),
    };
  }

  const geminiApiKey = process.env.GEMINI_API_KEY;
  const elevenApiKey = process.env.ELEVENLABS_API_KEY;

  if (!dryRun && provider === "gemini" && !geminiApiKey) {
    throw new Error(
      "Missing GEMINI_API_KEY in .env. Add GEMINI_API_KEY=... to .env."
    );
  }

  if (!dryRun && provider === "elevenlabs") {
    if (!elevenApiKey) {
      throw new Error("Missing ELEVENLABS_API_KEY in .env.");
    }
    for (const speaker of speakerNames) {
      if (!resolvedVoices[speaker].voiceId) {
        throw new Error(
          `Missing voice ID env var ${voiceRules[speaker].envKey} for ${speaker}`
        );
      }
    }
  }

  const scriptText = fs.readFileSync(path.resolve(scriptArg), "utf8");
  const pronunciations = loadPronunciations();
  const segmentsDir = path.resolve("output/segments");
  const modelId =
    provider === "gemini"
      ? (process.env.GEMINI_TTS_MODEL ?? "gemini-3.1-flash-tts-preview")
      : (process.env.ELEVENLABS_MODEL_ID ?? "eleven_multilingual_v2");

  // Use native Gemini 2-speaker multi-speaker chapter mode when 2 speakers are configured!
  const useGeminiMultiSpeaker =
    provider === "gemini" && speakerNames.length === 2 && !singleSpeakerFlag;

  if (useGeminiMultiSpeaker) {
    const chapters = parseChapters(scriptText, pronunciations, speakerNames);
    if (chapters.length === 0) {
      throw new Error(
        `No speaker lines found in ${scriptArg} for speakers: ${speakerNames.join(", ")}`
      );
    }

    if (!dryRun) {
      fs.mkdirSync(segmentsDir, { recursive: true });
      fs.mkdirSync(path.resolve(path.dirname(outArg)), { recursive: true });
    }

    let totalChars = 0;
    let cachedCount = 0;

    const chapterJobs = chapters.map((ch) => {
      const lines = ch.turns.map((t) => ({ speaker: t.speaker, text: t.text }));
      const chars = lines.reduce((sum, l) => sum + l.text.length, 0);
      totalChars += chars;
      const hash = buildChapterHash(modelId, resolvedVoices, lines);
      const fileName = `gemini_ch${String(ch.index + 1).padStart(2, "0")}_${hash}.mp3`;
      const fullPath = path.join(segmentsDir, fileName);
      const isCached = fs.existsSync(fullPath);
      if (isCached) cachedCount++;
      return { chapter: ch, lines, chars, fileName, fullPath, isCached };
    });

    if (dryRun) {
      for (const job of chapterJobs) {
        const status = job.isCached ? "CACHED" : "NEW   ";
        console.log(
          `[Ch ${job.chapter.index + 1}/${chapterJobs.length}] ${status} (${job.lines.length} turns, ${job.chars} chars): ${job.chapter.title}`
        );
      }
      console.log("\n--- DRY RUN SUMMARY (GEMINI 2-SPEAKER CHAPTER MODE) ---");
      console.log(`Provider:         gemini multi-speaker (${modelId})`);
      console.log(`Speakers:         ${speakerNames.join(" & ")}`);
      console.log(`Script:           ${scriptArg}`);
      console.log(
        `API requests:     ${chapterJobs.length} total (${cachedCount} cached, ${chapterJobs.length - cachedCount} new)`
      );
      console.log(
        `Total characters: ${totalChars.toLocaleString()} (~${(totalChars / 920).toFixed(1)} mins spoken)`
      );
      console.log(`ffmpeg available: ${hasFfmpeg() ? "yes" : "no"}`);
      return;
    }

    console.log(
      `Rendering ${chapterJobs.length} chapters via Gemini 2-speaker mode (${modelId}) — ${cachedCount} cached, ${chapterJobs.length - cachedCount} new...`
    );

    for (const job of chapterJobs) {
      if (job.isCached) {
        console.log(
          `[Ch ${job.chapter.index + 1}/${chapterJobs.length}] Cached "${job.chapter.title}" (${job.fileName})`
        );
        continue;
      }
      console.log(
        `[Ch ${job.chapter.index + 1}/${chapterJobs.length}] Synthesizing "${job.chapter.title}" (${job.lines.length} turns, ${job.chars} chars)...`
      );
      const mp3 = await synthesizeGeminiMultiSpeakerMp3(
        geminiApiKey!,
        job.chapter.title,
        job.lines,
        resolvedVoices,
        modelId
      );
      fs.writeFileSync(job.fullPath, mp3);
    }

    if (hasFfmpeg()) {
      const entries: Array<{ file: string; pauseMs: number }> = [];
      const timeline: TimelineEntry[] = [];
      let cursorSec = 0;

      for (let i = 0; i < chapterJobs.length; i++) {
        const job = chapterJobs[i];
        const chDur = getAudioDurationSec(job.fullPath);
        // Proportionally map turn timestamps inside the chapter so the player transcript stays synced
        let turnCursor = cursorSec;
        for (const t of job.chapter.turns) {
          const share = job.chars > 0 ? t.text.length / job.chars : 0;
          const estDur = chDur * share;
          timeline.push({
            index: timeline.length,
            speaker: t.speaker,
            text: t.text,
            stageDirection: t.stageDirection,
            startSec: Number(turnCursor.toFixed(2)),
            endSec: Number((turnCursor + estDur).toFixed(2)),
          });
          turnCursor += estDur;
        }
        cursorSec += chDur;
        const pauseMs = i < chapterJobs.length - 1 ? 650 : 0;
        entries.push({ file: job.fullPath, pauseMs });
        cursorSec += pauseMs / 1000;
      }

      stitchAndFinalize(entries, timeline, outArg, provider, modelId, cursorSec);
    }
    return;
  }

  // --- Standard per-turn mode (ElevenLabs, Edge, or Gemini --single-speaker) ---
  const turns = parseScript(scriptText, pronunciations, speakerNames);
  if (turns.length === 0) {
    throw new Error(
      `No speaker lines found in ${scriptArg} for configured speakers: ${speakerNames.join(", ")}`
    );
  }

  if (!dryRun) {
    fs.mkdirSync(segmentsDir, { recursive: true });
    fs.mkdirSync(path.resolve(path.dirname(outArg)), { recursive: true });
  }

  let totalChars = 0;
  let newChars = 0;
  let cachedCount = 0;
  const perSpeakerCounts: Record<SpeakerId, { turns: number; chars: number }> = {};
  for (const speaker of speakerNames) {
    perSpeakerCounts[speaker] = { turns: 0, chars: 0 };
  }

  const jobs = turns.map((turn, i) => {
    const v = resolvedVoices[turn.speaker];
    const hash = buildSegmentHash(
      provider,
      turn.speaker,
      v,
      modelId,
      turn.text,
      turn.stageDirection
    );
    const fileName = `${provider}_${turn.speaker.toLowerCase()}_${hash}.mp3`;
    const fullPath = path.join(segmentsDir, fileName);
    const isCached = fs.existsSync(fullPath);
    const pauseMs =
      turn.pauseAfterMsOverride ?? (turn.isInterrupted ? 110 : v.pauseAfterMs);

    totalChars += turn.text.length;
    perSpeakerCounts[turn.speaker].turns += 1;
    perSpeakerCounts[turn.speaker].chars += turn.text.length;
    if (isCached) cachedCount += 1;
    else newChars += turn.text.length;

    return { index: i, turn, voice: v, fileName, fullPath, isCached, pauseMs };
  });

  if (dryRun) {
    for (const job of jobs) {
      const status = job.isCached ? "CACHED" : "NEW   ";
      const preview =
        job.turn.text.length > 72
          ? `${job.turn.text.slice(0, 72)}...`
          : job.turn.text;
      console.log(
        `[${String(job.index + 1).padStart(2, "0")}/${jobs.length}] ${status} ${job.turn.speaker.padEnd(
          5
        )} (${String(job.turn.text.length).padStart(3)} chars, pause ${job.pauseMs}ms): ${preview}`
      );
    }
    const breakdown = speakerNames
      .map(
        (s) => `${s}=${perSpeakerCounts[s].turns} (${perSpeakerCounts[s].chars}c)`
      )
      .join(", ");
    console.log("\n--- DRY RUN SUMMARY ---");
    console.log(`Provider:         ${provider} (${modelId})`);
    console.log(`Script:           ${scriptArg}`);
    console.log(
      `Total chunks:     ${turns.length} (${cachedCount} cached, ${turns.length - cachedCount} new)`
    );
    console.log(
      `Total characters: ${totalChars.toLocaleString()} (~${(totalChars / 920).toFixed(1)} mins spoken)`
    );
    console.log(`New API chars:    ${newChars.toLocaleString()}`);
    console.log(`Breakdown:        ${breakdown}`);
    console.log(`ffmpeg available: ${hasFfmpeg() ? "yes" : "no"}`);
    return;
  }

  const concurrency = provider === "edge" ? 4 : provider === "gemini" ? 2 : 1;

  await runWithConcurrency(jobs, concurrency, async (job) => {
    if (job.isCached) {
      console.log(
        `[Turn ${job.index + 1}/${jobs.length}] Cached ${job.turn.speaker} (${job.fileName})`
      );
      return;
    }

    console.log(
      `[Turn ${job.index + 1}/${jobs.length}] Synthesizing ${job.turn.speaker} (${job.turn.text.length} chars)...`
    );

    const mp3 =
      provider === "gemini"
        ? await synthesizeGeminiMp3(
            geminiApiKey!,
            job.turn.speaker,
            job.turn.text,
            job.voice,
            modelId,
            { stageDirection: job.turn.stageDirection }
          )
        : provider === "edge"
          ? await synthesizeEdgeMp3(job.turn.text, job.voice)
          : await synthesizeSpeechMp3(
              elevenApiKey!,
              job.turn.text,
              job.voice,
              modelId,
              {
                previousText:
                  job.index > 0 ? turns[job.index - 1].text : undefined,
                nextText:
                  job.index < turns.length - 1
                    ? turns[job.index + 1].text
                    : undefined,
              }
            );

    fs.writeFileSync(job.fullPath, mp3);
  });

  if (hasFfmpeg()) {
    const entries: Array<{ file: string; pauseMs: number }> = [];
    const timeline: TimelineEntry[] = [];
    let cursorSec = 0;

    for (let i = 0; i < jobs.length; i++) {
      const job = jobs[i];
      const segDur = getAudioDurationSec(job.fullPath);
      timeline.push({
        index: i,
        speaker: job.turn.speaker,
        text: job.turn.text,
        stageDirection: job.turn.stageDirection,
        startSec: Number(cursorSec.toFixed(2)),
        endSec: Number((cursorSec + segDur).toFixed(2)),
      });
      cursorSec += segDur;
      entries.push({ file: job.fullPath, pauseMs: job.pauseMs });
      if (i < jobs.length - 1) cursorSec += job.pauseMs / 1000;
    }

    stitchAndFinalize(entries, timeline, outArg, provider, modelId, cursorSec);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
