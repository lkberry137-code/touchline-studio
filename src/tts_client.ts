import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export type TtsProvider = "gemini" | "elevenlabs" | "edge";

export interface VoiceConfig {
  voiceId: string;
  stability: number;
  similarity_boost: number;
  style: number;
  use_speaker_boost: boolean;
  geminiVoice: string;
  geminiProfile: string;
  edgeVoice: string;
  edgeRate: string;
  edgePitch: string;
}

export interface SynthesisContext {
  previousText?: string;
  nextText?: string;
  stageDirection?: string;
  outputFormat?: string;
  maxRetries?: number;
}

export interface MultiSpeakerLine {
  speaker: string;
  text: string;
  stageDirection?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pcm24kToMp3(pcmBuffer: Buffer): Buffer {
  return execFileSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "s16le",
      "-ar",
      "24000",
      "-ac",
      "1",
      "-i",
      "pipe:0",
      "-ar",
      "44100",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      "-f",
      "mp3",
      "pipe:1",
    ],
    {
      input: pcmBuffer,
      stdio: ["pipe", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    }
  );
}

async function callGeminiAudioEndpoint(
  apiKey: string,
  modelId: string,
  payload: Record<string, unknown>,
  maxRetries = 3
): Promise<Buffer> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelId
  )}:generateContent`;

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "x-goog-api-key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errBody = await res.text();
        lastError = new Error(`Gemini TTS failed (${res.status}): ${errBody}`);
        // Don't waste retries on daily quota exhaustion
        const isDailyQuota =
          res.status === 429 && errBody.includes("PerDay");
        const isRetryable = !isDailyQuota && (res.status === 429 || res.status >= 500);
        if (!isRetryable || attempt === maxRetries) throw lastError;
      } else {
        const data = (await res.json()) as {
          candidates?: Array<{
            content?: {
              parts?: Array<{
                inlineData?: { mimeType?: string; data?: string };
              }>;
            };
          }>;
        };

        const inline = data.candidates?.[0]?.content?.parts?.find(
          (p) => p.inlineData?.data
        )?.inlineData;

        if (inline?.data) {
          const rawAudio = Buffer.from(inline.data, "base64");
          if ((inline.mimeType ?? "").toLowerCase().includes("mpeg")) {
            return rawAudio;
          }
          return pcm24kToMp3(rawAudio);
        }

        lastError = new Error(
          "Gemini TTS returned a response without audio inlineData (retrying)."
        );
        if (attempt === maxRetries) throw lastError;
      }
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === maxRetries || lastError.message.includes("PerDay")) {
        throw lastError;
      }
    }

    const backoffMs = 1500 * Math.pow(2, attempt);
    console.warn(
      `  [Gemini Retry ${attempt + 1}/${maxRetries}] ${lastError?.message} — waiting ${backoffMs}ms...`
    );
    await sleep(backoffMs);
  }

  throw lastError ?? new Error("Gemini TTS synthesis failed unexpectedly");
}

export async function synthesizeGeminiMultiSpeakerMp3(
  apiKey: string,
  chapterTitle: string,
  lines: MultiSpeakerLine[],
  voices: Record<string, VoiceConfig>,
  modelId = "gemini-3.1-flash-tts-preview",
  maxRetries = 3
): Promise<Buffer> {
  const speakers = Object.keys(voices);
  if (speakers.length !== 2) {
    throw new Error(
      `Gemini multiSpeakerVoiceConfig requires exactly 2 speakers, got ${speakers.length}`
    );
  }

  const profiles = speakers
    .map((sp) => `- ${sp}: ${voices[sp].geminiProfile}`)
    .join("\n");

  const transcript = lines
    .map((l) => `${l.speaker}: ${l.text}`)
    .join("\n");

  const prompt = [
    `AUDIO PROFILES:`,
    profiles,
    `SCENE: "The Gaslight Weekly" — an intimate British football podcast studio covering Bristol Rovers. Two mates talking naturally across a studio table (${chapterTitle}).`,
    `DIRECTOR'S NOTES: Perform the exact two-speaker dialogue below with natural conversational timing, light interruptions, dry British understatement, and warm chemistry. Speak ONLY the dialogue lines—never read speaker names or section titles aloud.`,
    `TRANSCRIPT:`,
    transcript,
  ].join("\n");

  const payload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        multiSpeakerVoiceConfig: {
          speakerVoiceConfigs: speakers.map((sp) => ({
            speaker: sp,
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voices[sp].geminiVoice,
              },
            },
          })),
        },
      },
    },
  };

  return callGeminiAudioEndpoint(apiKey, modelId, payload, maxRetries);
}

export async function synthesizeGeminiMp3(
  apiKey: string,
  speakerName: string,
  text: string,
  voice: VoiceConfig,
  modelId = "gemini-3.1-flash-tts-preview",
  context: SynthesisContext = {}
): Promise<Buffer> {
  const directionNote = context.stageDirection
    ? `Delivery for this line: ${context.stageDirection}.`
    : "Delivery for this line: Natural conversational studio banter.";

  const prompt = [
    `AUDIO PROFILE (${speakerName}): ${voice.geminiProfile}`,
    `SCENE: Intimate British football podcast studio ("The Gaslight Weekly", covering Bristol Rovers). Two mates chatting naturally across a studio table.`,
    `DIRECTOR'S NOTES: Speak ONLY the exact transcript below. ${directionNote} Maintain an authentic British English accent throughout.`,
    `TRANSCRIPT:`,
    text,
  ].join("\n");

  const payload = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: voice.geminiVoice,
          },
        },
      },
    },
  };

  return callGeminiAudioEndpoint(apiKey, modelId, payload, context.maxRetries ?? 3);
}

export async function synthesizeEdgeMp3(
  text: string,
  voice: VoiceConfig,
  maxRetries = 3
): Promise<Buffer> {
  const tmpFile = path.join(
    os.tmpdir(),
    `gaslight_edge_${Date.now()}_${Math.random().toString(36).slice(2)}.mp3`
  );

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      await execFileAsync("edge-tts", [
        "--voice",
        voice.edgeVoice,
        `--rate=${voice.edgeRate}`,
        `--pitch=${voice.edgePitch}`,
        "--text",
        text,
        "--write-media",
        tmpFile,
      ]);
      const data = fs.readFileSync(tmpFile);
      fs.rmSync(tmpFile, { force: true });
      return data;
    } catch (err) {
      fs.rmSync(tmpFile, { force: true });
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt === maxRetries) throw lastError;
      const backoffMs = 800 * Math.pow(2, attempt);
      await sleep(backoffMs);
    }
  }

  throw lastError ?? new Error("edge-tts synthesis failed unexpectedly");
}

export async function synthesizeSpeechMp3(
  apiKey: string,
  text: string,
  voice: VoiceConfig,
  modelId = "eleven_multilingual_v2",
  context: SynthesisContext = {}
): Promise<Buffer> {
  const outputFormat = context.outputFormat ?? "mp3_44100_128";
  const maxRetries = context.maxRetries ?? 3;
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(
    voice.voiceId
  )}?output_format=${encodeURIComponent(outputFormat)}`;

  const payload: Record<string, unknown> = {
    text,
    model_id: modelId,
    voice_settings: {
      stability: voice.stability,
      similarity_boost: voice.similarity_boost,
      style: voice.style,
      use_speaker_boost: voice.use_speaker_boost,
    },
  };

  if (context.previousText) {
    payload.previous_text = context.previousText;
  }
  if (context.nextText) {
    payload.next_text = context.nextText;
  }

  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify(payload),
    });

    if (res.ok) {
      const arrayBuffer = await res.arrayBuffer();
      return Buffer.from(arrayBuffer);
    }

    const errBody = await res.text();
    lastError = new Error(`TTS request failed (${res.status}): ${errBody}`);

    const isRetryable = res.status === 429 || res.status >= 500;
    if (!isRetryable || attempt === maxRetries) {
      throw lastError;
    }

    const backoffMs = 1000 * Math.pow(2, attempt);
    console.warn(
      `  [Retry ${attempt + 1}/${maxRetries}] HTTP ${res.status}, waiting ${backoffMs}ms...`
    );
    await sleep(backoffMs);
  }

  throw lastError ?? new Error("TTS request failed unexpectedly");
}
