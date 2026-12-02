import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
// @ts-ignore Node 22 built-in SQLite module
import { DatabaseSync } from "node:sqlite";

export interface ShowRecord {
  id: string;
  slug: string;
  name: string;
  club_name: string;
  league: string;
  stadium: string;
  club_color: string;
  lore_notes: string;
  host1_name: string;
  host1_voice: string;
  host1_accent: string;
  host2_name: string;
  host2_voice: string;
  host2_accent: string;
  season_memory: string;
  created_at: string;
}

export interface EpisodeRecord {
  id: string;
  show_id: string;
  episode_number: number;
  title: string;
  save_notes: string;
  fm_export_summary: string;
  script_md: string;
  status: "draft" | "rendering" | "ready" | "error";
  progress_text: string;
  audio_path: string;
  compact_audio_path: string;
  timeline_json: string;
  duration_sec: number;
  created_at: string;
}

const DATA_DIR = path.resolve("webapp/data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, "studio.db");

const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS shows (
    id TEXT PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    club_name TEXT NOT NULL,
    league TEXT NOT NULL DEFAULT 'League One',
    stadium TEXT NOT NULL DEFAULT '',
    club_color TEXT NOT NULL DEFAULT '#1b5cd6',
    lore_notes TEXT NOT NULL DEFAULT '',
    host1_name TEXT NOT NULL DEFAULT 'LUKE',
    host1_voice TEXT NOT NULL DEFAULT 'Charon',
    host1_accent TEXT NOT NULL DEFAULT 'neutral_uk',
    host2_name TEXT NOT NULL DEFAULT 'FRED',
    host2_voice TEXT NOT NULL DEFAULT 'Orus',
    host2_accent TEXT NOT NULL DEFAULT 'bristol_subtle',
    season_memory TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS episodes (
    id TEXT PRIMARY KEY,
    show_id TEXT NOT NULL REFERENCES shows(id) ON DELETE CASCADE,
    episode_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    save_notes TEXT NOT NULL DEFAULT '',
    fm_export_summary TEXT NOT NULL DEFAULT '',
    script_md TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    progress_text TEXT NOT NULL DEFAULT '',
    audio_path TEXT NOT NULL DEFAULT '',
    compact_audio_path TEXT NOT NULL DEFAULT '',
    timeline_json TEXT NOT NULL DEFAULT '',
    duration_sec REAL NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
`);

export function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "fm-show"
  );
}

export function seedDefaultShow(): void {
  const existing = db.prepare("SELECT COUNT(*) as c FROM shows").get() as { c: number };
  if (existing.c > 0) return;

  const showId = "show_gaslight_weekly";
  const now = new Date().toISOString();

  const memoryPath = path.resolve("lore/season_memory.md");
  const seasonMemory = fs.existsSync(memoryPath)
    ? fs.readFileSync(memoryPath, "utf8")
    : "";

  const ep1ScriptPath = path.resolve("scripts/ep01_luke_fred.md");
  const ep1Script = fs.existsSync(ep1ScriptPath)
    ? fs.readFileSync(ep1ScriptPath, "utf8")
    : "";

  db.prepare(`
    INSERT INTO shows (
      id, slug, name, club_name, league, stadium, club_color, lore_notes,
      host1_name, host1_voice, host1_accent,
      host2_name, host2_voice, host2_accent,
      season_memory, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    showId,
    "the-gaslight-weekly",
    "The Gaslight Weekly",
    "Bristol Rovers",
    "League One (2029–30)",
    "The Memorial Stadium (The Mem)",
    "#1b5cd6",
    "Covering Bristol Rovers' League One promotion push. Subtle nods to The Mem, Gasheads, cold midweek away trips, and the retro Adidas Roman Glass kits. Up the Gas!",
    "LUKE",
    "Charon",
    "neutral_uk",
    "FRED",
    "Orus",
    "bristol_subtle",
    seasonMemory,
    now
  );

  const mp3Path = path.resolve("output/ep01_gaslight_weekly.mp3");
  const compactPath = path.resolve("output/ep01_gaslight_weekly_compact.mp3");
  const timelinePath = path.resolve("output/ep01_gaslight_weekly.timeline.json");

  const hasAudio = fs.existsSync(mp3Path);
  const timelineJson = fs.existsSync(timelinePath)
    ? fs.readFileSync(timelinePath, "utf8")
    : "";
  let durationSec = 0;
  if (timelineJson) {
    try {
      durationSec = JSON.parse(timelineJson).totalDurationSec ?? 0;
    } catch {
      durationSec = 0;
    }
  }

  db.prepare(`
    INSERT INTO episodes (
      id, show_id, episode_number, title, save_notes, fm_export_summary,
      script_md, status, progress_text, audio_path, compact_audio_path,
      timeline_json, duration_sec, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "ep_gaslight_01",
    showId,
    1,
    "The 55-Goal Box, The £4.5m Clause & A Cold Tuesday at the Mem",
    "Six points clear at top of League One. Ryan Beecroft on £1.5k/wk with £4.5m release clause. January window & retro Adidas Roman Glass kit leaks.",
    "",
    ep1Script,
    hasAudio ? "ready" : "draft",
    hasAudio ? "Rendered" : "Ready to render",
    hasAudio ? mp3Path : "",
    fs.existsSync(compactPath) ? compactPath : "",
    timelineJson,
    durationSec,
    now
  );
}

export function listShows(): Array<ShowRecord & { episode_count: number }> {
  return db
    .prepare(`
      SELECT s.*, COUNT(e.id) as episode_count
      FROM shows s
      LEFT JOIN episodes e ON e.show_id = s.id
      GROUP BY s.id
      ORDER BY s.created_at ASC
    `)
    .all() as unknown as Array<ShowRecord & { episode_count: number }>;
}

export function getShowById(id: string): ShowRecord | undefined {
  return db.prepare("SELECT * FROM shows WHERE id = ?").get(id) as
    | ShowRecord
    | undefined;
}

export function getShowBySlug(slug: string): ShowRecord | undefined {
  return db.prepare("SELECT * FROM shows WHERE slug = ?").get(slug) as
    | ShowRecord
    | undefined;
}

export function createShow(input: Partial<ShowRecord>): ShowRecord {
  const id = `show_${crypto.randomBytes(6).toString("hex")}`;
  const baseSlug = slugify(input.name || input.club_name || "fm-podcast");
  let slug = baseSlug;
  let suffix = 2;
  while (getShowBySlug(slug)) {
    slug = `${baseSlug}-${suffix++}`;
  }

  const record: ShowRecord = {
    id,
    slug,
    name: (input.name || "Untitled FM Podcast").trim(),
    club_name: (input.club_name || "My Club").trim(),
    league: (input.league || "League One").trim(),
    stadium: (input.stadium || "").trim(),
    club_color: input.club_color || "#1b5cd6",
    lore_notes: (input.lore_notes || "").trim(),
    host1_name: (input.host1_name || "LUKE").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "") || "LUKE",
    host1_voice: input.host1_voice || "Charon",
    host1_accent: input.host1_accent || "neutral_uk",
    host2_name: (input.host2_name || "FRED").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "") || "FRED",
    host2_voice: input.host2_voice || "Orus",
    host2_accent: input.host2_accent || "neutral_uk",
    season_memory: (input.season_memory || "").trim(),
    created_at: new Date().toISOString(),
  };

  db.prepare(`
    INSERT INTO shows (
      id, slug, name, club_name, league, stadium, club_color, lore_notes,
      host1_name, host1_voice, host1_accent,
      host2_name, host2_voice, host2_accent,
      season_memory, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    record.id,
    record.slug,
    record.name,
    record.club_name,
    record.league,
    record.stadium,
    record.club_color,
    record.lore_notes,
    record.host1_name,
    record.host1_voice,
    record.host1_accent,
    record.host2_name,
    record.host2_voice,
    record.host2_accent,
    record.season_memory,
    record.created_at
  );

  return record;
}

export function updateShow(
  id: string,
  patch: Partial<ShowRecord>
): ShowRecord | undefined {
  const existing = getShowById(id);
  if (!existing) return undefined;

  const updated: ShowRecord = {
    ...existing,
    name: patch.name !== undefined ? patch.name.trim() : existing.name,
    club_name: patch.club_name !== undefined ? patch.club_name.trim() : existing.club_name,
    league: patch.league !== undefined ? patch.league.trim() : existing.league,
    stadium: patch.stadium !== undefined ? patch.stadium.trim() : existing.stadium,
    club_color: patch.club_color ?? existing.club_color,
    lore_notes: patch.lore_notes !== undefined ? patch.lore_notes : existing.lore_notes,
    host1_name:
      patch.host1_name !== undefined
        ? patch.host1_name.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "") || existing.host1_name
        : existing.host1_name,
    host1_voice: patch.host1_voice ?? existing.host1_voice,
    host1_accent: patch.host1_accent ?? existing.host1_accent,
    host2_name:
      patch.host2_name !== undefined
        ? patch.host2_name.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "") || existing.host2_name
        : existing.host2_name,
    host2_voice: patch.host2_voice ?? existing.host2_voice,
    host2_accent: patch.host2_accent ?? existing.host2_accent,
    season_memory:
      patch.season_memory !== undefined ? patch.season_memory : existing.season_memory,
  };

  db.prepare(`
    UPDATE shows SET
      name = ?, club_name = ?, league = ?, stadium = ?, club_color = ?,
      lore_notes = ?, host1_name = ?, host1_voice = ?, host1_accent = ?,
      host2_name = ?, host2_voice = ?, host2_accent = ?, season_memory = ?
    WHERE id = ?
  `).run(
    updated.name,
    updated.club_name,
    updated.league,
    updated.stadium,
    updated.club_color,
    updated.lore_notes,
    updated.host1_name,
    updated.host1_voice,
    updated.host1_accent,
    updated.host2_name,
    updated.host2_voice,
    updated.host2_accent,
    updated.season_memory,
    id
  );

  return updated;
}

export function listEpisodes(showId: string): EpisodeRecord[] {
  return db
    .prepare(
      "SELECT * FROM episodes WHERE show_id = ? ORDER BY episode_number DESC, created_at DESC"
    )
    .all(showId) as unknown as EpisodeRecord[];
}

export function getEpisodeById(id: string): EpisodeRecord | undefined {
  return db.prepare("SELECT * FROM episodes WHERE id = ?").get(id) as
    | EpisodeRecord
    | undefined;
}

export function createEpisode(input: {
  show_id: string;
  title: string;
  save_notes?: string;
  fm_export_summary?: string;
  script_md: string;
}): EpisodeRecord {
  const maxRow = db
    .prepare(
      "SELECT COALESCE(MAX(episode_number), 0) as max_num FROM episodes WHERE show_id = ?"
    )
    .get(input.show_id) as { max_num: number };

  const record: EpisodeRecord = {
    id: `ep_${crypto.randomBytes(6).toString("hex")}`,
    show_id: input.show_id,
    episode_number: maxRow.max_num + 1,
    title: input.title.trim() || `Episode ${maxRow.max_num + 1}`,
    save_notes: input.save_notes ?? "",
    fm_export_summary: input.fm_export_summary ?? "",
    script_md: input.script_md,
    status: "draft",
    progress_text: "Draft saved — ready to render",
    audio_path: "",
    compact_audio_path: "",
    timeline_json: "",
    duration_sec: 0,
    created_at: new Date().toISOString(),
  };

  db.prepare(`
    INSERT INTO episodes (
      id, show_id, episode_number, title, save_notes, fm_export_summary,
      script_md, status, progress_text, audio_path, compact_audio_path,
      timeline_json, duration_sec, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    record.id,
    record.show_id,
    record.episode_number,
    record.title,
    record.save_notes,
    record.fm_export_summary,
    record.script_md,
    record.status,
    record.progress_text,
    record.audio_path,
    record.compact_audio_path,
    record.timeline_json,
    record.duration_sec,
    record.created_at
  );

  return record;
}

export function updateEpisode(
  id: string,
  patch: Partial<EpisodeRecord>
): EpisodeRecord | undefined {
  const existing = getEpisodeById(id);
  if (!existing) return undefined;

  const updated: EpisodeRecord = { ...existing, ...patch };
  db.prepare(`
    UPDATE episodes SET
      title = ?, save_notes = ?, fm_export_summary = ?, script_md = ?,
      status = ?, progress_text = ?, audio_path = ?, compact_audio_path = ?,
      timeline_json = ?, duration_sec = ?
    WHERE id = ?
  `).run(
    updated.title,
    updated.save_notes,
    updated.fm_export_summary,
    updated.script_md,
    updated.status,
    updated.progress_text,
    updated.audio_path,
    updated.compact_audio_path,
    updated.timeline_json,
    updated.duration_sec,
    id
  );

  return updated;
}

export function syncSeededEpisodeAudio(): void {
  const ep = getEpisodeById("ep_gaslight_01");
  if (!ep) return;
  const mp3Path = path.resolve("output/ep01_gaslight_weekly.mp3");
  const compactPath = path.resolve("output/ep01_gaslight_weekly_compact.mp3");
  const timelinePath = path.resolve("output/ep01_gaslight_weekly.timeline.json");

  if (fs.existsSync(mp3Path) && fs.existsSync(timelinePath)) {
    const timelineJson = fs.readFileSync(timelinePath, "utf8");
    let durationSec = ep.duration_sec;
    try {
      durationSec = JSON.parse(timelineJson).totalDurationSec ?? durationSec;
    } catch {
      // ignore
    }
    updateEpisode(ep.id, {
      status: "ready",
      progress_text: "Rendered (Gemini 3.1 Multi-Speaker)",
      audio_path: mp3Path,
      compact_audio_path: fs.existsSync(compactPath) ? compactPath : "",
      timeline_json: timelineJson,
      duration_sec: durationSec,
    });
  }
}
