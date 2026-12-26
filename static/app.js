// IELTS AI Pro — Frontend Controller

const state = {
  bank: null,
  speakingIdx: { part1: 0, part2: 0, part3: 0 },
  currentSpeakingQ: "",
  currentReading: null,
  currentListening: null,
  recording: false,
  mediaRecorder: null,
  audioChunks: [],
  speechRec: null,
  recStartTime: 0,
  recTimerId: null,
  recDurationSec: 0,
  fillerCount: 0,
  writingTimerSec: 40 * 60,
  writingTimerId: null,
  config: JSON.parse(localStorage.getItem("ielts_ai_config") || "{}"),
  history: JSON.parse(localStorage.getItem("ielts_ai_history") || "[]"),
  authToken: localStorage.getItem("ielts_auth_token") || "",
  user: null,
  serverStatus: { server_llm_ready: false, server_deepgram_ready: false, daily_limit: 25, remaining_quota: 25 },
  authMode: "login",
  listeningAudio: null,
};

function getConfig() {
  return {
    provider: state.config.provider || "",
    api_key: state.config.api_key || "",
    model: state.config.model || "",
    base_url: state.config.base_url || "",
    deepgram_key: state.config.deepgram_key || "",
  };
}

function updateProviderBadge() {
  const cfg = getConfig();
  const dot = document.getElementById("provider-dot");
  const label = document.getElementById("provider-label");
  if (cfg.api_key || cfg.provider === "litellm") {
    dot.className = "w-2 h-2 rounded-full bg-emerald-400";
    label.textContent = `${cfg.provider.toUpperCase()}${cfg.deepgram_key ? " + Deepgram" : ""}`;
  } else if (state.serverStatus.server_llm_ready) {
    dot.className = "w-2 h-2 rounded-full bg-emerald-400";
    label.textContent = "AI Online";
  } else {
    dot.className = "w-2 h-2 rounded-full bg-amber-400";
    label.textContent = "API sozlanmagan";
  }
}

function closeMobileSidebar() {
  const sb = document.getElementById("app-sidebar");
  const bd = document.getElementById("sidebar-backdrop");
  if (sb) sb.classList.add("-translate-x-full");
  if (bd) bd.classList.add("hidden");
}

document.getElementById("mobile-menu-btn")?.addEventListener("click", () => {
  document.getElementById("app-sidebar")?.classList.remove("-translate-x-full");
  document.getElementById("sidebar-backdrop")?.classList.remove("hidden");
});
document.getElementById("close-sidebar-btn")?.addEventListener("click", closeMobileSidebar);
document.getElementById("sidebar-backdrop")?.addEventListener("click", closeMobileSidebar);

function switchTab(tabName) {
  document.querySelectorAll(".tab-panel").forEach((el) => el.classList.add("hidden"));
  document.getElementById(`tab-${tabName}`).classList.remove("hidden");
  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.classList.toggle("tab-active", btn.dataset.tab === tabName);
  });
  const titleMap = { dashboard: "Asosiy", coach: "Jonli Suhbat", speaking: "Speaking", writing: "Writing", reading: "Reading", listening: "Listening", vocab: "Lug‘at (C1)", peers: "O‘quvchilar chati" };
  const mt = document.getElementById("mobile-tab-title");
  if (mt) mt.textContent = titleMap[tabName] || tabName;
  if (tabName === "peers") loadPeers();
  closeMobileSidebar();
}

document.querySelectorAll(".nav-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

// --- Dashboard & History ---
function roundIeltsBand(val) {
  return (Math.round(val * 2) / 2).toFixed(1);
}

async function saveAttempt(module, title, band) {
  state.history.unshift({
    module,
    title,
    band: Number(band),
    date: new Date().toLocaleString(),
  });
  state.history = state.history.slice(0, 30);
  localStorage.setItem("ielts_ai_history", JSON.stringify(state.history));
  renderDashboard();
  if (state.authToken) {
    try {
      await apiPost("/api/attempts", { module, title, band: Number(band) });
    } catch {}
  }
}

function clearHistory() {
  state.history = [];
  localStorage.removeItem("ielts_ai_history");
  renderDashboard();
}

function getFeedbackLang() {
  return document.getElementById("global-feedback-lang")?.value || localStorage.getItem("ielts_feedback_lang") || "uz";
}

document.getElementById("global-feedback-lang")?.addEventListener("change", (e) => {
  localStorage.setItem("ielts_feedback_lang", e.target.value);
});

// Reading mobile switcher
document.getElementById("reading-mob-passage")?.addEventListener("click", () => {
  document.getElementById("reading-passage-box")?.classList.remove("hidden");
  document.getElementById("reading-questions-wrap")?.classList.add("hidden");
  document.getElementById("reading-mob-passage").className = "flex-1 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold";
  document.getElementById("reading-mob-questions").className = "flex-1 py-1.5 rounded-lg text-slate-400 text-xs font-medium";
});
document.getElementById("reading-mob-questions")?.addEventListener("click", () => {
  document.getElementById("reading-passage-box")?.classList.add("hidden");
  document.getElementById("reading-questions-wrap")?.classList.remove("hidden");
  document.getElementById("reading-mob-questions").className = "flex-1 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold";
  document.getElementById("reading-mob-passage").className = "flex-1 py-1.5 rounded-lg text-slate-400 text-xs font-medium";
});

function renderDashboard() {
  const wt = document.getElementById("dash-welcome-title");
  const dt = document.getElementById("dash-today-date");
  if (wt) wt.textContent = state.user ? `Xush kelibsiz, ${state.user.name.split(" ")[0]}!` : "Xush kelibsiz!";
  if (dt) dt.textContent = new Date().toLocaleDateString("uz-UZ", { weekday: "short", day: "numeric", month: "short" });
  const latest = {};
  for (const item of state.history) {
    if (!(item.module in latest)) latest[item.module] = item.band;
  }
  const mods = ["speaking", "writing", "reading", "listening"];
  const scores = [];
  for (const m of mods) {
    const el = document.getElementById(`dash-${m}`);
    if (latest[m] !== undefined) {
      el.textContent = latest[m].toFixed(1);
      scores.push(latest[m]);
    } else {
      el.textContent = "—";
    }
  }
  document.getElementById("dash-overall").textContent =
    scores.length > 0 ? roundIeltsBand(scores.reduce((a, b) => a + b, 0) / scores.length) : "—";

  const list = document.getElementById("history-list");
  if (state.history.length === 0) {
    list.innerHTML = "Hozircha natijalar yo‘q. Istalgan bo‘limdan boshlang!";
    return;
  }
  list.innerHTML = state.history
    .map(
      (h) => `
      <div class="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-xl px-3.5 py-2.5">
        <div>
          <span class="uppercase text-xs font-bold text-indigo-400 mr-2">${h.module}</span>
          <span class="text-slate-200">${escapeHtml(h.title)}</span>
          <span class="text-xs text-slate-500 ml-2">${h.date}</span>
        </div>
        <span class="font-bold text-emerald-400">Band ${h.band.toFixed(1)}</span>
      </div>`
    )
    .join("");
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function apiPost(url, body) {
  const headers = { "Content-Type": "application/json" };
  if (state.authToken) headers["Authorization"] = `Bearer ${state.authToken}`;
  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.detail || "Server xatosi");
  recordStreakDay();
  refreshStatus();
  return data;
}

// --- Settings Modal ---
const modal = document.getElementById("settings-modal");
document.getElementById("open-settings-btn").onclick = () => {
  const cfg = getConfig();
  document.getElementById("cfg-provider").value = cfg.provider;
  document.getElementById("cfg-api-key").value = cfg.api_key;
  document.getElementById("cfg-model").value = cfg.model;
  document.getElementById("cfg-base-url").value = cfg.base_url;
  document.getElementById("cfg-deepgram-key").value = cfg.deepgram_key;
  document.getElementById("cfg-status").textContent = "";
  modal.classList.remove("hidden");
};
document.getElementById("close-settings-btn").onclick = () => modal.classList.add("hidden");

function readModalConfig() {
  return {
    provider: document.getElementById("cfg-provider").value,
    api_key: document.getElementById("cfg-api-key").value.trim(),
    model: document.getElementById("cfg-model").value.trim(),
    base_url: document.getElementById("cfg-base-url").value.trim(),
    deepgram_key: document.getElementById("cfg-deepgram-key").value.trim(),
  };
}

document.getElementById("save-cfg-btn").onclick = () => {
  state.config = readModalConfig();
  localStorage.setItem("ielts_ai_config", JSON.stringify(state.config));
  updateProviderBadge();
  modal.classList.add("hidden");
};

document.getElementById("test-cfg-btn").onclick = async () => {
  const statusEl = document.getElementById("cfg-status");
  statusEl.className = "text-xs text-slate-300";
  statusEl.textContent = "Tekshirilmoqda...";
  try {
    const cfg = readModalConfig();
    const res = await apiPost("/api/test-connection", cfg);
    let msg = "✅ LLM ulandi!";
    if (res.deepgram_ok === true) msg += " | ✅ Deepgram ulandi!";
    if (res.deepgram_ok === false) msg += " | ❌ Deepgram kaliti noto‘g‘ri";
    statusEl.className = "text-xs text-emerald-400";
    statusEl.textContent = msg;
  } catch (e) {
    statusEl.className = "text-xs text-rose-400";
    statusEl.textContent = "❌ " + e.message;
  }
};

// --- Speaking Module ---
function loadSpeakingQuestion() {
  if (!state.bank) return;
  const part = document.getElementById("speaking-part-select").value;
  const label = document.getElementById("speaking-topic-label");
  const qText = document.getElementById("speaking-question-text");
  const bullets = document.getElementById("speaking-bullets");
  bullets.innerHTML = "";

  if (part === "part1") {
    const sets = state.bank.speaking.part1;
    const flat = sets.flatMap((s) => s.questions.map((q) => ({ topic: s.topic, q })));
    const item = flat[state.speakingIdx.part1 % flat.length];
    state.speakingIdx.part1++;
    label.textContent = `Part 1 — ${item.topic}`;
    qText.textContent = item.q;
    state.currentSpeakingQ = item.q;
  } else if (part === "part2") {
    const cards = state.bank.speaking.part2;
    const card = cards[state.speakingIdx.part2 % cards.length];
    state.speakingIdx.part2++;
    label.textContent = "Part 2 — Cue Card (1 min prep / 2 min speak)";
    qText.textContent = card.title;
    bullets.innerHTML = card.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("");
    state.currentSpeakingQ = `${card.title} (${card.bullets.join("; ")})`;
  } else {
    const p3 = state.bank.speaking.part2.flatMap((c) => c.part3);
    const q = p3[state.speakingIdx.part3 % p3.length];
    state.speakingIdx.part3++;
    label.textContent = "Part 3 — Discussion";
    qText.textContent = q;
    state.currentSpeakingQ = q;
  }
}

document.getElementById("speaking-part-select").onchange = loadSpeakingQuestion;
document.getElementById("next-speaking-btn").onclick = loadSpeakingQuestion;
document.getElementById("speak-question-btn").onclick = async () => {
  speechSynthesis.cancel();
  const text = document.getElementById("speaking-question-text").textContent;
  const useDeepgram = Boolean(getConfig().deepgram_key || state.serverStatus.server_deepgram_ready);
  if (useDeepgram) {
    try {
      const resp = await fetch("/api/listening/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, voice: "aura-2-pandora-en", deepgram_key: getConfig().deepgram_key }),
      });
      if (resp.ok) {
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audio.onended = () => URL.revokeObjectURL(url);
        audio.play();
        return;
      }
    } catch {}
  }
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-GB";
  speechSynthesis.speak(u);
};

document.getElementById("record-btn").onclick = async () => {
  const cfg = getConfig();
  const recBtn = document.getElementById("record-btn");
  const stopBtn = document.getElementById("stop-record-btn");
  const timerEl = document.getElementById("speaking-timer");
  const transcriptEl = document.getElementById("speaking-transcript");
  const metricsEl = document.getElementById("speaking-metrics");

  state.recStartTime = Date.now();
  state.recDurationSec = 0;
  state.fillerCount = 0;
  metricsEl.textContent = "";
  recBtn.classList.add("hidden");
  stopBtn.classList.remove("hidden");

  state.recTimerId = setInterval(() => {
    const sec = Math.floor((Date.now() - state.recStartTime) / 1000);
    state.recDurationSec = sec;
    timerEl.textContent = `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
  }, 500);

  if (cfg.deepgram_key || state.serverStatus.server_deepgram_ready) {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      state.audioChunks = [];
      state.mediaRecorder = new MediaRecorder(stream);
      state.mediaRecorder.ondataavailable = (e) => {
        if (e.data.size > 0) state.audioChunks.push(e.data);
      };
      state.mediaRecorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const mimeType = state.mediaRecorder.mimeType || "audio/webm";
        const blob = new Blob(state.audioChunks, { type: mimeType });
        metricsEl.textContent = "Deepgram transkripsiya qilmoqda...";
        try {
          const buf = await blob.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = "";
          for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
          const audio_base64 = btoa(binary);
          const data = await apiPost("/api/speaking/transcribe", {
            audio_base64,
            mime_type: mimeType,
            deepgram_key: cfg.deepgram_key,
          });
          transcriptEl.value = data.transcript;
          state.recDurationSec = data.duration_sec || state.recDurationSec;
          state.fillerCount = data.filler_count || 0;
          metricsEl.textContent = `${data.word_count} so‘z • ${data.wpm} WPM • ${data.filler_count} filler`;
        } catch (err) {
          metricsEl.textContent = "❌ " + err.message;
        }
      };
      state.mediaRecorder.start();
    } catch (err) {
      alert("Mikrofonga ruxsat berilmadi: " + err.message);
    }
  } else {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      alert("Brauzer Live Speech qo‘llab-quvvatlamaydi. Deepgram API kalitini kiriting yoki matnni qo‘lda yozing.");
      return;
    }
    state.speechRec = new SpeechRecognition();
    state.speechRec.lang = "en-US";
    state.speechRec.continuous = true;
    state.speechRec.interimResults = true;
    let finalTxt = "";
    state.speechRec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        if (e.results[i].isFinal) finalTxt += e.results[i][0].transcript + " ";
        else interim += e.results[i][0].transcript;
      }
      transcriptEl.value = (finalTxt + interim).trim();
    };
    state.speechRec.start();
  }
};

document.getElementById("stop-record-btn").onclick = () => {
  clearInterval(state.recTimerId);
  document.getElementById("record-btn").classList.remove("hidden");
  document.getElementById("stop-record-btn").classList.add("hidden");
  if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
    state.mediaRecorder.stop();
  }
  if (state.speechRec) {
    state.speechRec.stop();
    state.speechRec = null;
  }
};

document.getElementById("grade-speaking-btn").onclick = async () => {
  const transcript = document.getElementById("speaking-transcript").value.trim();
  if (!transcript) return alert("Avval javobni yozing yoki ovoz yozishni bajaring.");
  const box = document.getElementById("speaking-result");
  box.innerHTML = '<div class="text-indigo-400 animate-pulse">AI Examiner baholamoqda...</div>';
  try {
    const part = document.getElementById("speaking-part-select").value;
    const res = await apiPost("/api/speaking/grade", {
      part,
      question: state.currentSpeakingQ,
      transcript,
      duration_sec: state.recDurationSec || 45,
      filler_count: state.fillerCount || 0,
      feedback_lang: getFeedbackLang(),
      config: getConfig(),
    });
    saveAttempt("speaking", `${part.toUpperCase()}`, res.overall_band);
    const c = res.criteria || {};
    box.innerHTML = `
      <div class="space-y-4">
        <div class="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-xl p-4">
          <div>
            <div class="text-xs text-slate-400">Overall Speaking Band</div>
            <div class="text-3xl font-extrabold text-cyan-400">${res.overall_band}</div>
          </div>
          <div class="text-xs text-slate-400 text-right">
            <div>So‘zlar: <strong class="text-white">${res.word_count}</strong></div>
            <div>Tezlik: <strong class="text-white">${res.wpm} WPM</strong></div>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-2.5 text-xs">
          ${Object.entries(c)
            .map(
              ([k, v]) => `
            <div class="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <div class="flex justify-between font-semibold text-slate-200 mb-1">
                <span>${k.replace(/_/g, " ").toUpperCase()}</span>
                <span class="text-indigo-400">${v.score}</span>
              </div>
              <p class="text-slate-400">${escapeHtml(v.comment)}</p>
            </div>`
            )
            .join("")}
        </div>
        ${
          res.grammar_fixes?.length
            ? `<div class="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs space-y-1.5">
                <div class="font-semibold text-amber-300">Grammatik tuzatishlar:</div>
                ${res.grammar_fixes.map((g) => `<div><span class="line-through text-rose-400">${escapeHtml(g.original)}</span> → <span class="text-emerald-400">${escapeHtml(g.better)}</span></div>`).join("")}
              </div>`
            : ""
        }
        ${
          res.vocabulary_upgrades?.length
            ? `<div class="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs space-y-1">
                <div class="font-semibold text-cyan-300">Band 8+ Leksika:</div>
                ${res.vocabulary_upgrades.map((v) => `<div><b>${escapeHtml(v.used)}</b> → <span class="text-emerald-400">${escapeHtml(v.band8_alternative)}</span></div>`).join("")}
              </div>`
            : ""
        }
        <div class="bg-emerald-950/30 border border-emerald-500/30 rounded-xl p-3.5 text-xs space-y-1">
          <div class="font-semibold text-emerald-300">Band 8.5+ Namuna Javob:</div>
          <p class="text-slate-200 leading-relaxed">${escapeHtml(res.band_8_5_sample_answer)}</p>
        </div>
        ${
          res.follow_up_question
            ? `<div class="text-xs text-indigo-300"><b>Keyingi savol:</b> ${escapeHtml(res.follow_up_question)}</div>`
            : ""
        }
      </div>`;
  } catch (e) {
    box.innerHTML = `<div class="text-rose-400">❌ ${escapeHtml(e.message)}</div>`;
  }
};

// --- Writing Module ---
state.writingIdx = { task1: 0, task2: 0 };

function loadWritingPrompts() {
  if (!state.bank) return;
  const type = document.getElementById("writing-task-select").value;
  const list = state.bank.writing[type] || [];
  if (!list.length) return;
  const idx = state.writingIdx[type] % list.length;
  state.writingIdx[type]++;
  const p = list[idx];
  document.getElementById("writing-prompt-text").value = p.prompt;
  state.writingTimerSec = p.time_minutes * 60;
  updateWritingTimerUI();
}

function updateWritingTimerUI() {
  const m = Math.floor(state.writingTimerSec / 60);
  const s = state.writingTimerSec % 60;
  document.getElementById("writing-timer").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

document.getElementById("writing-task-select").onchange = loadWritingPrompts;
document.getElementById("next-writing-btn").onclick = loadWritingPrompts;

document.getElementById("writing-essay").oninput = (e) => {
  const words = e.target.value.trim() ? e.target.value.trim().split(/\s+/).length : 0;
  document.getElementById("writing-word-count").textContent = words;
};

document.getElementById("writing-timer-btn").onclick = (e) => {
  if (state.writingTimerId) {
    clearInterval(state.writingTimerId);
    state.writingTimerId = null;
    e.target.textContent = "▶ Start";
  } else {
    e.target.textContent = "⏸ Pause";
    state.writingTimerId = setInterval(() => {
      if (state.writingTimerSec > 0) {
        state.writingTimerSec--;
        updateWritingTimerUI();
      }
    }, 1000);
  }
};

document.getElementById("grade-writing-btn").onclick = async () => {
  const prompt = document.getElementById("writing-prompt-text").value.trim();
  const essay = document.getElementById("writing-essay").value.trim();
  if (!essay) return alert("Avval inshoni yozing.");
  const box = document.getElementById("writing-result");
  box.innerHTML = '<div class="text-emerald-400 animate-pulse">Examiner inshoni tekshirmoqda...</div>';
  try {
    const taskType = document.getElementById("writing-task-select").value;
    const res = await apiPost("/api/writing/grade", {
      task_type: taskType,
      prompt,
      essay,
      feedback_lang: getFeedbackLang(),
      config: getConfig(),
    });
    saveAttempt("writing", taskType.toUpperCase(), res.overall_band);
    box.innerHTML = `
      <div class="space-y-4">
        <div class="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-xl p-4">
          <div>
            <div class="text-xs text-slate-400">Overall Writing Band</div>
            <div class="text-3xl font-extrabold text-emerald-400">${res.overall_band}</div>
          </div>
          <div class="text-xs text-slate-400">So‘zlar: <strong class="text-white">${res.word_count}</strong></div>
        </div>
        <div class="grid grid-cols-2 gap-2.5 text-xs">
          ${Object.entries(res.criteria || {})
            .map(
              ([k, v]) => `
            <div class="bg-slate-950 border border-slate-800 rounded-xl p-3">
              <div class="flex justify-between font-semibold text-slate-200 mb-1">
                <span>${k.replace(/_/g, " ").toUpperCase()}</span>
                <span class="text-emerald-400">${v.score}</span>
              </div>
              <p class="text-slate-400">${escapeHtml(v.comment)}</p>
            </div>`
            )
            .join("")}
        </div>
        ${
          res.corrections?.length
            ? `<div class="bg-slate-950 border border-slate-800 rounded-xl p-3 text-xs space-y-2">
                <div class="font-semibold text-amber-300">Xatolar tahlili:</div>
                ${res.corrections
                  .map(
                    (c) => `
                  <div class="border-l-2 border-amber-500/40 pl-2">
                    <div><span class="line-through text-rose-400">${escapeHtml(c.original)}</span></div>
                    <div class="text-emerald-400">→ ${escapeHtml(c.corrected)}</div>
                    <div class="text-slate-400">${escapeHtml(c.reason)}</div>
                  </div>`
                  )
                  .join("")}
              </div>`
            : ""
        }
        <div class="bg-emerald-950/30 border border-emerald-500/30 rounded-xl p-3.5 text-xs space-y-1">
          <div class="font-semibold text-emerald-300">Band 8.5+ Model Essay:</div>
          <p class="text-slate-200 whitespace-pre-line leading-relaxed">${escapeHtml(res.model_essay_band_8_5)}</p>
        </div>
      </div>`;
  } catch (e) {
    box.innerHTML = `<div class="text-rose-400">❌ ${escapeHtml(e.message)}</div>`;
  }
};

// --- Reading Module ---
function renderReading(passage) {
  state.currentReading = passage;
  document.getElementById("reading-title-badge").textContent = passage.title;
  document.getElementById("reading-passage-box").innerHTML = `
    <h3 class="text-lg font-bold text-white">${escapeHtml(passage.title)}</h3>
    ${passage.paragraphs
      .map((p) => `<p><span class="font-bold text-amber-400 mr-2">[${escapeHtml(p.label)}]</span>${escapeHtml(p.text)}</p>`)
      .join("")}
  `;
  document.getElementById("reading-questions-box").innerHTML = passage.questions
    .map(
      (q) => `
      <div class="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2 text-sm" data-rq="${q.id}">
        <div class="font-medium text-slate-200">${q.id}. ${escapeHtml(q.question)}</div>
        <div class="space-y-1">
          ${q.options
            .map(
              (opt) => `
            <label class="flex items-center gap-2 text-xs text-slate-300 cursor-pointer hover:text-white">
              <input type="radio" name="rq-${q.id}" value="${escapeHtml(opt)}" class="accent-amber-500" />
              <span>${escapeHtml(opt)}</span>
            </label>`
            )
            .join("")}
        </div>
        <div class="rq-feedback text-xs hidden"></div>
      </div>`
    )
    .join("");
  document.getElementById("reading-score-box").classList.add("hidden");
}

document.getElementById("submit-reading-btn").onclick = () => {
  const p = state.currentReading;
  if (!p) return;
  let correct = 0;
  for (const q of p.questions) {
    const sel = document.querySelector(`input[name="rq-${q.id}"]:checked`);
    const val = sel ? sel.value : "";
    const fb = document.querySelector(`[data-rq="${q.id}"] .rq-feedback`);
    fb.classList.remove("hidden");
    if (val === q.answer) {
      correct++;
      fb.innerHTML = `<span class="text-emerald-400">✅ To‘g‘ri!</span> <span class="text-slate-400">${escapeHtml(q.evidence || "")}</span>`;
    } else {
      fb.innerHTML = `<span class="text-rose-400">❌ Xato (To‘g‘ri: ${escapeHtml(q.answer)})</span> <span class="text-slate-400">${escapeHtml(q.evidence || "")}</span>`;
    }
  }
  const band = roundIeltsBand(4.0 + (correct / p.questions.length) * 5.0);
  saveAttempt("reading", p.title, band);
  const box = document.getElementById("reading-score-box");
  box.classList.remove("hidden");
  box.innerHTML = `Natija: <strong class="text-amber-400">${correct}/${p.questions.length}</strong> — Taxminiy Band: <strong class="text-emerald-400">${band}</strong>`;
};

document.getElementById("generate-reading-btn").onclick = async () => {
  const topic = document.getElementById("reading-topic-input").value.trim() || "Future of Urban Mobility";
  const btn = document.getElementById("generate-reading-btn");
  btn.textContent = "Yaratilmoqda...";
  btn.disabled = true;
  try {
    const data = await apiPost("/api/reading/generate", { topic, config: getConfig() });
    renderReading(data);
  } catch (e) {
    alert(e.message);
  } finally {
    btn.textContent = "Yangi test yaratish";
    btn.disabled = false;
  }
};

// --- Listening Module ---
function renderListening(test) {
  state.currentListening = test;
  document.getElementById("listening-title").textContent = test.title;
  document.getElementById("listening-transcript-box").innerHTML = test.script
    .map((line) => `<div><strong class="text-violet-300">${escapeHtml(line.speaker)}:</strong> ${escapeHtml(line.text)}</div>`)
    .join("");
  document.getElementById("listening-questions-box").innerHTML = test.questions
    .map((q) => {
      if (q.type === "mcq") {
        return `
          <div class="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2 text-sm" data-lq="${q.id}">
            <div class="font-medium text-slate-200">${q.id}. ${escapeHtml(q.question)}</div>
            <div class="space-y-1">
              ${q.options
                .map(
                  (opt) => `
                <label class="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input type="radio" name="lq-${q.id}" value="${escapeHtml(opt)}" class="accent-violet-500" />
                  <span>${escapeHtml(opt)}</span>
                </label>`
                )
                .join("")}
            </div>
            <div class="lq-feedback text-xs hidden"></div>
          </div>`;
      }
      return `
        <div class="bg-slate-950 border border-slate-800 rounded-xl p-3.5 space-y-2 text-sm" data-lq="${q.id}">
          <div class="font-medium text-slate-200">${q.id}. ${escapeHtml(q.question)}</div>
          <input type="text" name="lq-text-${q.id}" placeholder="${escapeHtml(q.hint || "Javobni yozing")}" class="w-full bg-slate-900 border border-slate-700 rounded-lg px-3 py-1.5 text-xs" />
          <div class="lq-feedback text-xs hidden"></div>
        </div>`;
    })
    .join("");
  document.getElementById("listening-score-box").classList.add("hidden");
}

document.getElementById("toggle-transcript-btn").onclick = () => {
  document.getElementById("listening-transcript-box").classList.toggle("hidden");
};

document.getElementById("play-listening-btn").onclick = async () => {
  if (!state.currentListening) return;
  speechSynthesis.cancel();
  if (state.listeningAudio) {
    state.listeningAudio.pause();
    state.listeningAudio = null;
  }
  const speed = Number(document.getElementById("listening-speed").value || 1.0);
  const nowEl = document.getElementById("listening-now-playing");
  const script = state.currentListening.script;
  const useDeepgram = Boolean(getConfig().deepgram_key || state.serverStatus.server_deepgram_ready);
  let idx = 0;

  async function speakNext() {
    if (idx >= script.length) {
      nowEl.textContent = "✅ Audio tugadi.";
      return;
    }
    const curIdx = idx++;
    const line = script[curIdx];
    nowEl.textContent = `🔊 ${line.speaker} gapirmoqda...`;

    if (useDeepgram) {
      try {
        const voice = curIdx % 2 === 0 ? "aura-2-pandora-en" : "aura-2-draco-en";
        const resp = await fetch("/api/listening/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text: line.text, voice, deepgram_key: getConfig().deepgram_key }),
        });
        if (resp.ok) {
          const blob = await resp.blob();
          const url = URL.createObjectURL(blob);
          const audio = new Audio(url);
          audio.playbackRate = speed;
          state.listeningAudio = audio;
          audio.onended = () => {
            URL.revokeObjectURL(url);
            speakNext();
          };
          audio.play();
          return;
        }
      } catch {}
    }

    const u = new SpeechSynthesisUtterance(line.text);
    u.lang = "en-GB";
    u.rate = speed;
    u.pitch = curIdx % 2 === 0 ? 1.08 : 0.95;
    u.onend = speakNext;
    speechSynthesis.speak(u);
  }
  speakNext();
};

document.getElementById("stop-listening-btn").onclick = () => {
  speechSynthesis.cancel();
  if (state.listeningAudio) {
    state.listeningAudio.pause();
    state.listeningAudio = null;
  }
  document.getElementById("listening-now-playing").textContent = "⏹️ To‘xtatildi.";
};

document.getElementById("submit-listening-btn").onclick = () => {
  const test = state.currentListening;
  if (!test) return;
  let correct = 0;
  for (const q of test.questions) {
    let val = "";
    if (q.type === "mcq") {
      const sel = document.querySelector(`input[name="lq-${q.id}"]:checked`);
      val = sel ? sel.value : "";
    } else {
      val = (document.querySelector(`input[name="lq-text-${q.id}"]`)?.value || "").trim();
    }
    const fb = document.querySelector(`[data-lq="${q.id}"] .lq-feedback`);
    fb.classList.remove("hidden");
    const ok = val.toLowerCase() === String(q.answer).toLowerCase() || (q.answer === "four" && val === "4");
    if (ok) {
      correct++;
      fb.innerHTML = `<span class="text-emerald-400">✅ To‘g‘ri!</span>`;
    } else {
      fb.innerHTML = `<span class="text-rose-400">❌ Xato (To‘g‘ri: ${escapeHtml(q.answer)})</span>`;
    }
  }
  const band = roundIeltsBand(4.0 + (correct / test.questions.length) * 5.0);
  saveAttempt("listening", test.title, band);
  const box = document.getElementById("listening-score-box");
  box.classList.remove("hidden");
  box.innerHTML = `Natija: <strong class="text-violet-400">${correct}/${test.questions.length}</strong> — Taxminiy Band: <strong class="text-emerald-400">${band}</strong>`;
};

document.getElementById("generate-listening-btn").onclick = async () => {
  const topic = document.getElementById("listening-topic-input").value.trim() || "University Sports Club Membership";
  const btn = document.getElementById("generate-listening-btn");
  btn.textContent = "Yaratilmoqda...";
  btn.disabled = true;
  try {
    const data = await apiPost("/api/listening/generate", { topic, config: getConfig() });
    renderListening(data);
  } catch (e) {
    alert(e.message);
  } finally {
    btn.textContent = "Yangi dialog yaratish";
    btn.disabled = false;
  }
};

// --- AI Coach (Strict / Conversational + Live Voice Call) ---
state.coachHistory = [];
state.coachRecorder = null;
state.coachChunks = [];
state.coachLiveCall = false;
state.coachAudio = null;
state.coachVizFrame = null;
state.coachAudioCtx = null;

state.coachLipTimer = null;

function setFaceExpression(emotion) {
  const pill = document.getElementById("coach-pill");
  const browL = document.getElementById("face-brow-l");
  const browR = document.getElementById("face-brow-r");
  const eyeL = document.getElementById("face-eye-l");
  const eyeR = document.getElementById("face-eye-r");
  const mouth = document.getElementById("face-mouth");
  const badge = document.getElementById("coach-emotion-badge");
  if (!pill) return;
  if (badge) badge.textContent = emotion;

  const borders = {
    angry: "border-rose-600 shadow-[0_0_45px_rgba(225,29,72,0.65)] anim-angry",
    strict: "border-red-500 shadow-[0_0_38px_rgba(239,68,68,0.5)]",
    skeptical: "border-amber-500 shadow-[0_0_35px_rgba(245,158,11,0.45)]",
    disappointed: "border-orange-500 shadow-[0_0_35px_rgba(249,115,22,0.45)]",
    impressed: "border-emerald-500 shadow-[0_0_40px_rgba(16,185,129,0.55)] anim-impressed",
    listening: "border-emerald-400 shadow-[0_0_40px_rgba(52,211,153,0.5)] scale-105",
    thinking: "border-blue-500 shadow-[0_0_35px_rgba(59,130,246,0.45)]",
    curious: "border-cyan-500 shadow-[0_0_35px_rgba(6,182,212,0.45)]",
  };
  pill.className = "relative w-48 sm:w-56 h-24 sm:h-28 rounded-full bg-white border-[10px] flex items-center justify-center transition-all duration-300 " +
    (borders[emotion] || "border-blue-500 shadow-[0_0_35px_rgba(59,130,246,0.35)]");
  const angerMark = document.getElementById("face-anger-mark");
  if (angerMark) angerMark.classList.toggle("hidden", emotion !== "angry");

  eyeL.setAttribute("r", emotion === "listening" || emotion === "curious" ? "9.5" : "8.5");
  eyeR.setAttribute("r", emotion === "listening" || emotion === "curious" ? "9.5" : "8.5");
  eyeL.setAttribute("cx", emotion === "thinking" ? "55" : "50");
  eyeR.setAttribute("cx", emotion === "thinking" ? "135" : "130");

  if (emotion === "angry" || emotion === "strict") {
    browL.setAttribute("d", "M 36 16 L 64 25");
    browR.setAttribute("d", "M 144 16 L 116 25");
    mouth.setAttribute("d", "M 74 56 Q 90 48 106 56");
  } else if (emotion === "skeptical" || emotion === "disappointed") {
    browL.setAttribute("d", "M 38 14 Q 50 10 62 16");
    browR.setAttribute("d", "M 118 22 L 142 22");
    mouth.setAttribute("d", "M 76 54 L 104 51");
  } else if (emotion === "impressed") {
    browL.setAttribute("d", "M 38 16 Q 50 10 62 16");
    browR.setAttribute("d", "M 118 16 Q 130 10 142 16");
    mouth.setAttribute("d", "M 74 48 Q 90 62 106 48");
  } else if (emotion === "listening") {
    browL.setAttribute("d", "M 38 17 Q 50 13 62 17");
    browR.setAttribute("d", "M 118 17 Q 130 13 142 17");
    mouth.setAttribute("d", "M 82 52 L 98 52");
  } else {
    browL.setAttribute("d", "M 38 20 Q 50 18 62 20");
    browR.setAttribute("d", "M 118 20 Q 130 18 142 20");
    mouth.setAttribute("d", "M 76 52 L 104 52");
  }
}

function startLipSync(emotion = "neutral") {
  stopLipSync(emotion);
  const mouth = document.getElementById("face-mouth");
  const pill = document.getElementById("coach-pill");
  if (!mouth) return;
  if (pill && (emotion === "angry" || emotion === "strict")) {
    pill.style.transform = "scale(1.06)";
  }
  const shapes = [
    "M 76 52 L 104 52",
    "M 76 48 Q 90 66 104 48",
    "M 78 50 Q 90 60 102 50",
    "M 74 47 Q 90 68 106 47",
  ];
  let i = 0;
  state.coachLipTimer = setInterval(() => {
    mouth.setAttribute("d", shapes[i++ % shapes.length]);
    if (pill && emotion === "angry") {
      pill.style.transform = i % 2 === 0 ? "translateX(-2px) scale(1.06)" : "translateX(2px) scale(1.06)";
    }
  }, 110);
}

function stopLipSync(emotion = "neutral") {
  if (state.coachLipTimer) {
    clearInterval(state.coachLipTimer);
    state.coachLipTimer = null;
  }
  const pill = document.getElementById("coach-pill");
  if (pill) pill.style.transform = "";
  setFaceExpression(emotion);
}

// Natural eye blinking
setInterval(() => {
  const eyeL = document.getElementById("face-eye-l");
  const eyeR = document.getElementById("face-eye-r");
  if (!eyeL || !eyeR) return;
  const prevR = eyeL.getAttribute("r") || "8.5";
  eyeL.setAttribute("r", "1.5");
  eyeR.setAttribute("r", "1.5");
  setTimeout(() => {
    eyeL.setAttribute("r", prevR);
    eyeR.setAttribute("r", prevR);
  }, 130);
}, 3800);

function setCoachStage(statusText, captionText, mode = "idle", emotion = null) {
  const statusEl = document.getElementById("coach-live-status");
  const capEl = document.getElementById("coach-live-caption");
  if (statusEl && statusText) statusEl.textContent = statusText;
  if (capEl && captionText !== null) capEl.textContent = captionText;
  if (mode === "listening") setFaceExpression("listening");
  else if (mode === "thinking") setFaceExpression(emotion || "thinking");
  else if (mode === "speaking") {
    setFaceExpression(emotion || "strict");
    startLipSync(emotion);
  } else {
    stopLipSync(emotion || "neutral");
  }
}

function stopVisualizer() {
  if (state.coachVizFrame) cancelAnimationFrame(state.coachVizFrame);
  state.coachVizFrame = null;
  if (state.coachAudioCtx) {
    state.coachAudioCtx.close().catch(() => {});
    state.coachAudioCtx = null;
  }
  const canvas = document.getElementById("coach-visualizer");
  if (canvas) {
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
}

function startVisualizerAndVAD(stream, onSilence) {
  stopVisualizer();
  const canvas = document.getElementById("coach-visualizer");
  const ctx = canvas.getContext("2d");
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const audioCtx = new AudioCtx();
  state.coachAudioCtx = audioCtx;
  const src = audioCtx.createMediaStreamSource(stream);
  const analyser = audioCtx.createAnalyser();
  analyser.fftSize = 64;
  src.connect(analyser);
  const data = new Uint8Array(analyser.frequencyBinCount);

  let heardSpeech = false;
  let silenceStart = 0;
  const startTime = Date.now();

  function draw() {
    state.coachVizFrame = requestAnimationFrame(draw);
    analyser.getByteFrequencyData(data);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const barW = canvas.width / 20;
    let sum = 0;
    for (let i = 0; i < 20; i++) {
      const v = data[i] || 0;
      sum += v;
      const h = Math.max(3, (v / 255) * (canvas.height - 6));
      ctx.fillStyle = state.coachLiveCall ? "#34d399" : "#f43f5e";
      ctx.fillRect(i * barW + 1, canvas.height - h - 2, barW - 2, h);
    }
    const avg = sum / 20;
    if (avg > 18) {
      heardSpeech = true;
      silenceStart = 0;
    } else if (state.coachLiveCall && heardSpeech && Date.now() - startTime > 1200) {
      if (!silenceStart) silenceStart = Date.now();
      else if (Date.now() - silenceStart > 1700) {
        stopVisualizer();
        if (onSilence) onSilence();
      }
    }
  }
  draw();
}

state.coachSessionId = null;

async function fetchTTSBlob(text, emotion, lang = "en") {
  const fast = lang !== "uz";
  const voice = emotion === "impressed" || emotion === "curious" ? "aura-2-thalia-en" : "aura-2-apollo-en";
  const resp = await fetch("/api/listening/tts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice, emotion, lang, fast, deepgram_key: getConfig().deepgram_key }),
  });
  if (!resp.ok) throw new Error("TTS failed");
  return await resp.blob();
}

async function speakCoachText(text, onDone, emotion = "curious", lang = "en") {
  speechSynthesis.cancel();
  if (state.coachAudio) {
    state.coachAudio.pause();
    state.coachAudio = null;
  }
  const useTTS = Boolean(getConfig().deepgram_key || state.serverStatus.server_deepgram_ready || state.serverStatus.server_llm_ready);
  const rates = { angry: 1.08, strict: 1.04, skeptical: 0.96, disappointed: 0.94, impressed: 1.02, curious: 1.0 };
  const rate = rates[emotion] || 1.0;

  if (useTTS) {
    setCoachStage("Ovoz yuklanmoqda...", text, "thinking", emotion);
    try {
      const blob = await fetchTTSBlob(text, emotion, lang);
      const url = URL.createObjectURL(blob);
      setCoachStage("Gapirmoqda...", text, "speaking", emotion);
      const played = await new Promise((resolve) => {
        const audio = new Audio(url);
        audio.playbackRate = rate;
        state.coachAudio = audio;
        audio.onended = () => { URL.revokeObjectURL(url); state.coachAudio = null; resolve(true); };
        audio.onerror = () => { URL.revokeObjectURL(url); state.coachAudio = null; resolve(false); };
        audio.play().catch(() => { URL.revokeObjectURL(url); state.coachAudio = null; resolve(false); });
      });
      if (played) {
        setCoachStage("Tayyor", text, "idle", emotion);
        if (onDone) onDone();
        return;
      }
    } catch {}
  }

  setCoachStage("Gapirmoqda...", text, "speaking", emotion);
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang === "uz" ? "uz-UZ" : "en-GB";
  u.rate = rate;
  u.onend = () => {
    setCoachStage("Tayyor", text, "idle", emotion);
    if (onDone) onDone();
  };
  u.onerror = () => {
    setCoachStage("Tayyor", text, "idle", emotion);
    if (onDone) onDone();
  };
  speechSynthesis.speak(u);
}

async function loadCoachSessions() {
  try {
    const headers = state.authToken ? { Authorization: `Bearer ${state.authToken}` } : {};
    const d = await fetch("/api/coach/sessions", { headers }).then((r) => r.json());
    const listEl = document.getElementById("coach-sessions-list");
    if (!d.sessions || !d.sessions.length) {
      listEl.innerHTML = "Hozircha suhbatlar yo‘q.";
    } else {
      listEl.innerHTML = d.sessions
        .map(
          (s) => `
          <div class="flex items-center gap-1 rounded-xl border ${state.coachSessionId === s.id ? "bg-indigo-600/20 border-indigo-500/40 text-indigo-200" : "bg-slate-950 border-slate-800 text-slate-300"} px-2 py-1.5">
            <button onclick="openCoachSession(${s.id})" class="flex-1 text-left truncate hover:text-white">${escapeHtml(s.title)}</button>
            <button onclick="renameCoachSession(${s.id}, '${escapeHtml(s.title).replace(/'/g, "\\'")}')" title="Tahrirlash" class="text-slate-400 hover:text-amber-300 px-1">✏️</button>
            <button onclick="deleteCoachSession(${s.id})" title="O‘chirish" class="text-slate-400 hover:text-rose-400 px-1">🗑️</button>
          </div>`
        )
        .join("");
    }
    const memBox = document.getElementById("coach-memory-box");
    const memList = document.getElementById("coach-memory-list");
    if (d.memory && d.memory.length) {
      memBox.classList.remove("hidden");
      memList.innerHTML = d.memory.map((m) => `<li>• ${escapeHtml(m)}</li>`).join("");
    }
  } catch {}
}

async function renameCoachSession(sid, oldTitle) {
  const title = prompt("Suhbat nomini kiriting:", oldTitle);
  if (!title || !title.trim()) return;
  await fetch(`/api/coach/sessions/${sid}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: title.trim() }),
  });
  loadCoachSessions();
}

async function deleteCoachSession(sid) {
  if (!confirm("Ushbu suhbatni o‘chirishni xohlaysizmi?")) return;
  await fetch(`/api/coach/sessions/${sid}`, { method: "DELETE" });
  if (state.coachSessionId === sid) {
    state.coachSessionId = null;
    state.coachHistory = [];
    document.getElementById("coach-chat-feed").innerHTML = `<div class="bg-slate-950 border border-slate-800 rounded-xl p-3.5 max-w-[85%]"><p class="text-slate-200">Suhbat o‘chirildi. Yangi suhbat boshlang!</p></div>`;
  }
  loadCoachSessions();
}

async function openCoachSession(sid) {
  state.coachSessionId = sid;
  const d = await fetch(`/api/coach/sessions/${sid}`).then((r) => r.json());
  const feed = document.getElementById("coach-chat-feed");
  state.coachHistory = [];
  feed.innerHTML = "";
  for (const m of d.messages || []) {
    state.coachHistory.push({ role: m.role, content: m.content });
    if (m.role === "user") {
      feed.innerHTML += `<div class="flex justify-end"><div class="bg-indigo-600/25 border border-indigo-500/40 rounded-xl p-3 max-w-[80%] text-slate-100">${escapeHtml(m.content)}</div></div>`;
    } else {
      feed.innerHTML += `<div class="bg-slate-950 border border-slate-800 rounded-xl p-3.5 max-w-[85%] text-slate-100">${escapeHtml(m.content)}</div>`;
    }
  }
  feed.scrollTop = feed.scrollHeight;
  loadCoachSessions();
}

async function sendCoachMessage(text) {
  const msg = text.trim();
  if (!msg) return;
  const feed = document.getElementById("coach-chat-feed");
  const input = document.getElementById("coach-input");
  input.value = "";

  feed.innerHTML += `
    <div class="flex justify-end">
      <div class="bg-indigo-600/25 border border-indigo-500/40 rounded-xl p-3 max-w-[80%] text-slate-100">${escapeHtml(msg)}</div>
    </div>`;
  const thinkingId = "coach-wait-" + Date.now();
  feed.innerHTML += `<div id="${thinkingId}" class="text-xs text-indigo-300 animate-pulse">Javob tayyorlanmoqda...</div>`;
  feed.scrollTop = feed.scrollHeight;
  setCoachStage("Fikrlayapman...", `"${msg}"`, "thinking");

  try {
    const res = await apiPost("/api/coach/chat", {
      session_id: state.coachSessionId,
      history: state.coachHistory,
      user_message: msg,
      feedback_lang: getFeedbackLang(),
      study_plan: state.studyPlan || {},
      config: getConfig(),
    });
    document.getElementById(thinkingId)?.remove();
    state.coachSessionId = res.session_id;
    state.coachHistory.push({ role: "user", content: msg });
    state.coachHistory.push({ role: "assistant", content: res.reply });

    feed.innerHTML += `
      <div class="bg-slate-950 border border-slate-800 rounded-xl p-3.5 max-w-[85%]">
        <p class="text-slate-100 leading-relaxed">${escapeHtml(res.reply)}</p>
      </div>`;
    feed.scrollTop = feed.scrollHeight;
    setFaceExpression(res.emotion || "curious");
    loadCoachSessions();
    speakCoachText(res.reply, () => {
      if (state.coachLiveCall) startCoachListening();
    }, res.emotion || "curious", res.lang || "en");
  } catch (e) {
    document.getElementById(thinkingId)?.remove();
    setCoachStage("Xato", e.message, "idle");
    feed.innerHTML += `<div class="text-xs text-rose-400">❌ ${escapeHtml(e.message)}</div>`;
  }
}

async function startCoachListening() {
  const micBtn = document.getElementById("coach-mic-btn");
  const stopBtn = document.getElementById("coach-stop-mic-btn");
  const useDeepgram = Boolean(getConfig().deepgram_key || state.serverStatus.server_deepgram_ready);

  let liveRec = null;
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) {
    liveRec = new SR();
    liveRec.lang = "en-US";
    liveRec.continuous = true;
    liveRec.interimResults = true;
    liveRec.onresult = (e) => {
      let txt = "";
      for (let i = 0; i < e.results.length; i++) txt += e.results[i][0].transcript + " ";
      if (txt.trim()) document.getElementById("coach-live-caption").textContent = "Siz: " + txt.trim();
    };
    try { liveRec.start(); } catch {}
  }

  if (!useDeepgram) {
    if (!liveRec) return alert("Mikrofon ishlamadi.");
    setCoachStage("Tinglayapman...", "Ingliz tilida gapiring...", "listening");
    micBtn.classList.add("hidden");
    stopBtn.classList.remove("hidden");
    let finalTxt = "";
    liveRec.onresult = (e) => {
      finalTxt = "";
      for (let i = 0; i < e.results.length; i++) finalTxt += e.results[i][0].transcript + " ";
      document.getElementById("coach-live-caption").textContent = "Siz: " + finalTxt.trim();
    };
    stopBtn.onclick = () => {
      try { liveRec.stop(); } catch {}
      micBtn.classList.remove("hidden");
      stopBtn.classList.add("hidden");
      if (finalTxt.trim()) sendCoachMessage(finalTxt.trim());
    };
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    state.coachChunks = [];
    state.coachRecorder = new MediaRecorder(stream);
    micBtn.classList.add("hidden");
    stopBtn.classList.remove("hidden");
    setCoachStage("Tinglayapman...", "Gapiring (ekranda jonli to‘lqin ko‘rinadi)...", "listening");

    const stopRecording = () => {
      try { liveRec?.stop(); } catch {}
      stopVisualizer();
      if (state.coachRecorder && state.coachRecorder.state !== "inactive") state.coachRecorder.stop();
    };

    startVisualizerAndVAD(stream, stopRecording);
    state.coachRecorder.ondataavailable = (e) => { if (e.data.size > 0) state.coachChunks.push(e.data); };
    state.coachRecorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      stopVisualizer();
      micBtn.classList.remove("hidden");
      stopBtn.classList.add("hidden");
      const mimeType = state.coachRecorder.mimeType || "audio/webm";
      const blob = new Blob(state.coachChunks, { type: mimeType });
      if (blob.size < 800) {
        if (state.coachLiveCall) startCoachListening();
        return;
      }
      setCoachStage("Aniqlanmoqda...", "Deepgram nutqingizni o‘qimoqda...", "thinking");
      const buf = await blob.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      try {
        const d = await apiPost("/api/speaking/transcribe", { audio_base64: btoa(bin), mime_type: mimeType, deepgram_key: getConfig().deepgram_key, multilingual: true });
        if (d.transcript) sendCoachMessage(d.transcript);
        else if (state.coachLiveCall) startCoachListening();
        else setCoachStage("Tayyor", "Ovoz eshitilmadi, qayta urinib ko‘ring.", "idle");
      } catch (err) {
        setCoachStage("Xato", err.message, "idle");
      }
    };
    stopBtn.onclick = stopRecording;
    state.coachRecorder.start();
  } catch (err) {
    setCoachStage("Xato", "Mikrofonga ruxsat berilmadi", "idle");
  }
}

document.getElementById("coach-live-call-btn").onclick = () => {
  const btn = document.getElementById("coach-live-call-btn");
  state.coachLiveCall = !state.coachLiveCall;
  if (state.coachLiveCall) {
    btn.textContent = "⏹️ Suhbatni tugatish";
    btn.className = "px-4 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-sm font-semibold shadow-lg transition";
    startCoachListening();
  } else {
    btn.textContent = "📞 Jonli Suhbat";
    btn.className = "px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-sm font-semibold shadow-lg shadow-emerald-600/20 transition";
    stopVisualizer();
    if (state.coachRecorder && state.coachRecorder.state !== "inactive") state.coachRecorder.stop();
    if (state.coachAudio) { state.coachAudio.pause(); state.coachAudio = null; }
    speechSynthesis.cancel();
    setCoachStage("Tayyor", "Jonli suhbat to‘xtatildi.", "idle");
  }
};

document.getElementById("coach-send-btn").onclick = () => sendCoachMessage(document.getElementById("coach-input").value);
document.getElementById("coach-input").onkeydown = (e) => {
  if (e.key === "Enter") sendCoachMessage(e.target.value);
};
document.getElementById("coach-clear-btn").onclick = () => {
  state.coachSessionId = null;
  state.coachHistory = [];
  document.getElementById("coach-chat-feed").innerHTML = `
    <div class="bg-slate-950 border border-slate-800 rounded-xl p-3.5 max-w-[85%]">
      <p class="text-slate-200">Yangi suhbat! O‘zbekcha yoki inglizcha bemalol gapiring.</p>
    </div>`;
  setCoachStage("Tayyor", "Yangi suhbat boshlandi.", "idle");
  loadCoachSessions();
};
document.getElementById("coach-mic-btn").onclick = startCoachListening;

// --- Student Auth & Status ---
async function refreshStatus() {
  try {
    const headers = state.authToken ? { Authorization: `Bearer ${state.authToken}` } : {};
    const res = await fetch("/api/status", { headers });
    state.serverStatus = await res.json();
    updateProviderBadge();
  } catch {}
}

function updateAuthUI() {
  const btn = document.getElementById("open-auth-btn");
  const loggedInBox = document.getElementById("auth-logged-in");
  const formsBox = document.getElementById("auth-forms");
  if (state.user) {
    btn.textContent = `👤 ${state.user.name.split(" ")[0]}`;
    loggedInBox.classList.remove("hidden");
    formsBox.classList.add("hidden");
    document.getElementById("auth-user-name").textContent = state.user.name;
    document.getElementById("auth-user-email").textContent = state.user.email;
    document.getElementById("auth-user-target").textContent = state.user.target_band;
  } else {
    btn.textContent = "👤 Kirish";
    loggedInBox.classList.add("hidden");
    formsBox.classList.remove("hidden");
  }
}

const authModal = document.getElementById("auth-modal");
document.getElementById("open-auth-btn").onclick = () => authModal.classList.remove("hidden");
document.getElementById("close-auth-btn").onclick = () => authModal.classList.add("hidden");

document.getElementById("auth-tab-login").onclick = () => {
  state.authMode = "login";
  document.getElementById("auth-tab-login").className = "flex-1 py-1.5 rounded-lg bg-indigo-600 text-white font-medium text-xs";
  document.getElementById("auth-tab-register").className = "flex-1 py-1.5 rounded-lg text-slate-400 font-medium text-xs";
  document.getElementById("auth-name-wrap").classList.add("hidden");
  document.getElementById("auth-submit-btn").textContent = "Kirish";
};

document.getElementById("auth-tab-register").onclick = () => {
  state.authMode = "register";
  document.getElementById("auth-tab-register").className = "flex-1 py-1.5 rounded-lg bg-indigo-600 text-white font-medium text-xs";
  document.getElementById("auth-tab-login").className = "flex-1 py-1.5 rounded-lg text-slate-400 font-medium text-xs";
  document.getElementById("auth-name-wrap").classList.remove("hidden");
  document.getElementById("auth-submit-btn").textContent = "Ro‘yxatdan o‘tish";
};

document.getElementById("auth-submit-btn").onclick = async () => {
  const errEl = document.getElementById("auth-error");
  errEl.textContent = "";
  const email = document.getElementById("auth-email").value.trim();
  const password = document.getElementById("auth-password").value;
  try {
    let data;
    if (state.authMode === "register") {
      const name = document.getElementById("auth-name").value.trim();
      const target_band = Number(document.getElementById("auth-target").value || 7.5);
      data = await apiPost("/api/auth/register", { name, email, password, target_band });
    } else {
      data = await apiPost("/api/auth/login", { email, password });
    }
    state.authToken = data.token;
    state.user = data.user;
    localStorage.setItem("ielts_auth_token", data.token);
    updateAuthUI();
    authModal.classList.add("hidden");
    const att = await fetch("/api/attempts", { headers: { Authorization: `Bearer ${state.authToken}` } }).then((r) => r.json());
    if (att.attempts) {
      state.history = att.attempts;
      renderDashboard();
    }
    refreshStatus();
  } catch (e) {
    errEl.textContent = e.message;
  }
};

document.getElementById("logout-btn").onclick = () => {
  state.authToken = "";
  state.user = null;
  localStorage.removeItem("ielts_auth_token");
  updateAuthUI();
  authModal.classList.add("hidden");
  refreshStatus();
};

// --- Vocabulary (B1/B2 -> C1) ---
state.vocabFavs = new Set(JSON.parse(localStorage.getItem("ielts_vocab_favs") || "[]"));

function toggleVocabFav(word) {
  if (state.vocabFavs.has(word)) state.vocabFavs.delete(word);
  else state.vocabFavs.add(word);
  localStorage.setItem("ielts_vocab_favs", JSON.stringify([...state.vocabFavs]));
  renderVocab();
}

function renderVocab() {
  const list = state.bank?.vocab || [];
  const q = (document.getElementById("vocab-search-input").value || "").trim().toLowerCase();
  const topic = document.getElementById("vocab-topic-filter").value;
  const filtered = list.filter((item) => {
    const matchTopic = !topic ? true : topic === "__fav__" ? state.vocabFavs.has(item.word) : item.topic === topic;
    const matchQ =
      !q ||
      item.word.toLowerCase().includes(q) ||
      item.uz.toLowerCase().includes(q) ||
      item.c1.some((c) => c.toLowerCase().includes(q));
    return matchTopic && matchQ;
  });
  const grid = document.getElementById("vocab-grid");
  if (!filtered.length) {
    grid.innerHTML = `<div class="col-span-full text-sm text-slate-400">Mos so‘z topilmadi. Yuqoridagi <b>C1 Sinonim topish</b> tugmasini bosing.</div>`;
    return;
  }
  grid.innerHTML = filtered
    .map(
      (v) => {
        const isFav = state.vocabFavs.has(v.word);
        return `
      <div class="rounded-2xl bg-[#172033] border border-[rgba(148,163,184,0.12)] p-4 space-y-2.5 flex flex-col justify-between">
        <div>
          <div class="flex items-center justify-between gap-2">
            <span class="text-base font-bold text-slate-50">${escapeHtml(v.word)}</span>
            <div class="flex items-center gap-1.5">
              <span class="text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">${escapeHtml(v.level)} • ${escapeHtml(v.topic)}</span>
              <button onclick="toggleVocabFav('${escapeHtml(v.word).replace(/'/g, "\\'")}')" title="Saqlash" class="text-sm ${isFav ? "text-amber-400" : "text-slate-500 hover:text-amber-300"}">${isFav ? "★" : "☆"}</button>
            </div>
          </div>
          <div class="text-xs text-slate-400 mt-0.5">${escapeHtml(v.uz)}</div>
          <div class="flex flex-wrap gap-1.5 mt-2.5">
            ${v.c1.map((c) => `<span class="text-xs px-2.5 py-1 rounded-lg bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 font-medium">${escapeHtml(c)}</span>`).join("")}
          </div>
        </div>
        <p class="text-xs text-slate-300 bg-[#0B1120] border border-[rgba(148,163,184,0.12)] rounded-xl p-2.5 italic">"${escapeHtml(v.example)}"</p>
      </div>`;
      }
    )
    .join("");
}

document.getElementById("vocab-search-input").oninput = renderVocab;
document.getElementById("vocab-topic-filter").onchange = renderVocab;
document.getElementById("vocab-ai-btn").onclick = async () => {
  const word = document.getElementById("vocab-search-input").value.trim();
  if (!word) return alert("Avval B1/B2 so‘z yoki iborani yozing.");
  const box = document.getElementById("vocab-ai-result");
  box.classList.remove("hidden");
  box.innerHTML = `<span class="text-cyan-300 animate-pulse">C1 sinonimlar qidirilmoqda...</span>`;
  try {
    const res = await apiPost("/api/vocab/upgrade", { word, feedback_lang: getFeedbackLang(), config: getConfig() });
    box.innerHTML = `
      <div class="space-y-2">
        <div class="flex items-center justify-between">
          <strong class="text-base text-white">${escapeHtml(res.word || word)} → C1 Synonyms</strong>
          <span class="text-xs text-slate-300">${escapeHtml(res.uz || "")}</span>
        </div>
        <div class="flex flex-wrap gap-1.5">
          ${(res.c1 || []).map((c) => `<span class="text-xs px-2.5 py-1 rounded-lg bg-cyan-500/20 text-cyan-200 border border-cyan-500/40 font-semibold">${escapeHtml(c)}</span>`).join("")}
        </div>
        <p class="text-xs text-slate-200 italic">"${escapeHtml(res.example || "")}"</p>
        ${res.tip ? `<div class="text-xs text-amber-300">💡 ${escapeHtml(res.tip)}</div>` : ""}
      </div>`;
  } catch (e) {
    box.innerHTML = `<span class="text-rose-400">❌ ${escapeHtml(e.message)}</span>`;
  }
};

// --- Daily Streak & Personalized Study Plan ---
state.studyPlan = JSON.parse(localStorage.getItem("ielts_study_plan") || "null");

function getLocalDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function recordStreakDay() {
  const days = JSON.parse(localStorage.getItem("ielts_streak_days") || "[]");
  const today = getLocalDateKey();
  if (!days.includes(today)) {
    days.push(today);
    localStorage.setItem("ielts_streak_days", JSON.stringify(days.slice(-90)));
  }
  renderStreak();
}

function renderStreak() {
  const days = JSON.parse(localStorage.getItem("ielts_streak_days") || "[]");
  const daySet = new Set(days);
  const today = new Date();
  let current = 0;
  for (let i = 0; i < 90; i++) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = getLocalDateKey(d);
    if (daySet.has(key)) current++;
    else if (i === 0) continue; // today not active yet, check yesterday
    else break;
  }
  let longest = current;
  let run = 0;
  const sorted = [...daySet].sort();
  for (let i = 0; i < sorted.length; i++) {
    if (i === 0) { run = 1; }
    else {
      const prev = new Date(sorted[i - 1]);
      const cur = new Date(sorted[i]);
      const diff = Math.round((cur - prev) / 86400000);
      run = diff === 1 ? run + 1 : 1;
    }
    if (run > longest) longest = run;
  }
  const countEl = document.getElementById("dash-streak-count");
  const longEl = document.getElementById("dash-longest-streak");
  const daysEl = document.getElementById("dash-streak-days");
  if (countEl) countEl.textContent = current;
  if (longEl) longEl.textContent = longest;
  if (daysEl) {
    const labels = ["Ya", "Du", "Se", "Ch", "Pa", "Ju", "Sh"];
    let html = "";
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i);
      const key = getLocalDateKey(d);
      const active = daySet.has(key);
      html += `
        <div class="flex flex-col items-center gap-1 py-1.5 rounded-lg border ${active ? "bg-amber-500/20 border-amber-500/40 text-amber-300" : "bg-zinc-950 border-white/[0.06] text-zinc-500"}">
          <span class="text-[10px] font-medium">${labels[d.getDay()]}</span>
          <span class="w-2 h-2 rounded-full ${active ? "bg-amber-400" : "bg-zinc-800"}"></span>
        </div>`;
    }
    daysEl.innerHTML = html;
  }
}

function renderStudyPlan() {
  const sumEl = document.getElementById("dash-plan-summary");
  const nextEl = document.getElementById("dash-plan-next");
  const goBtn = document.getElementById("dash-plan-go-btn");
  if (!sumEl) return;
  const p = state.studyPlan;
  if (!p) {
    sumEl.innerHTML = `<p class="text-zinc-400">Hali shaxsiy reja tuzilmagan. Darajangizga mos metodni tanlang.</p>`;
    nextEl.textContent = "Tavsiya: Reja tuzing";
    goBtn.onclick = () => document.getElementById("onboarding-modal").classList.remove("hidden");
    return;
  }
  const styleNames = { strict: "Qattiqqo‘l ustoz", balanced: "Muvozanatli", friendly: "Do‘stona" };
  sumEl.innerHTML = `
    <div class="flex justify-between"><span class="text-zinc-400">Daraja → Maqsad:</span> <strong class="text-white">${escapeHtml(p.level)} → ${escapeHtml(p.target_band)}</strong></div>
    <div class="flex justify-between"><span class="text-zinc-400">Asosiy yo‘nalish:</span> <strong class="text-zinc-200">${escapeHtml(p.focus)}</strong></div>
    <div class="flex justify-between"><span class="text-zinc-400">Metod / Vaqt:</span> <strong class="text-indigo-300">${styleNames[p.style] || p.style} • ${p.minutes} daq/kun</strong></div>
  `;
  let targetTab = "coach";
  if (p.focus.includes("Writing")) targetTab = "writing";
  else if (p.focus.includes("Reading")) targetTab = "reading";
  else if (p.focus.includes("Speaking")) targetTab = "speaking";
  nextEl.textContent = `Tavsiya: ${p.minutes} daqiqalik mashq`;
  goBtn.onclick = () => switchTab(targetTab);
}

const onbModal = document.getElementById("onboarding-modal");
document.getElementById("edit-plan-btn").onclick = () => {
  if (state.studyPlan) {
    document.getElementById("plan-level").value = state.studyPlan.level || "B2 (6.0–6.5)";
    document.getElementById("plan-target").value = state.studyPlan.target_band || "7.5";
    document.getElementById("plan-focus").value = state.studyPlan.focus || "Barcha 4 bo‘lim (To‘liq tayyorgarlik)";
    document.getElementById("plan-style").value = state.studyPlan.style || "balanced";
    document.getElementById("plan-minutes").value = state.studyPlan.minutes || "30";
  }
  onbModal.classList.remove("hidden");
};
document.getElementById("skip-plan-btn").onclick = () => {
  if (!state.studyPlan) {
    state.studyPlan = { level: "B2 (6.0–6.5)", target_band: "7.5", focus: "Barcha 4 bo‘lim (To‘liq tayyorgarlik)", style: "balanced", minutes: "30" };
    localStorage.setItem("ielts_study_plan", JSON.stringify(state.studyPlan));
    renderStudyPlan();
  }
  onbModal.classList.add("hidden");
};
document.getElementById("save-plan-btn").onclick = () => {
  state.studyPlan = {
    level: document.getElementById("plan-level").value,
    target_band: document.getElementById("plan-target").value,
    focus: document.getElementById("plan-focus").value,
    style: document.getElementById("plan-style").value,
    minutes: document.getElementById("plan-minutes").value,
  };
  localStorage.setItem("ielts_study_plan", JSON.stringify(state.studyPlan));
  renderStudyPlan();
  onbModal.classList.add("hidden");
};

// --- Peer-to-Peer Student Chat ---
state.activePeerId = null;

async function loadPeers() {
  const listEl = document.getElementById("peers-list");
  if (!listEl) return;
  try {
    const headers = state.authToken ? { Authorization: `Bearer ${state.authToken}` } : {};
    const d = await fetch("/api/peers", { headers }).then((r) => r.json());
    if (d.need_login) {
      listEl.innerHTML = `<div class="text-zinc-400 p-2">O‘quvchilar bilan yozishish uchun avval chap pastdagi <b>Kirish</b> tugmasi orqali akkauntga kiring.</div>`;
      return;
    }
    if (!d.peers || !d.peers.length) {
      listEl.innerHTML = `<div class="text-zinc-400 p-2">Hozircha boshqa ro‘yxatdan o‘tgan o‘quvchilar yo‘q.</div>`;
      return;
    }
    listEl.innerHTML = d.peers
      .map(
        (p) => `
        <button onclick="openPeerChat(${p.id}, '${escapeHtml(p.name).replace(/'/g, "\\'")}')" class="w-full text-left px-3 py-2.5 rounded-xl border ${state.activePeerId === p.id ? "bg-indigo-600/20 border-indigo-500/40 text-white" : "bg-zinc-950 border-white/[0.06] text-zinc-300 hover:bg-zinc-800"} flex items-center justify-between">
          <span class="font-medium truncate">${escapeHtml(p.name)}</span>
          <span class="text-[11px] text-zinc-400 shrink-0 ml-2">${escapeHtml(p.level)} • ${p.target_band}</span>
        </button>`
      )
      .join("");
  } catch {}
}

async function openPeerChat(peerId, peerName) {
  state.activePeerId = peerId;
  document.getElementById("peer-chat-header").textContent = peerName;
  loadPeers();
  await refreshPeerMessages();
}

async function refreshPeerMessages() {
  if (!state.activePeerId || !state.authToken) return;
  const feed = document.getElementById("peer-chat-feed");
  try {
    const d = await fetch(`/api/peers/chat/${state.activePeerId}`, {
      headers: { Authorization: `Bearer ${state.authToken}` },
    }).then((r) => r.json());
    const msgs = d.messages || [];
    if (!msgs.length) {
      feed.innerHTML = `<div class="text-xs text-zinc-500">Hali xabarlar yo‘q. Birinchi bo‘lib salom yozing!</div>`;
      return;
    }
    feed.innerHTML = msgs
      .map((m) => {
        const mine = m.sender_id === d.my_id;
        return `<div class="flex ${mine ? "justify-end" : "justify-start"}">
          <div class="${mine ? "bg-indigo-600/30 border-indigo-500/40 text-white" : "bg-zinc-950 border-white/[0.08] text-zinc-200"} border rounded-xl px-3.5 py-2 max-w-[78%] text-sm">
            <div>${escapeHtml(m.message)}</div>
            <div class="text-[10px] text-zinc-500 mt-1 text-right">${escapeHtml((m.created_at || "").slice(11, 16))}</div>
          </div>
        </div>`;
      })
      .join("");
    feed.scrollTop = feed.scrollHeight;
  } catch {}
}

async function sendPeerMsg() {
  const inp = document.getElementById("peer-chat-input");
  const msg = inp.value.trim();
  if (!msg || !state.activePeerId) return;
  if (!state.authToken) return alert("Avval tizimga kiring.");
  inp.value = "";
  await apiPost(`/api/peers/chat/${state.activePeerId}`, { message: msg });
  await refreshPeerMessages();
}

document.getElementById("peer-chat-send-btn")?.addEventListener("click", sendPeerMsg);
document.getElementById("peer-chat-input")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sendPeerMsg();
});

// --- Init ---
(async function init() {
  if (state.authToken) {
    try {
      const me = await fetch("/api/auth/me", { headers: { Authorization: `Bearer ${state.authToken}` } });
      if (me.ok) {
        const d = await me.json();
        state.user = d.user;
        const att = await fetch("/api/attempts", { headers: { Authorization: `Bearer ${state.authToken}` } }).then((r) => r.json());
        if (att.attempts) state.history = att.attempts;
      } else {
        state.authToken = "";
        localStorage.removeItem("ielts_auth_token");
      }
    } catch {}
  }
  updateAuthUI();
  await refreshStatus();
  renderDashboard();
  renderStreak();
  renderStudyPlan();
  if (!localStorage.getItem("ielts_study_plan")) {
    document.getElementById("onboarding-modal").classList.remove("hidden");
  }
  const res = await fetch("/api/bank");
  state.bank = await res.json();
  loadSpeakingQuestion();
  loadWritingPrompts();
  if (state.bank.reading[0]) renderReading(state.bank.reading[0]);
  if (state.bank.listening[0]) renderListening(state.bank.listening[0]);
  renderVocab();
  loadCoachSessions();
})();
