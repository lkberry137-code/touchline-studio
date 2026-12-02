const state = {
  config: null,
  shows: [],
  activeShowId: null,
  episodes: [],
  activeEpisodeId: null,
  timeline: [],
  activeTurnIdx: -1,
  uploadedFiles: [],
  uploadedScreenshots: [],
  pollTimer: null,
  speeds: [1.0, 1.15, 1.25, 1.5, 0.9],
  speedIdx: 0,
};

const BYOK_STORAGE_KEY = "touchline_byok_gemini_key";

function getByokKey() {
  return localStorage.getItem(BYOK_STORAGE_KEY) || "";
}

function apiHeaders(extra = {}) {
  const headers = { "Content-Type": "application/json", ...extra };
  const byok = getByokKey();
  if (byok) headers["X-Gemini-Api-Key"] = byok;
  return headers;
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: apiHeaders(options.headers || {}),
  });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }
  if (!res.ok) throw new Error(await res.text());
  return res;
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function initials(name) {
  return (name || "FM")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
}

function activeShow() {
  return state.shows.find((s) => s.id === state.activeShowId) || null;
}

function activeEpisode() {
  return state.episodes.find((e) => e.id === state.activeEpisodeId) || null;
}

function maskKey(key) {
  if (!key) return "";
  if (key.length <= 10) return "••••••";
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}

function hasUsableKey() {
  return Boolean(getByokKey() || state.config?.hasSharedKey);
}

function openKeyModal(promptMessage = "") {
  const input = document.getElementById("byok-input");
  const visBtn = document.getElementById("toggle-byok-vis-btn");
  const promptEl = document.getElementById("key-modal-prompt");
  const feedbackEl = document.getElementById("byok-feedback");

  input.value = getByokKey();
  input.type = "password";
  if (visBtn) visBtn.textContent = "Show";
  if (feedbackEl) {
    feedbackEl.textContent = "";
    feedbackEl.className = "byok-feedback";
  }

  if (promptMessage) {
    promptEl.textContent = promptMessage;
    promptEl.classList.remove("hidden");
  } else {
    promptEl.classList.add("hidden");
  }

  updateKeyPill();
  document.getElementById("key-modal").classList.remove("hidden");
  setTimeout(() => input.focus(), 30);
}

function updateKeyPill() {
  const byok = getByokKey();
  const hasShared = Boolean(state.config?.hasSharedKey);

  // Sidebar footer button
  const sidebarBtn = document.getElementById("key-settings-btn");
  const label = document.getElementById("key-status-label");
  const sub = document.getElementById("key-status-sub");
  const dot = document.getElementById("key-dot");

  // Header button
  const headerBtn = document.getElementById("header-key-btn");
  const headerLabel = document.getElementById("header-key-label");
  const headerDot = document.getElementById("header-key-dot");

  // Top setup banner
  const banner = document.getElementById("byok-banner");

  // Modal status & clear button
  const modalDot = document.getElementById("modal-key-dot");
  const modalText = document.getElementById("modal-key-status-text");
  const clearBtn = document.getElementById("clear-byok-btn");

  if (byok) {
    const masked = maskKey(byok);
    label.textContent = "Personal Key Active";
    if (sub) sub.textContent = `${masked} · stored in browser`;
    dot.style.background = "#34d399";
    sidebarBtn.classList.remove("needs-key");

    if (headerLabel) headerLabel.textContent = "Your Key Active";
    if (headerDot) headerDot.style.background = "#34d399";
    if (headerBtn) headerBtn.classList.remove("needs-key");

    if (banner) banner.classList.add("hidden");

    if (modalDot) modalDot.style.background = "#34d399";
    if (modalText) modalText.textContent = `Using your personal Gemini key (${masked})`;
    if (clearBtn) {
      clearBtn.textContent = hasShared ? "Switch to Shared Key" : "Remove Personal Key";
      clearBtn.classList.remove("hidden");
    }
  } else if (hasShared) {
    label.textContent = "Use Your Own Key";
    if (sub) sub.textContent = "Using shared key · click to switch";
    dot.style.background = "#60a5fa";
    sidebarBtn.classList.remove("needs-key");

    if (headerLabel) headerLabel.textContent = "Use Your Own Key";
    if (headerDot) headerDot.style.background = "#60a5fa";
    if (headerBtn) headerBtn.classList.remove("needs-key");

    if (banner) banner.classList.add("hidden");

    if (modalDot) modalDot.style.background = "#60a5fa";
    if (modalText) modalText.textContent = "Using the shared server key — add your own below anytime";
    if (clearBtn) clearBtn.classList.add("hidden");
  } else {
    label.textContent = "Add Your Own Key";
    if (sub) sub.textContent = "30s Google AI Studio setup";
    dot.style.background = "#f59e0b";
    sidebarBtn.classList.add("needs-key");

    if (headerLabel) headerLabel.textContent = "Add Your Own Key";
    if (headerDot) headerDot.style.background = "#f59e0b";
    if (headerBtn) headerBtn.classList.add("needs-key");

    if (banner) banner.classList.remove("hidden");

    if (modalDot) modalDot.style.background = "#f59e0b";
    if (modalText) modalText.textContent = "No API key configured yet — paste your Gemini key below";
    if (clearBtn) clearBtn.classList.add("hidden");
  }
}

function switchTab(tabName) {
  document.querySelectorAll(".tab").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => {
    p.classList.toggle("active", p.id === `tab-${tabName}`);
  });
}

function renderShowList() {
  const listEl = document.getElementById("show-list");
  listEl.innerHTML = "";
  for (const show of state.shows) {
    const btn = document.createElement("button");
    btn.className = `show-item ${show.id === state.activeShowId ? "active" : ""}`;
    btn.innerHTML = `
      <span class="show-swatch" style="background:${show.club_color}"></span>
      <div style="min-width:0">
        <div class="show-item-title"></div>
        <div class="show-item-sub"></div>
      </div>
    `;
    btn.querySelector(".show-item-title").textContent = show.name;
    btn.querySelector(".show-item-sub").textContent = `${show.club_name} · ${show.episode_count || 0} ep`;
    btn.addEventListener("click", () => selectShow(show.id));
    listEl.appendChild(btn);
  }
}

function applyShowToUI() {
  const show = activeShow();
  if (!show) return;

  document.documentElement.style.setProperty("--club", show.club_color || "#1b5cd6");
  document.getElementById("show-crest").textContent = initials(show.club_name);
  document.getElementById("show-meta").textContent = `${show.club_name} · ${show.league}${show.stadium ? ` · ${show.stadium}` : ""}`;
  document.getElementById("show-title").textContent = show.name;
  document.getElementById("rss-link").href = `/api/shows/${encodeURIComponent(show.slug)}/rss.xml`;
  document.getElementById("host-tag-hint").textContent = `${show.host1_name}:`;
  document.getElementById("host2-tag-hint").textContent = `${show.host2_name}:`;

  // Populate settings form
  document.getElementById("set-name").value = show.name;
  document.getElementById("set-club").value = show.club_name;
  document.getElementById("set-league").value = show.league;
  document.getElementById("set-stadium").value = show.stadium;
  document.getElementById("set-color").value = show.club_color;
  document.getElementById("set-color-hex").textContent = show.club_color;
  document.getElementById("set-lore").value = show.lore_notes;
  document.getElementById("set-h1-name").value = show.host1_name;
  document.getElementById("set-h1-voice").value = show.host1_voice;
  document.getElementById("set-h1-accent").value = show.host1_accent;
  document.getElementById("set-h2-name").value = show.host2_name;
  document.getElementById("set-h2-voice").value = show.host2_voice;
  document.getElementById("set-h2-accent").value = show.host2_accent;
  document.getElementById("set-memory").value = show.season_memory;
}

function renderEpisodeList() {
  const listEl = document.getElementById("episode-list");
  listEl.innerHTML = "";
  if (state.episodes.length === 0) {
    listEl.innerHTML = `<div class="muted-hint" style="padding:8px 4px">No episodes yet.</div>`;
    return;
  }
  for (const ep of state.episodes) {
    const btn = document.createElement("button");
    btn.className = `episode-card ${ep.id === state.activeEpisodeId ? "active" : ""}`;
    const dur = ep.duration_sec ? fmtTime(ep.duration_sec) : ep.status;
    btn.innerHTML = `
      <div class="ep-card-top">
        <span>EP ${String(ep.episode_number).padStart(2, "0")}</span>
        <span class="mono-time">${dur}</span>
      </div>
      <div class="ep-card-title"></div>
    `;
    btn.querySelector(".ep-card-title").textContent = ep.title;
    btn.addEventListener("click", () => selectEpisode(ep.id));
    listEl.appendChild(btn);
  }
}

function renderActiveEpisode() {
  const show = activeShow();
  const ep = activeEpisode();
  const emptyEl = document.getElementById("episode-detail-empty");
  const detailEl = document.getElementById("episode-detail");

  if (!ep || !show) {
    emptyEl.classList.remove("hidden");
    detailEl.classList.add("hidden");
    return;
  }

  emptyEl.classList.add("hidden");
  detailEl.classList.remove("hidden");

  document.getElementById("active-ep-num").textContent = `Episode ${String(ep.episode_number).padStart(2, "0")}`;
  document.getElementById("active-ep-title").textContent = ep.title;
  document.getElementById("active-ep-hosts").textContent = `Hosted by ${show.host1_name} & ${show.host2_name} · ${show.club_name}`;

  const badge = document.getElementById("active-ep-status");
  badge.textContent = ep.status;
  badge.className = `status-badge ${ep.status}`;

  const callout = document.getElementById("render-callout");
  const calloutText = document.getElementById("render-callout-text");
  const renderBtn = document.getElementById("render-now-btn");
  const consoleEl = document.getElementById("audio-console");
  const audioEl = document.getElementById("audio-el");

  document.getElementById("inline-script-textarea").value = ep.script_md || "";

  if (ep.status === "ready") {
    callout.classList.add("hidden");
    consoleEl.classList.remove("hidden");
    const desiredSrc = `/api/episodes/${ep.id}/audio?v=${encodeURIComponent(ep.duration_sec || 1)}`;
    if (!audioEl.src.endsWith(desiredSrc)) {
      audioEl.src = desiredSrc;
      document.getElementById("play-btn").textContent = "Play";
    }
    document.getElementById("download-mp3-btn").href = `/api/episodes/${ep.id}/audio?download=1`;
    document.getElementById("download-mp3-btn").download = `${show.slug}_ep${String(ep.episode_number).padStart(2, "0")}.mp3`;
  } else {
    callout.classList.remove("hidden");
    consoleEl.classList.add("hidden");
    calloutText.textContent = ep.progress_text || (ep.status === "rendering" ? "Synthesizing audio..." : "Draft ready to render.");
    renderBtn.disabled = ep.status === "rendering";
    renderBtn.textContent = ep.status === "rendering" ? "Rendering..." : "Render Episode Audio";
  }

  // Timeline & chapters
  state.timeline = [];
  state.activeTurnIdx = -1;
  if (ep.timeline_json) {
    try {
      const parsed = JSON.parse(ep.timeline_json);
      state.timeline = parsed.turns || [];
    } catch {
      state.timeline = [];
    }
  }

  renderChaptersAndTranscript(show, ep);
  manageRenderPolling(ep);
}

function renderChaptersAndTranscript(show, ep) {
  const chapterStrip = document.getElementById("chapter-strip");
  const transcriptEl = document.getElementById("transcript-list");
  chapterStrip.innerHTML = "";
  transcriptEl.innerHTML = "";

  if (state.timeline.length > 0) {
    // Group unique chapters
    const seen = new Set();
    for (const turn of state.timeline) {
      const chTitle = turn.chapterTitle || "Episode";
      if (!seen.has(chTitle)) {
        seen.add(chTitle);
        const btn = document.createElement("button");
        btn.className = "chapter-pill";
        btn.textContent = `${chTitle.replace(/^PART\s+\w+:\s*/i, "")} (${fmtTime(turn.startSec)})`;
        btn.addEventListener("click", () => {
          const audioEl = document.getElementById("audio-el");
          audioEl.currentTime = turn.startSec;
          audioEl.play();
        });
        chapterStrip.appendChild(btn);
      }
    }

    state.timeline.forEach((turn, idx) => {
      const div = document.createElement("div");
      div.className = "turn-row";
      div.id = `turn-${idx}`;
      const color = turn.speaker === show.host1_name ? "var(--host1)" : "var(--host2)";
      div.innerHTML = `
        <div class="turn-top">
          <span class="turn-speaker" style="color:${color}"></span>
          <span class="mono-time">${fmtTime(turn.startSec)}</span>
        </div>
        <p class="turn-text"></p>
      `;
      div.querySelector(".turn-speaker").textContent = turn.speaker;
      div.querySelector(".turn-text").textContent = turn.text;
      div.addEventListener("click", () => {
        const audioEl = document.getElementById("audio-el");
        audioEl.currentTime = turn.startSec;
        audioEl.play();
      });
      transcriptEl.appendChild(div);
    });
  } else if (ep.script_md) {
    const pre = document.createElement("pre");
    pre.style.whiteSpace = "pre-wrap";
    pre.style.fontFamily = "inherit";
    pre.style.fontSize = "13px";
    pre.style.color = "#d6d3cb";
    pre.style.margin = "0";
    pre.textContent = ep.script_md;
    transcriptEl.appendChild(pre);
  }
}

function manageRenderPolling(ep) {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  if (ep.status !== "rendering") return;

  state.pollTimer = setInterval(async () => {
    try {
      const data = await apiFetch(`/api/episodes/${ep.id}`);
      const idx = state.episodes.findIndex((e) => e.id === ep.id);
      if (idx !== -1) state.episodes[idx] = data.episode;
      renderEpisodeList();
      renderActiveEpisode();
      if (data.episode.status !== "rendering") {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
      }
    } catch {
      // ignore transient poll errors
    }
  }, 2500);
}

async function selectShow(showId) {
  state.activeShowId = showId;
  renderShowList();
  applyShowToUI();
  const data = await apiFetch(`/api/shows/${showId}/episodes`);
  state.episodes = data.episodes || [];
  state.activeEpisodeId = state.episodes[0]?.id || null;
  renderEpisodeList();
  renderActiveEpisode();
}

function selectEpisode(epId) {
  state.activeEpisodeId = epId;
  document.getElementById("inline-editor").classList.add("hidden");
  renderEpisodeList();
  renderActiveEpisode();
}

function populateVoiceSelects() {
  const voices = state.config.voices || [];
  const accents = state.config.accents || {};

  ["set-h1-voice", "set-h2-voice"].forEach((id) => {
    const sel = document.getElementById(id);
    sel.innerHTML = voices
      .map((v) => `<option value="${v.id}">${v.label}</option>`)
      .join("");
  });

  ["set-h1-accent", "set-h2-accent"].forEach((id) => {
    const sel = document.getElementById(id);
    sel.innerHTML = Object.entries(accents)
      .map(([key, val]) => `<option value="${key}">${val.label}</option>`)
      .join("");
  });
}

function setupAudioEvents() {
  const audio = document.getElementById("audio-el");
  const playBtn = document.getElementById("play-btn");
  const seek = document.getElementById("seek");
  const curEl = document.getElementById("cur-time");
  const durEl = document.getElementById("dur-time");
  const speedBtn = document.getElementById("speed-btn");

  playBtn.addEventListener("click", () => {
    if (audio.paused) audio.play();
    else audio.pause();
  });
  audio.addEventListener("play", () => { playBtn.textContent = "Pause"; });
  audio.addEventListener("pause", () => { playBtn.textContent = "Play"; });

  document.getElementById("back-btn").addEventListener("click", () => {
    audio.currentTime = Math.max(0, audio.currentTime - 15);
  });
  document.getElementById("fwd-btn").addEventListener("click", () => {
    audio.currentTime = Math.min(audio.duration || 0, audio.currentTime + 15);
  });

  speedBtn.addEventListener("click", () => {
    state.speedIdx = (state.speedIdx + 1) % state.speeds.length;
    const rate = state.speeds[state.speedIdx];
    audio.playbackRate = rate;
    speedBtn.textContent = `${rate.toFixed(rate % 1 === 0 ? 1 : 2)}x`;
  });

  audio.addEventListener("loadedmetadata", () => {
    seek.max = audio.duration || 100;
    durEl.textContent = fmtTime(audio.duration);
  });

  seek.addEventListener("input", () => {
    audio.currentTime = Number(seek.value);
  });

  audio.addEventListener("timeupdate", () => {
    const t = audio.currentTime;
    seek.value = t;
    curEl.textContent = fmtTime(t);
    const idx = state.timeline.findIndex((turn) => t >= turn.startSec && t <= turn.endSec + 0.35);
    if (idx !== -1 && idx !== state.activeTurnIdx) {
      if (state.activeTurnIdx >= 0) {
        document.getElementById(`turn-${state.activeTurnIdx}`)?.classList.remove("active");
      }
      state.activeTurnIdx = idx;
      const el = document.getElementById(`turn-${idx}`);
      if (el) el.classList.add("active");
      const show = activeShow();
      const sp = state.timeline[idx].speaker;
      document.getElementById("speaker-status").textContent = `${sp} speaking`;
      document.getElementById("speaker-dot").style.background =
        show && sp === show.host1_name ? "var(--host1)" : "var(--host2)";
    }
  });
}

function setupInteractions() {
  // Tabs
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });
  document.getElementById("header-new-ep-btn").addEventListener("click", () => switchTab("studio"));

  // Modals
  document.querySelectorAll("[data-close]").forEach((el) => {
    el.addEventListener("click", () => {
      document.getElementById(el.dataset.close).classList.add("hidden");
    });
  });

  document.getElementById("new-show-btn").addEventListener("click", () => {
    document.getElementById("new-show-modal").classList.remove("hidden");
  });

  document.getElementById("key-settings-btn").addEventListener("click", () => openKeyModal());
  document.getElementById("header-key-btn").addEventListener("click", () => openKeyModal());
  document.getElementById("banner-add-key-btn").addEventListener("click", () => openKeyModal());

  document.getElementById("toggle-byok-vis-btn").addEventListener("click", () => {
    const input = document.getElementById("byok-input");
    const btn = document.getElementById("toggle-byok-vis-btn");
    const showing = input.type === "text";
    input.type = showing ? "password" : "text";
    btn.textContent = showing ? "Show" : "Hide";
  });

  function saveByokKey() {
    const input = document.getElementById("byok-input");
    const feedback = document.getElementById("byok-feedback");
    const val = input.value.trim();

    if (!val) {
      if (state.config?.hasSharedKey) {
        localStorage.removeItem(BYOK_STORAGE_KEY);
        updateKeyPill();
        document.getElementById("key-modal").classList.add("hidden");
        return;
      }
      feedback.textContent = "Paste your Gemini API key (starts with AIza...) above to save.";
      feedback.className = "byok-feedback error";
      input.focus();
      return;
    }

    if (/\s/.test(val)) {
      feedback.textContent = "That key contains spaces — double-check you copied only the API key.";
      feedback.className = "byok-feedback error";
      return;
    }

    localStorage.setItem(BYOK_STORAGE_KEY, val);
    updateKeyPill();
    document.getElementById("key-modal").classList.add("hidden");
  }

  document.getElementById("save-byok-btn").addEventListener("click", saveByokKey);
  document.getElementById("byok-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      saveByokKey();
    }
  });

  document.getElementById("clear-byok-btn").addEventListener("click", () => {
    localStorage.removeItem(BYOK_STORAGE_KEY);
    document.getElementById("byok-input").value = "";
    updateKeyPill();
    document.getElementById("key-modal").classList.add("hidden");
  });

  // Create New Show
  document.getElementById("new-show-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {
      name: document.getElementById("ns-name").value,
      club_name: document.getElementById("ns-club").value,
      league: document.getElementById("ns-league").value || "League One",
      club_color: document.getElementById("ns-color").value,
      host1_name: document.getElementById("ns-h1").value,
      host2_name: document.getElementById("ns-h2").value,
    };
    const { show } = await apiFetch("/api/shows", {
      method: "POST",
      body: JSON.stringify(body),
    });
    state.shows.push({ ...show, episode_count: 0 });
    document.getElementById("new-show-modal").classList.add("hidden");
    document.getElementById("new-show-form").reset();
    await selectShow(show.id);
    switchTab("studio");
  });

  // FM Screenshot & File Upload (browse, drag-and-drop, and Ctrl+V paste)
  const MAX_SCREENSHOTS = 10;

  function isImageFile(file) {
    return (
      (file.type && file.type.startsWith("image/")) ||
      /\.(png|jpe?g|webp|gif)$/i.test(file.name || "")
    );
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  async function processScreenshot(file, fallbackName) {
    const rawDataUrl = await readFileAsDataUrl(file);
    const name = file.name || fallbackName;

    // Resize only if larger than 1920px or > 900 KB so FM tables stay razor-sharp
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const MAX_DIM = 1920;
        let { width, height } = img;
        const needsResize = width > MAX_DIM || height > MAX_DIM;
        const isLarge = file.size > 900 * 1024;

        if (!needsResize && !isLarge) {
          const comma = rawDataUrl.indexOf(",");
          const mimeMatch = rawDataUrl.match(/^data:([^;]+);base64,/);
          resolve({
            name,
            mimeType: mimeMatch ? mimeMatch[1] : file.type || "image/png",
            dataBase64: rawDataUrl.slice(comma + 1),
            previewUrl: rawDataUrl,
          });
          return;
        }

        if (needsResize) {
          const scale = Math.min(MAX_DIM / width, MAX_DIM / height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);

        const outMime = "image/jpeg";
        const outUrl = canvas.toDataURL(outMime, 0.88);
        const comma = outUrl.indexOf(",");
        resolve({
          name,
          mimeType: outMime,
          dataBase64: outUrl.slice(comma + 1),
          previewUrl: outUrl,
        });
      };
      img.onerror = () => {
        const comma = rawDataUrl.indexOf(",");
        resolve({
          name,
          mimeType: file.type || "image/png",
          dataBase64: rawDataUrl.slice(comma + 1),
          previewUrl: rawDataUrl,
        });
      };
      img.src = rawDataUrl;
    });
  }

  function renderAttachments() {
    const previewsEl = document.getElementById("screenshot-previews");
    const chipsEl = document.getElementById("file-chips");

    previewsEl.innerHTML = "";
    if (state.uploadedScreenshots.length > 0) {
      previewsEl.classList.remove("hidden");
      state.uploadedScreenshots.forEach((shot, idx) => {
        const card = document.createElement("div");
        card.className = "screenshot-thumb";
        card.innerHTML = `
          <img alt="" />
          <div class="screenshot-thumb-name"></div>
          <button type="button" class="thumb-remove-btn" title="Remove screenshot">&times;</button>
        `;
        card.querySelector("img").src = shot.previewUrl;
        card.querySelector("img").alt = shot.name;
        card.querySelector(".screenshot-thumb-name").textContent = shot.name;
        card.querySelector(".thumb-remove-btn").addEventListener("click", () => {
          state.uploadedScreenshots.splice(idx, 1);
          renderAttachments();
        });
        previewsEl.appendChild(card);
      });
    } else {
      previewsEl.classList.add("hidden");
    }

    chipsEl.innerHTML = "";
    state.uploadedFiles.forEach((file, idx) => {
      const span = document.createElement("span");
      span.className = "file-chip";
      const label = document.createElement("span");
      label.textContent = file.name;
      const rm = document.createElement("button");
      rm.type = "button";
      rm.className = "chip-remove-btn";
      rm.title = "Remove file";
      rm.textContent = "×";
      rm.addEventListener("click", () => {
        state.uploadedFiles.splice(idx, 1);
        renderAttachments();
      });
      span.appendChild(label);
      span.appendChild(rm);
      chipsEl.appendChild(span);
    });
  }

  async function addIncomingFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    const status = document.getElementById("draft-status");
    let addedImages = 0;

    for (const file of files) {
      if (isImageFile(file)) {
        if (state.uploadedScreenshots.length >= MAX_SCREENSHOTS) {
          status.textContent = `Maximum of ${MAX_SCREENSHOTS} screenshots per episode reached.`;
          break;
        }
        const shotNum = state.uploadedScreenshots.length + 1;
        const shot = await processScreenshot(file, `fm-screenshot-${shotNum}.png`);
        state.uploadedScreenshots.push(shot);
        addedImages++;
      } else {
        const content = await file.text();
        state.uploadedFiles.push({ name: file.name, content });
      }
    }

    renderAttachments();
    if (addedImages > 0) {
      status.textContent = `Attached ${state.uploadedScreenshots.length} screenshot${state.uploadedScreenshots.length === 1 ? "" : "s"}.`;
      setTimeout(() => {
        if (status.textContent.startsWith("Attached ")) status.textContent = "";
      }, 2500);
    }
  }

  const fmFilesInput = document.getElementById("fm-files-input");
  const dropzoneEl = document.getElementById("dropzone");

  fmFilesInput.addEventListener("change", async (e) => {
    await addIncomingFiles(e.target.files);
    fmFilesInput.value = "";
  });

  ["dragenter", "dragover"].forEach((ev) => {
    dropzoneEl.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzoneEl.classList.add("drag-over");
    });
  });

  ["dragleave", "drop"].forEach((ev) => {
    dropzoneEl.addEventListener(ev, (e) => {
      e.preventDefault();
      dropzoneEl.classList.remove("drag-over");
    });
  });

  dropzoneEl.addEventListener("drop", async (e) => {
    if (e.dataTransfer?.files?.length) {
      await addIncomingFiles(e.dataTransfer.files);
    }
  });

  // Paste screenshots directly with Ctrl+V / Cmd+V when on the New Episode Studio tab
  document.addEventListener("paste", async (e) => {
    const studioActive = document.getElementById("tab-studio")?.classList.contains("active");
    if (!studioActive) return;
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles = items
      .filter((item) => item.type && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (imageFiles.length > 0) {
      e.preventDefault();
      await addIncomingFiles(imageFiles);
    }
  });

  // Generate Script with Gemini
  document.getElementById("generate-script-btn").addEventListener("click", async () => {
    if (!hasUsableKey()) {
      openKeyModal("Add your free Gemini API key below first, then click Generate Script again.");
      return;
    }
    const show = activeShow();
    if (!show) return;
    const btn = document.getElementById("generate-script-btn");
    const status = document.getElementById("draft-status");
    const saveNotes = document.getElementById("draft-notes").value.trim();
    const titleHint = document.getElementById("draft-title-hint").value.trim();

    if (
      !saveNotes &&
      state.uploadedFiles.length === 0 &&
      state.uploadedScreenshots.length === 0
    ) {
      status.textContent = "Drop a screenshot, attach an FM export, or add some save notes first.";
      return;
    }

    btn.disabled = true;
    const shotCount = state.uploadedScreenshots.length;
    status.textContent =
      shotCount > 0
        ? `Reading ${shotCount} FM screenshot${shotCount === 1 ? "" : "s"} & drafting script with Gemini...`
        : "Drafting 5-chapter script with Gemini...";
    try {
      const { episode } = await apiFetch(`/api/shows/${show.id}/episodes/draft`, {
        method: "POST",
        body: JSON.stringify({
          titleHint,
          saveNotes,
          files: state.uploadedFiles,
          screenshots: state.uploadedScreenshots.map(({ name, mimeType, dataBase64 }) => ({
            name,
            mimeType,
            dataBase64,
          })),
        }),
      });
      state.episodes.unshift(episode);
      state.activeEpisodeId = episode.id;
      document.getElementById("draft-notes").value = "";
      document.getElementById("draft-title-hint").value = "";
      state.uploadedFiles = [];
      state.uploadedScreenshots = [];
      renderAttachments();
      status.textContent = "";
      renderEpisodeList();
      renderActiveEpisode();
      document.getElementById("inline-editor").classList.remove("hidden");
      switchTab("episodes");
    } catch (err) {
      status.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Save Manual Script
  async function saveManual(shouldRender) {
    const show = activeShow();
    if (!show) return;
    const title = document.getElementById("manual-ep-title").value.trim() || "New Episode";
    const script_md = document.getElementById("manual-ep-script").value.trim();
    if (!script_md) return alert("Paste a script first.");
    const { episode } = await apiFetch(`/api/shows/${show.id}/episodes`, {
      method: "POST",
      body: JSON.stringify({ title, script_md }),
    });
    state.episodes.unshift(episode);
    state.activeEpisodeId = episode.id;
    document.getElementById("manual-ep-title").value = "";
    document.getElementById("manual-ep-script").value = "";
    renderEpisodeList();
    renderActiveEpisode();
    switchTab("episodes");
    if (shouldRender) await triggerRender(episode.id);
  }

  document.getElementById("save-manual-ep-btn").addEventListener("click", () => saveManual(false));
  document.getElementById("save-render-manual-btn").addEventListener("click", () => saveManual(true));

  // Inline Edit & Render
  async function triggerRender(epId) {
    if (!hasUsableKey()) {
      openKeyModal("Add your Gemini API key below first, then click Render Episode Audio again.");
      return;
    }
    const { episode } = await apiFetch(`/api/episodes/${epId}/render`, { method: "POST" });
    const idx = state.episodes.findIndex((e) => e.id === epId);
    if (idx !== -1) state.episodes[idx] = episode;
    renderEpisodeList();
    renderActiveEpisode();
  }

  document.getElementById("render-now-btn").addEventListener("click", () => {
    const ep = activeEpisode();
    if (ep) triggerRender(ep.id);
  });

  document.getElementById("edit-script-toggle-btn").addEventListener("click", () => {
    document.getElementById("inline-editor").classList.toggle("hidden");
  });

  document.getElementById("rerender-btn").addEventListener("click", () => {
    document.getElementById("inline-editor").classList.toggle("hidden");
  });

  document.getElementById("save-inline-script-btn").addEventListener("click", async () => {
    const ep = activeEpisode();
    if (!ep) return;
    const script_md = document.getElementById("inline-script-textarea").value;
    const { episode } = await apiFetch(`/api/episodes/${ep.id}`, {
      method: "PATCH",
      body: JSON.stringify({ script_md }),
    });
    const idx = state.episodes.findIndex((e) => e.id === ep.id);
    if (idx !== -1) state.episodes[idx] = episode;
    renderActiveEpisode();
  });

  document.getElementById("save-and-render-btn").addEventListener("click", async () => {
    const ep = activeEpisode();
    if (!ep) return;
    const script_md = document.getElementById("inline-script-textarea").value;
    await apiFetch(`/api/episodes/${ep.id}`, {
      method: "PATCH",
      body: JSON.stringify({ script_md }),
    });
    document.getElementById("inline-editor").classList.add("hidden");
    await triggerRender(ep.id);
  });

  // Show Settings Save
  document.getElementById("set-color").addEventListener("input", (e) => {
    document.getElementById("set-color-hex").textContent = e.target.value;
  });

  document.getElementById("show-settings-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const show = activeShow();
    if (!show) return;
    const status = document.getElementById("settings-status");
    status.textContent = "Saving...";
    try {
      const { show: updated } = await apiFetch(`/api/shows/${show.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: document.getElementById("set-name").value,
          club_name: document.getElementById("set-club").value,
          league: document.getElementById("set-league").value,
          stadium: document.getElementById("set-stadium").value,
          club_color: document.getElementById("set-color").value,
          lore_notes: document.getElementById("set-lore").value,
          host1_name: document.getElementById("set-h1-name").value,
          host1_voice: document.getElementById("set-h1-voice").value,
          host1_accent: document.getElementById("set-h1-accent").value,
          host2_name: document.getElementById("set-h2-name").value,
          host2_voice: document.getElementById("set-h2-voice").value,
          host2_accent: document.getElementById("set-h2-accent").value,
          season_memory: document.getElementById("set-memory").value,
        }),
      });
      const idx = state.shows.findIndex((s) => s.id === show.id);
      if (idx !== -1) state.shows[idx] = { ...state.shows[idx], ...updated };
      renderShowList();
      applyShowToUI();
      status.textContent = "Saved!";
      setTimeout(() => { status.textContent = ""; }, 2000);
    } catch (err) {
      status.textContent = err.message;
    }
  });

  // 1-Click Host Audition
  document.getElementById("audition-hosts-btn").addEventListener("click", async () => {
    if (!hasUsableKey()) {
      openKeyModal("Add your Gemini API key below first, then click Audition Hosts again.");
      return;
    }
    const show = activeShow();
    if (!show) return;
    const btn = document.getElementById("audition-hosts-btn");
    const status = document.getElementById("settings-status");
    const audioEl = document.getElementById("audition-audio");
    btn.disabled = true;
    status.textContent = "Synthesizing 10s host audition...";
    try {
      const res = await fetch(`/api/shows/${show.id}/audition`, {
        method: "POST",
        headers: apiHeaders(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.error || `Audition failed (${res.status})`);
      }
      const blob = await res.blob();
      audioEl.src = URL.createObjectURL(blob);
      audioEl.classList.remove("hidden");
      audioEl.play();
      status.textContent = "Playing audition!";
    } catch (err) {
      status.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Escape closes any open modal
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      document.querySelectorAll(".modal:not(.hidden)").forEach((m) => m.classList.add("hidden"));
    }
  });
}

async function init() {
  state.config = await apiFetch("/api/config");
  populateVoiceSelects();
  updateKeyPill();
  setupAudioEvents();
  setupInteractions();

  const { shows } = await apiFetch("/api/shows");
  state.shows = shows || [];
  if (state.shows.length > 0) {
    await selectShow(state.shows[0].id);
  }
}

init().catch((err) => {
  console.error(err);
});
