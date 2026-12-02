import "dotenv/config";
import http, { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  createEpisode,
  createShow,
  EpisodeRecord,
  getEpisodeById,
  getShowById,
  getShowBySlug,
  listEpisodes,
  listShows,
  seedDefaultShow,
  ShowRecord,
  syncSeededEpisodeAudio,
  updateEpisode,
  updateShow,
} from "./db.js";
import { parseFmExports, UploadedFmFile } from "./fm_parser.js";
import {
  ACCENT_PRESETS,
  buildHostProfile,
  GEMINI_VOICES,
  generateEpisodeScript,
  UploadedScreenshot,
} from "./gemini_writer.js";
import { parseChapters, PronunciationRule } from "../src/parse_script.js";
import {
  synthesizeGeminiMultiSpeakerMp3,
  VoiceConfig,
} from "../src/tts_client.js";

const PORT = Number(process.env.PORT || 4173);
const PUBLIC_DIR = path.resolve("webapp/public");
const EPISODES_DIR = path.resolve("webapp/data/episodes");
const SEGMENTS_DIR = path.resolve("output/segments");
const SILENCE_DIR = path.resolve("output/silence");

fs.mkdirSync(EPISODES_DIR, { recursive: true });
fs.mkdirSync(SEGMENTS_DIR, { recursive: true });
fs.mkdirSync(SILENCE_DIR, { recursive: true });

seedDefaultShow();
syncSeededEpisodeAudio();

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".xml": "application/rss+xml; charset=utf-8",
  ".svg": "image/svg+xml",
};

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-cache",
  });
  res.end(body);
}

async function readJsonBody<T = Record<string, unknown>>(
  req: IncomingMessage
): Promise<T> {
  const chunks: Buffer[] = [];
  let total = 0;
  const MAX_BODY = 24 * 1024 * 1024; // 24 MB (plenty for multiple FM screenshots + HTML exports)

  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_BODY) {
      throw new Error("Request body too large (max 24 MB). Try attaching fewer screenshots at once.");
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {} as T;
  return JSON.parse(raw) as T;
}

function resolveApiKey(req: IncomingMessage): {
  apiKey: string;
  source: "byok" | "shared";
} {
  const userKey = String(req.headers["x-gemini-api-key"] || "").trim();
  if (userKey) {
    return { apiKey: userKey, source: "byok" };
  }
  const shared = String(process.env.GEMINI_API_KEY || "").trim();
  if (shared) {
    return { apiKey: shared, source: "shared" };
  }
  throw new Error(
    "No Gemini API key configured. Add a personal key in Settings (BYOK) or set GEMINI_API_KEY on the server."
  );
}

function loadPronunciations(): PronunciationRule[] {
  const configPath = path.resolve("config/pronunciations.json");
  if (!fs.existsSync(configPath)) return [];
  const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
    rules?: PronunciationRule[];
  };
  return parsed.rules ?? [];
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

function ensureSilenceMp3(durationMs: number): string {
  const filePath = path.join(SILENCE_DIR, `silence_${durationMs}ms.mp3`);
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

function buildVoiceConfigsForShow(show: ShowRecord): Record<string, VoiceConfig> {
  return {
    [show.host1_name]: {
      voiceId: "",
      stability: 0.48,
      similarity_boost: 0.78,
      style: 0.18,
      use_speaker_boost: true,
      geminiVoice: show.host1_voice,
      geminiProfile: buildHostProfile("host", show.host1_accent),
      edgeVoice: "en-GB-RyanNeural",
      edgeRate: "+0%",
      edgePitch: "-1Hz",
    },
    [show.host2_name]: {
      voiceId: "",
      stability: 0.52,
      similarity_boost: 0.78,
      style: 0.2,
      use_speaker_boost: true,
      geminiVoice: show.host2_voice,
      geminiProfile: buildHostProfile("cohost", show.host2_accent),
      edgeVoice: "en-GB-ThomasNeural",
      edgeRate: "-2%",
      edgePitch: "-4Hz",
    },
  };
}

async function renderEpisodeInBackground(
  episode: EpisodeRecord,
  show: ShowRecord,
  apiKey: string
): Promise<void> {
  const modelId = process.env.GEMINI_TTS_MODEL ?? "gemini-3.1-flash-tts-preview";
  const speakers = [show.host1_name, show.host2_name];
  const voices = buildVoiceConfigsForShow(show);
  const pronunciations = loadPronunciations();

  try {
    const chapters = parseChapters(episode.script_md, pronunciations, speakers);
    if (chapters.length === 0) {
      throw new Error(
        `No dialogue lines found for ${speakers.join(" & ")}. Make sure lines start with "${show.host1_name}:" or "${show.host2_name}:".`
      );
    }

    updateEpisode(episode.id, {
      status: "rendering",
      progress_text: `Starting render (0/${chapters.length} chapters)...`,
    });

    const chapterFiles: Array<{
      chapter: (typeof chapters)[number];
      file: string;
      chars: number;
    }> = [];

    for (let i = 0; i < chapters.length; i++) {
      const ch = chapters[i];
      const lines = ch.turns.map((t) => ({ speaker: t.speaker, text: t.text }));
      const chars = lines.reduce((sum, l) => sum + l.text.length, 0);

      const hash = crypto
        .createHash("sha256")
        .update(
          JSON.stringify({
            mode: "gemini_multispeaker",
            modelId,
            voices: {
              [show.host1_name]: {
                v: show.host1_voice,
                a: show.host1_accent,
              },
              [show.host2_name]: {
                v: show.host2_voice,
                a: show.host2_accent,
              },
            },
            lines,
          })
        )
        .digest("hex")
        .slice(0, 16);

      const segPath = path.join(
        SEGMENTS_DIR,
        `studio_${show.id}_ch${String(i + 1).padStart(2, "0")}_${hash}.mp3`
      );

      if (!fs.existsSync(segPath)) {
        updateEpisode(episode.id, {
          status: "rendering",
          progress_text: `Synthesizing chapter ${i + 1}/${chapters.length}: ${ch.title}...`,
        });

        const mp3 = await synthesizeGeminiMultiSpeakerMp3(
          apiKey,
          ch.title,
          lines,
          voices,
          modelId
        );
        fs.writeFileSync(segPath, mp3);
      } else {
        updateEpisode(episode.id, {
          status: "rendering",
          progress_text: `Using cached chapter ${i + 1}/${chapters.length}: ${ch.title}...`,
        });
      }

      chapterFiles.push({ chapter: ch, file: segPath, chars });
    }

    updateEpisode(episode.id, {
      status: "rendering",
      progress_text: "Mastering & loudness-normalizing final MP3...",
    });

    const listPath = path.join(EPISODES_DIR, `${episode.id}_concat.txt`);
    const concatLines: string[] = [];
    const timelineTurns: Array<{
      index: number;
      speaker: string;
      text: string;
      chapterTitle: string;
      startSec: number;
      endSec: number;
    }> = [];

    let cursorSec = 0;

    for (let i = 0; i < chapterFiles.length; i++) {
      const item = chapterFiles[i];
      const dur = getAudioDurationSec(item.file);
      let turnCursor = cursorSec;

      for (const t of item.chapter.turns) {
        const share = item.chars > 0 ? t.text.length / item.chars : 0;
        const estDur = dur * share;
        timelineTurns.push({
          index: timelineTurns.length,
          speaker: t.speaker,
          text: t.text,
          chapterTitle: item.chapter.title,
          startSec: Number(turnCursor.toFixed(2)),
          endSec: Number((turnCursor + estDur).toFixed(2)),
        });
        turnCursor += estDur;
      }

      cursorSec += dur;
      concatLines.push(`file '${item.file.replace(/'/g, "'\\''")}'`);
      if (i < chapterFiles.length - 1) {
        const sil = ensureSilenceMp3(650);
        concatLines.push(`file '${sil.replace(/'/g, "'\\''")}'`);
        cursorSec += 0.65;
      }
    }

    fs.writeFileSync(listPath, concatLines.join("\n") + "\n", "utf8");

    const outMp3 = path.join(EPISODES_DIR, `${episode.id}.mp3`);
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
        outMp3,
      ],
      { stdio: "ignore" }
    );

    const compactMp3 = path.join(EPISODES_DIR, `${episode.id}_compact.mp3`);
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-i",
        outMp3,
        "-ar",
        "22050",
        "-ac",
        "1",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "24k",
        compactMp3,
      ],
      { stdio: "ignore" }
    );

    fs.rmSync(listPath, { force: true });

    const timelineObj = {
      episodeTitle: episode.title,
      provider: "gemini",
      modelId,
      totalDurationSec: Number(cursorSec.toFixed(2)),
      turns: timelineTurns,
    };

    updateEpisode(episode.id, {
      status: "ready",
      progress_text: `Ready (${chapters.length} chapters rendered)`,
      audio_path: outMp3,
      compact_audio_path: compactMp3,
      timeline_json: JSON.stringify(timelineObj),
      duration_sec: Number(cursorSec.toFixed(2)),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    updateEpisode(episode.id, {
      status: "error",
      progress_text: msg.slice(0, 400),
    });
  }
}

function serveAudioFile(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
  downloadName: string | null
): void {
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Audio not found");
    return;
  }

  const stat = fs.statSync(filePath);
  const baseHeaders: Record<string, string | number> = {
    "Content-Type": "audio/mpeg",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-cache",
  };
  if (downloadName) {
    baseHeaders["Content-Disposition"] = `attachment; filename="${downloadName}"`;
  }

  const MAX_CHUNK = 512 * 1024;
  const range = req.headers.range;
  if (range) {
    const match = range.match(/bytes=(\d*)-(\d*)/);
    if (!match) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    const start = match[1] ? Number.parseInt(match[1], 10) : 0;
    const requestedEnd = match[2]
      ? Number.parseInt(match[2], 10)
      : stat.size - 1;
    const end = Math.min(requestedEnd, start + MAX_CHUNK - 1, stat.size - 1);
    if (start >= stat.size || end >= stat.size || start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      ...baseHeaders,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Content-Length": end - start + 1,
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
    return;
  }

  res.writeHead(200, {
    ...baseHeaders,
    "Content-Length": stat.size,
  });
  fs.createReadStream(filePath).pipe(res);
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildRssXml(show: ShowRecord, episodes: EpisodeRecord[], origin: string): string {
  const ready = episodes.filter((e) => e.status === "ready" && e.audio_path && fs.existsSync(e.audio_path));
  const items = ready
    .map((ep) => {
      const size = fs.statSync(ep.audio_path).size;
      const audioUrl = `${origin}/api/episodes/${ep.id}/audio`;
      return `    <item>
      <title>${escapeXml(`Ep ${String(ep.episode_number).padStart(2, "0")}: ${ep.title}`)}</title>
      <description>${escapeXml(ep.save_notes || `${show.name} — ${show.club_name}`)}</description>
      <guid isPermaLink="false">${escapeXml(ep.id)}</guid>
      <pubDate>${new Date(ep.created_at).toUTCString()}</pubDate>
      <enclosure url="${escapeXml(audioUrl)}" length="${size}" type="audio/mpeg" />
    </item>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>${escapeXml(show.name)}</title>
    <link>${escapeXml(origin)}</link>
    <description>${escapeXml(`${show.club_name} Football Manager Podcast — Hosted by ${show.host1_name} & ${show.host2_name}`)}</description>
    <language>en-gb</language>
${items}
  </channel>
</rss>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || `localhost:${PORT}`}`);
    const pathname = url.pathname;
    const method = req.method || "GET";

    // Sync seeded Episode 1 audio if background render just finished
    syncSeededEpisodeAudio();

    // --- Health Check (Render / Docker) ---
    if (method === "GET" && pathname === "/api/health") {
      return sendJson(res, 200, { ok: true });
    }

    // --- Metadata & Config ---
    if (method === "GET" && pathname === "/api/config") {
      return sendJson(res, 200, {
        hasSharedKey: Boolean(process.env.GEMINI_API_KEY),
        ttsModel: process.env.GEMINI_TTS_MODEL ?? "gemini-3.1-flash-tts-preview",
        accents: ACCENT_PRESETS,
        voices: GEMINI_VOICES,
      });
    }

    // --- Shows ---
    if (method === "GET" && pathname === "/api/shows") {
      return sendJson(res, 200, { shows: listShows() });
    }

    if (method === "POST" && pathname === "/api/shows") {
      const body = await readJsonBody<Partial<ShowRecord>>(req);
      const show = createShow(body);
      return sendJson(res, 201, { show });
    }

    const showMatch = pathname.match(/^\/api\/shows\/([^/]+)$/);
    if (showMatch && method === "GET") {
      const show = getShowById(showMatch[1]);
      if (!show) return sendJson(res, 404, { error: "Show not found" });
      return sendJson(res, 200, { show });
    }

    if (showMatch && method === "PATCH") {
      const body = await readJsonBody<Partial<ShowRecord>>(req);
      const show = updateShow(showMatch[1], body);
      if (!show) return sendJson(res, 404, { error: "Show not found" });
      return sendJson(res, 200, { show });
    }

    // --- 1-Click Host Voice Audition ---
    const auditionMatch = pathname.match(/^\/api\/shows\/([^/]+)\/audition$/);
    if (auditionMatch && method === "POST") {
      const show = getShowById(auditionMatch[1]);
      if (!show) return sendJson(res, 404, { error: "Show not found" });
      const { apiKey } = resolveApiKey(req);
      const modelId = process.env.GEMINI_TTS_MODEL ?? "gemini-3.1-flash-tts-preview";
      const voices = buildVoiceConfigsForShow(show);

      const mp3 = await synthesizeGeminiMultiSpeakerMp3(
        apiKey,
        "Host Audition",
        [
          {
            speaker: show.host1_name,
            text: `Welcome back to ${show.name}! Big week for ${show.club_name} in ${show.league}, and somehow ${show.host2_name} is still looking nervous.`,
          },
          {
            speaker: show.host2_name,
            text: `Listen, ${show.host1_name}, I’ve watched enough Football Manager seasons to know you never celebrate in winter. Let’s get into the tactics and the transfer desk.`,
          },
        ],
        voices,
        modelId
      );

      res.writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Content-Length": mp3.length,
        "Cache-Control": "no-cache",
      });
      res.end(mp3);
      return;
    }

    // --- RSS Feed ---
    const rssMatch = pathname.match(/^\/api\/shows\/([^/]+)\/rss\.xml$/);
    if (rssMatch && method === "GET") {
      const show = getShowBySlug(rssMatch[1]) || getShowById(rssMatch[1]);
      if (!show) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Show not found");
        return;
      }
      const episodes = listEpisodes(show.id);
      const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
        .split(",")[0]
        .trim();
      const proto = forwardedProto ? `${forwardedProto}:` : url.protocol;
      const origin = `${proto}//${url.host}`;
      res.writeHead(200, { "Content-Type": MIME[".xml"] });
      res.end(buildRssXml(show, episodes, origin));
      return;
    }

    // --- Show Episodes ---
    const showEpisodesMatch = pathname.match(/^\/api\/shows\/([^/]+)\/episodes$/);
    if (showEpisodesMatch && method === "GET") {
      const show = getShowById(showEpisodesMatch[1]);
      if (!show) return sendJson(res, 404, { error: "Show not found" });
      return sendJson(res, 200, { episodes: listEpisodes(show.id) });
    }

    if (showEpisodesMatch && method === "POST") {
      const show = getShowById(showEpisodesMatch[1]);
      if (!show) return sendJson(res, 404, { error: "Show not found" });
      const body = await readJsonBody<{
        title?: string;
        save_notes?: string;
        script_md?: string;
      }>(req);
      const episode = createEpisode({
        show_id: show.id,
        title: body.title || "New Episode",
        save_notes: body.save_notes || "",
        script_md: body.script_md || "",
      });
      return sendJson(res, 201, { episode });
    }

    // --- Auto-Draft Episode Script from FM Exports, Screenshots + Notes ---
    const draftMatch = pathname.match(/^\/api\/shows\/([^/]+)\/episodes\/draft$/);
    if (draftMatch && method === "POST") {
      const show = getShowById(draftMatch[1]);
      if (!show) return sendJson(res, 404, { error: "Show not found" });
      const { apiKey } = resolveApiKey(req);
      const body = await readJsonBody<{
        titleHint?: string;
        saveNotes?: string;
        files?: UploadedFmFile[];
        screenshots?: UploadedScreenshot[];
      }>(req);

      const ALLOWED_IMG_MIME = new Set([
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
      ]);
      const screenshots = (body.screenshots || [])
        .filter(
          (s): s is UploadedScreenshot =>
            Boolean(s && s.dataBase64 && ALLOWED_IMG_MIME.has(s.mimeType))
        )
        .slice(0, 10)
        .map((s) => ({
          name: String(s.name || "screenshot.png").slice(0, 120),
          mimeType: s.mimeType,
          dataBase64: s.dataBase64,
        }));

      const parsedTextExports = parseFmExports(body.files || []);
      const screenshotSummary =
        screenshots.length > 0
          ? `### Attached FM Screenshots (${screenshots.length})\n${screenshots
              .map((s) => `- ${s.name}`)
              .join("\n")}`
          : "";
      const fmExportSummary = [parsedTextExports, screenshotSummary]
        .filter(Boolean)
        .join("\n\n");

      const existingEps = listEpisodes(show.id);
      const nextNum =
        existingEps.reduce((m, e) => Math.max(m, e.episode_number), 0) + 1;

      const generated = await generateEpisodeScript({
        apiKey,
        show,
        episodeNumber: nextNum,
        episodeTitleHint: body.titleHint,
        saveNotes: body.saveNotes || "",
        fmExportSummary: parsedTextExports,
        screenshots,
      });

      const episode = createEpisode({
        show_id: show.id,
        title: generated.title,
        save_notes: body.saveNotes || "",
        fm_export_summary: fmExportSummary,
        script_md: generated.scriptMd,
      });

      if (generated.memoryUpdate) {
        const updatedMemory = [
          show.season_memory.trim(),
          `\n\n## Episode ${String(episode.episode_number).padStart(2, "0")} — ${episode.title}\n${generated.memoryUpdate}`,
        ]
          .filter(Boolean)
          .join("");
        updateShow(show.id, { season_memory: updatedMemory });
      }

      return sendJson(res, 201, { episode });
    }

    // --- Single Episode ---
    const epMatch = pathname.match(/^\/api\/episodes\/([^/]+)$/);
    if (epMatch && method === "GET") {
      const episode = getEpisodeById(epMatch[1]);
      if (!episode) return sendJson(res, 404, { error: "Episode not found" });
      return sendJson(res, 200, { episode });
    }

    if (epMatch && method === "PATCH") {
      const body = await readJsonBody<{ title?: string; script_md?: string }>(req);
      const episode = updateEpisode(epMatch[1], {
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.script_md !== undefined ? { script_md: body.script_md } : {}),
      });
      if (!episode) return sendJson(res, 404, { error: "Episode not found" });
      return sendJson(res, 200, { episode });
    }

    // --- Trigger Episode Audio Render ---
    const renderMatch = pathname.match(/^\/api\/episodes\/([^/]+)\/render$/);
    if (renderMatch && method === "POST") {
      const episode = getEpisodeById(renderMatch[1]);
      if (!episode) return sendJson(res, 404, { error: "Episode not found" });
      const show = getShowById(episode.show_id);
      if (!show) return sendJson(res, 404, { error: "Show not found" });

      const { apiKey } = resolveApiKey(req);
      updateEpisode(episode.id, {
        status: "rendering",
        progress_text: "Queued for Gemini 3.1 multi-speaker synthesis...",
      });

      // Kick off async background render
      void renderEpisodeInBackground(episode, show, apiKey);

      return sendJson(res, 202, {
        episode: getEpisodeById(episode.id),
      });
    }

    // --- Episode Audio Streaming & Download ---
    const audioMatch = pathname.match(/^\/api\/episodes\/([^/]+)\/audio$/);
    if (audioMatch && (method === "GET" || method === "HEAD")) {
      const episode = getEpisodeById(audioMatch[1]);
      if (!episode || !episode.audio_path) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("Episode audio not rendered yet");
        return;
      }
      const isDownload = url.searchParams.get("download") === "1";
      const safeFile = `${episode.id}.mp3`;
      return serveAudioFile(
        req,
        res,
        episode.audio_path,
        isDownload ? safeFile : null
      );
    }

    // --- Static Frontend Assets ---
    const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const safePath = path.normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
    const filePath = path.join(PUBLIC_DIR, safePath);

    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME[ext] || "application/octet-stream",
        "Cache-Control": "no-cache",
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    // SPA fallback
    const indexPath = path.join(PUBLIC_DIR, "index.html");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    fs.createReadStream(indexPath).pipe(res);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    sendJson(res, 500, { error: message });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`FM Podcast Studio listening on http://localhost:${PORT}`);
});
