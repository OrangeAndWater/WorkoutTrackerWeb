/* Workout Tracker PWA — all data stays in this browser (IndexedDB). */
"use strict";

/* ---------- tiny IndexedDB key-value store ---------- */
function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("workout-tracker", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbGet(key) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const req = db.transaction("kv").objectStore("kv").get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbSet(key, value) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------- state ---------- */
const state = {
  plans: [],    // {id, name, exercises: [name]}
  sessions: [], // {id, date "yyyy-mm-dd", time "HH:MM", name, durationMin, exercises: [{name, sets: [{weight, reps}]}]}
  active: null, // {planName, startedAt(ms), exercises: [{name, sets: [{weight:"", reps:""}]}]}
};
let currentTab = "workout";
let editingPlanId = null;    // null = list, 0 = new, other = edit
let calMonth = null;         // {y, m} shown month
let selectedDate = null;     // "yyyy-mm-dd"
let statsExercise = "";
let timerInterval = null;
let saveTimeout = null;

function save() {
  clearTimeout(saveTimeout);
  saveTimeout = setTimeout(() => {
    idbSet("state", { plans: state.plans, sessions: state.sessions, active: state.active })
      .catch(err => console.error("save failed", err));
  }, 250);
}

/* ---------- utils ---------- */
const $ = sel => document.querySelector(sel);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const pad2 = n => String(n).padStart(2, "0");
const dateStr = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const timeStr = d => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
const parseDate = s => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const fmtWeight = w => (w % 1 === 0 ? String(w) : String(Math.round(w * 100) / 100));
const sessionSort = (a, b) => (b.date + (b.time || "")).localeCompare(a.date + (a.time || ""));
const fmtLongDate = s => parseDate(s).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

function allExerciseNames() {
  const seen = new Map(); // lowercase -> display
  for (const s of state.sessions) for (const e of s.exercises) {
    if (!seen.has(e.name.toLowerCase())) seen.set(e.name.toLowerCase(), e.name);
  }
  for (const p of state.plans) for (const n of p.exercises) {
    if (!seen.has(n.toLowerCase())) seen.set(n.toLowerCase(), n);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

function refreshDatalist() {
  $("#exercise-names").innerHTML = allExerciseNames()
    .map(n => `<option value="${esc(n)}">`).join("");
}

/** Sets from the most recent session containing this exercise (for defaults). */
function lastSetsFor(name) {
  const sorted = [...state.sessions].sort(sessionSort);
  for (const s of sorted) {
    const ex = s.exercises.find(e => e.name.toLowerCase() === name.toLowerCase());
    if (ex && ex.sets.length) return ex.sets;
  }
  return null;
}

function toast(msg) {
  const el = document.createElement("div");
  el.textContent = msg;
  el.style.cssText = "position:fixed;left:50%;transform:translateX(-50%);bottom:calc(100px + env(safe-area-inset-bottom));background:#2A313C;color:#E7EAEF;padding:10px 18px;border-radius:20px;font-size:14px;z-index:20;max-width:85%;text-align:center";
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2600);
}

function modal(html) {
  $("#modal-root").innerHTML = `<div class="modal">${html}</div>`;
  $("#modal-root").onclick = e => { if (e.target === $("#modal-root")) closeModal(); };
}
function closeModal() { $("#modal-root").innerHTML = ""; }

/* ---------- router ---------- */
function switchTab(tab) {
  currentTab = tab;
  editingPlanId = null;
  document.querySelectorAll("#tabbar button").forEach(b =>
    b.classList.toggle("active", b.dataset.tab === tab));
  render();
}

function render() {
  clearInterval(timerInterval);
  refreshDatalist();
  if (currentTab === "workout") renderWorkout();
  else if (currentTab === "plans") editingPlanId === null ? renderPlans() : renderPlanEdit();
  else if (currentTab === "history") renderHistory();
  else renderStats();
}

/* ---------- workout tab ---------- */
function renderWorkout() {
  if (state.active) return renderActiveWorkout();
  const today = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  let html = `<h1>Start workout</h1><div class="subtitle">${esc(today)}</div>`;
  if (!state.plans.length) {
    html += `<div class="empty">No plans yet.\nCreate your first plan in the Plans tab.</div>`;
  }
  for (const p of state.plans) {
    html += `<div class="card tappable" data-start="${p.id}">
      <h3>${esc(p.name)}</h3>
      ${p.exercises.length ? `<div class="preview">${esc(p.exercises.join("  ·  "))}</div>` : ""}
    </div>`;
  }
  $("#view").innerHTML = html;
  document.querySelectorAll("[data-start]").forEach(el =>
    el.onclick = () => startWorkout(el.dataset.start));
}

function startWorkout(planId) {
  const plan = state.plans.find(p => p.id === planId);
  if (!plan || state.active) return;
  state.active = {
    planName: plan.name,
    startedAt: Date.now(),
    exercises: plan.exercises.map(name => {
      const last = lastSetsFor(name);
      return {
        name,
        sets: last ? last.map(s => ({ weight: fmtWeight(s.weight), reps: String(s.reps) }))
                   : [{ weight: "", reps: "" }],
      };
    }),
  };
  save();
  render();
}

function renderActiveWorkout() {
  const a = state.active;
  const today = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  let html = `<div class="row">
      <div class="grow">
        <h1>${esc(a.planName)}</h1>
        <div class="subtitle">${esc(today)}</div>
        <div class="timer"><svg viewBox="0 0 24 24"><path d="M15 1H9v2h6V1zm-4 13h2V8h-2v6zm8.03-6.61 1.42-1.42c-.43-.51-.9-.99-1.41-1.41l-1.42 1.42A8.962 8.962 0 0 0 12 4a9 9 0 1 0 9 9c0-2.12-.74-4.07-1.97-5.61zM12 20a7 7 0 1 1 0-14 7 7 0 0 1 0 14z"/></svg><span id="elapsed"></span></div>
      </div>
      <button class="btn-text danger" id="discard">Discard</button>
    </div>`;
  a.exercises.forEach((ex, ei) => {
    html += `<div class="card"><h3>${esc(ex.name)}</h3>
      <div class="set-head"><span class="idx">SET</span><span class="col">WEIGHT (KG)</span><span class="col">REPS</span><span class="sp"></span></div>`;
    ex.sets.forEach((set, si) => {
      html += `<div class="set-row">
        <span class="idx">${si + 1}</span>
        <input type="text" inputmode="decimal" value="${esc(set.weight)}" data-w="${ei}:${si}">
        <input type="text" inputmode="numeric" value="${esc(set.reps)}" data-r="${ei}:${si}">
        <button class="remove-set" data-rm="${ei}:${si}"><svg viewBox="0 0 24 24"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg></button>
      </div>`;
    });
    html += `<button class="btn-text" data-add="${ei}">+ Add set</button></div>`;
  });
  html += `<button class="btn-primary" id="finish">Finish workout</button>`;
  $("#view").innerHTML = html;

  const tick = () => {
    const sec = Math.max(0, Math.floor((Date.now() - a.startedAt) / 1000));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    $("#elapsed").textContent = h ? `${h}:${pad2(m)}:${pad2(s)}` : `${m}:${pad2(s)}`;
  };
  tick();
  timerInterval = setInterval(tick, 1000);

  // inputs mutate state without re-render (keeps focus)
  document.querySelectorAll("[data-w]").forEach(el => el.oninput = () => {
    const [ei, si] = el.dataset.w.split(":").map(Number);
    a.exercises[ei].sets[si].weight = el.value; save();
  });
  document.querySelectorAll("[data-r]").forEach(el => el.oninput = () => {
    const [ei, si] = el.dataset.r.split(":").map(Number);
    a.exercises[ei].sets[si].reps = el.value; save();
  });
  document.querySelectorAll("[data-rm]").forEach(el => el.onclick = () => {
    const [ei, si] = el.dataset.rm.split(":").map(Number);
    a.exercises[ei].sets.splice(si, 1); save(); render();
  });
  document.querySelectorAll("[data-add]").forEach(el => el.onclick = () => {
    const ei = Number(el.dataset.add);
    const sets = a.exercises[ei].sets;
    sets.push(sets.length ? { ...sets[sets.length - 1] } : { weight: "", reps: "" });
    save(); render();
  });
  $("#discard").onclick = () => {
    if (confirm("Discard this workout? Nothing will be saved.")) {
      state.active = null; save(); render();
    }
  };
  $("#finish").onclick = finishWorkout;
}

function finishWorkout() {
  const a = state.active;
  const started = new Date(a.startedAt);
  const exercises = a.exercises.map(ex => ({
    name: ex.name,
    sets: ex.sets.map(s => ({
      weight: parseFloat(String(s.weight).replace(",", ".")) || 0,
      reps: parseInt(s.reps) || 0,
    })).filter(s => s.weight > 0 || s.reps > 0),
  })).filter(ex => ex.sets.length);
  state.sessions.push({
    id: uid(),
    date: dateStr(started),
    time: timeStr(started),
    name: a.planName,
    durationMin: Math.round((Date.now() - a.startedAt) / 60000),
    exercises,
  });
  state.sessions.sort(sessionSort);
  state.active = null;
  save();
  toast("Workout saved");
  render();
}

/* ---------- plans tab ---------- */
function renderPlans() {
  let html = `<h1>Plans</h1>`;
  if (!state.plans.length) {
    html += `<div class="empty">No plans yet.\nTap + to create your first workout plan.</div>`;
  }
  for (const p of state.plans) {
    html += `<div class="card tappable" data-edit="${p.id}">
      <div class="row">
        <div class="grow">
          <h3>${esc(p.name)}</h3>
          ${p.exercises.length ? `<div class="preview">${esc(p.exercises.join("  ·  "))}</div>` : ""}
        </div>
        <button class="icon-btn" data-del="${p.id}"><svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5-1-1h-5l-1 1H5v2h14V4h-3.5z"/></svg></button>
      </div>
    </div>`;
  }
  html += `<button class="fab" id="new-plan"><svg viewBox="0 0 24 24"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg></button>`;
  $("#view").innerHTML = html;

  document.querySelectorAll("[data-edit]").forEach(el => el.onclick = () => {
    editingPlanId = el.dataset.edit; render();
  });
  document.querySelectorAll("[data-del]").forEach(el => el.onclick = e => {
    e.stopPropagation();
    const p = state.plans.find(x => x.id === el.dataset.del);
    if (confirm(`Delete "${p.name}"? Workouts you already logged are kept.`)) {
      state.plans = state.plans.filter(x => x.id !== el.dataset.del);
      save(); render();
    }
  });
  $("#new-plan").onclick = () => { editingPlanId = 0; render(); };
}

function renderPlanEdit() {
  const existing = editingPlanId === 0 ? null : state.plans.find(p => p.id === editingPlanId);
  const draft = {
    name: existing ? existing.name : "",
    exercises: existing ? [...existing.exercises] : [""],
  };

  const draw = () => {
    let html = `<div class="row">
        <button class="icon-btn" id="back"><svg viewBox="0 0 24 24"><path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/></svg></button>
        <h1 class="grow">${existing ? "Edit plan" : "New plan"}</h1>
        <button class="btn-text" id="save-plan">Save</button>
      </div>
      <div style="margin-top:12px"><input type="text" id="plan-name" placeholder="Plan name" value="${esc(draft.name)}"></div>
      <div class="label" style="margin-top:20px">Exercises</div>`;
    draft.exercises.forEach((ex, i) => {
      html += `<div class="row" style="margin-top:8px">
        <input type="text" class="grow" list="exercise-names" placeholder="Exercise name" value="${esc(ex)}" data-ex="${i}">
        <button class="icon-btn" data-rmex="${i}"><svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5-1-1h-5l-1 1H5v2h14V4h-3.5z"/></svg></button>
      </div>`;
    });
    html += `<button class="btn-text" id="add-ex" style="margin-top:8px">+ Add exercise</button>`;
    $("#view").innerHTML = html;

    $("#back").onclick = () => { editingPlanId = null; render(); };
    $("#plan-name").oninput = e => { draft.name = e.target.value; };
    document.querySelectorAll("[data-ex]").forEach(el =>
      el.oninput = () => { draft.exercises[Number(el.dataset.ex)] = el.value; });
    document.querySelectorAll("[data-rmex]").forEach(el => el.onclick = () => {
      draft.exercises.splice(Number(el.dataset.rmex), 1); draw();
    });
    $("#add-ex").onclick = () => { draft.exercises.push(""); draw(); };
    $("#save-plan").onclick = () => {
      const name = draft.name.trim();
      if (!name) { toast("Give the plan a name first"); return; }
      const exercises = draft.exercises.map(x => x.trim()).filter(Boolean);
      if (existing) {
        existing.name = name;
        existing.exercises = exercises;
      } else {
        state.plans.push({ id: uid(), name, exercises });
      }
      state.plans.sort((x, y) => x.name.localeCompare(y.name));
      save();
      editingPlanId = null;
      render();
    };
  };
  draw();
}

/* ---------- history tab ---------- */
const SAMPLE_JSON = `{"sessions": [{
  "date": "2026-05-14",
  "time": "16:30",
  "name": "Push Day",
  "durationMin": 55,
  "exercises": [{
    "name": "Bench Press",
    "sets": [{"weight": 80, "reps": 8}]
  }]
}]}`;

function renderHistory() {
  const now = new Date();
  if (!calMonth) calMonth = { y: now.getFullYear(), m: now.getMonth() };
  if (!selectedDate) selectedDate = dateStr(now);

  const daysWith = new Set(state.sessions.map(s => s.date));
  const first = new Date(calMonth.y, calMonth.m, 1);
  const blanks = (first.getDay() + 6) % 7; // Monday-first
  const dim = new Date(calMonth.y, calMonth.m + 1, 0).getDate();
  const monthLabel = first.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const dows = [...Array(7)].map((_, i) =>
    new Date(2024, 0, i + 1).toLocaleDateString(undefined, { weekday: "short" })); // 2024-01-01 was a Monday
  const todayStr = dateStr(now);

  let html = `<div class="row">
      <h1 class="grow">History</h1>
      <button class="icon-btn" id="export"><svg viewBox="0 0 24 24"><path d="M9 16h6v-6h4l-7-7-7 7h4v6zm-4 2h14v2H5v-2z"/></svg></button>
      <button class="icon-btn" id="import"><svg viewBox="0 0 24 24"><path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/></svg></button>
    </div>
    <div class="card">
      <div class="cal-head">
        <button class="icon-btn" id="prev-m"><svg viewBox="0 0 24 24"><path d="M15.41 7.41 14 6l-6 6 6 6 1.41-1.41L10.83 12z"/></svg></button>
        <span class="month">${esc(monthLabel)}</span>
        <button class="icon-btn" id="next-m"><svg viewBox="0 0 24 24"><path d="M10 6 8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/></svg></button>
      </div>
      <div class="cal-grid">
        ${dows.map(d => `<span class="cal-dow">${esc(d)}</span>`).join("")}
        ${"<span></span>".repeat(blanks)}
        ${[...Array(dim)].map((_, i) => {
          const ds = `${calMonth.y}-${pad2(calMonth.m + 1)}-${pad2(i + 1)}`;
          const cls = ["cal-day", daysWith.has(ds) ? "has" : "", ds === selectedDate ? "sel" : "", ds === todayStr ? "today" : ""].join(" ");
          return `<div class="${cls}" data-day="${ds}"><span>${i + 1}</span><span class="dot"></span></div>`;
        }).join("")}
      </div>
    </div>
    <div style="margin-top:16px;font-weight:600">${esc(fmtLongDate(selectedDate))}</div>`;

  const daySessions = state.sessions.filter(s => s.date === selectedDate).sort(sessionSort);
  if (!daySessions.length) {
    html += `<div class="subtitle" style="margin-top:6px">No workout on this day.</div>`;
  }
  for (const s of daySessions) {
    html += `<div class="card">
      <div class="row">
        <h3 class="grow">${esc(s.name)}</h3>
        <span class="subtitle">${esc(s.time || "")}${s.durationMin ? `  ·  ${s.durationMin} min` : ""}</span>
        <button class="icon-btn" data-dels="${s.id}"><svg viewBox="0 0 24 24"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM8 9h8v10H8V9zm7.5-5-1-1h-5l-1 1H5v2h14V4h-3.5z"/></svg></button>
      </div>
      ${s.exercises.map(e => `<div class="session-ex">
        <div class="name">${esc(e.name)}</div>
        <div class="sets">${e.sets.map(t => `${fmtWeight(t.weight)}kg×${t.reps}`).join("   ")}</div>
      </div>`).join("")}
    </div>`;
  }
  html += `<div class="hint">Tip: your data lives only in this browser — export a backup from time to time.</div>`;
  $("#view").innerHTML = html;

  $("#prev-m").onclick = () => { calMonth.m--; if (calMonth.m < 0) { calMonth.m = 11; calMonth.y--; } render(); };
  $("#next-m").onclick = () => { calMonth.m++; if (calMonth.m > 11) { calMonth.m = 0; calMonth.y++; } render(); };
  document.querySelectorAll("[data-day]").forEach(el =>
    el.onclick = () => { selectedDate = el.dataset.day; render(); });
  document.querySelectorAll("[data-dels]").forEach(el => el.onclick = () => {
    const s = state.sessions.find(x => x.id === el.dataset.dels);
    if (confirm(`Delete this workout? "${s.name}" will be removed from your history.`)) {
      state.sessions = state.sessions.filter(x => x.id !== el.dataset.dels);
      save(); render();
    }
  });
  $("#export").onclick = exportJson;
  $("#import").onclick = showImportDialog;
}

function exportJson() {
  const out = {
    sessions: [...state.sessions].sort(sessionSort).reverse().map(s => {
      const o = { date: s.date, time: s.time, name: s.name };
      if (s.durationMin) o.durationMin = s.durationMin;
      o.exercises = s.exercises;
      return o;
    }),
  };
  const blob = new Blob([JSON.stringify(out, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `workouts-${dateStr(new Date())}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  toast(`Exported ${out.sessions.length} workouts`);
}

function showImportDialog() {
  modal(`<h2>Import history</h2>
    <p>Pick a JSON file with your workout history in this format ("date" is required, "time" and "durationMin" are optional):</p>
    <pre>${esc(SAMPLE_JSON)}</pre>
    <div class="actions">
      <button class="btn-text" id="copy-sample">Copy sample</button>
      <button class="btn-text" id="cancel-import">Cancel</button>
      <button class="btn-text" id="choose-file">Choose file</button>
    </div>`);
  $("#copy-sample").onclick = async () => {
    try { await navigator.clipboard.writeText(SAMPLE_JSON); toast("Sample copied"); }
    catch { toast("Could not copy"); }
  };
  $("#cancel-import").onclick = closeModal;
  $("#choose-file").onclick = () => { closeModal(); $("#import-file").click(); };
}

function importJson(text) {
  let root;
  try { root = JSON.parse(text); } catch { return { error: "Not valid JSON" }; }
  const arr = Array.isArray(root) ? root : (root.sessions || root.workouts || []);
  let imported = 0, skipped = 0;
  for (const s of arr) {
    if (!s || typeof s !== "object") { skipped++; continue; }
    const date = String(s.date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { skipped++; continue; }
    const time = /^\d{1,2}:\d{2}$/.test(String(s.time || "")) ? String(s.time).padStart(5, "0") : "12:00";
    const durationMin = Number(s.durationMin) || (Number(s.durationSec) ? Math.round(Number(s.durationSec) / 60) : 0);
    const exercises = (Array.isArray(s.exercises) ? s.exercises : [])
      .map(e => ({
        name: String((e && e.name) || "").trim(),
        sets: (Array.isArray(e && e.sets) ? e.sets : []).map(t => ({
          weight: Number(t && t.weight) || 0,
          reps: parseInt(t && t.reps) || 0,
        })),
      }))
      .filter(e => e.name);
    state.sessions.push({
      id: uid(), date, time,
      name: String(s.name || "Imported workout"),
      durationMin, exercises,
    });
    imported++;
  }
  state.sessions.sort(sessionSort);
  save();
  return { imported, skipped };
}

/* ---------- stats tab ---------- */
function renderStats() {
  const now = new Date();
  const monthKey = d => d.slice(0, 7);
  const thisMonth = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`;
  const count = state.sessions.length;
  const monthCount = state.sessions.filter(s => monthKey(s.date) === thisMonth).length;
  const totalMin = state.sessions.reduce((a, s) => a + (s.durationMin || 0), 0);
  const volume = state.sessions.reduce((a, s) =>
    a + s.exercises.reduce((b, e) => b + e.sets.reduce((c, t) => c + t.weight * t.reps, 0), 0), 0);
  const fmtTime = totalMin >= 60 ? `${Math.round(totalMin / 60)} h` : `${totalMin} min`;
  const fmtVol = volume >= 100000 ? `${(volume / 1000).toFixed(1)} t` : `${Math.round(volume).toLocaleString()} kg`;

  // last 6 months bars
  const months = [...Array(6)].map((_, i) => {
    const d = new Date(now.getFullYear(), now.getMonth() - 5 + i, 1);
    return { key: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`, label: d.toLocaleDateString(undefined, { month: "short" }) };
  });
  const counts = months.map(m => state.sessions.filter(s => monthKey(s.date) === m.key).length);
  const maxCount = Math.max(1, ...counts);

  let html = `<h1>Statistics</h1>
    <div class="stat-grid">
      <div class="stat-card"><div class="value">${count}</div><div class="name">Workouts</div></div>
      <div class="stat-card"><div class="value">${monthCount}</div><div class="name">This month</div></div>
      <div class="stat-card"><div class="value">${fmtTime}</div><div class="name">Total time</div></div>
      <div class="stat-card"><div class="value">${fmtVol}</div><div class="name">Volume lifted</div></div>
    </div>
    <div class="card">
      <h3>Workouts per month</h3>
      <div class="bars">
        ${months.map((m, i) => `<div class="bar-col">
          <span class="count">${counts[i]}</span>
          <div class="bar ${counts[i] ? "" : "zero"}" style="height:${Math.max(2, 80 * counts[i] / maxCount)}px"></div>
          <span class="mon">${esc(m.label)}</span>
        </div>`).join("")}
      </div>
    </div>
    <div class="label" style="margin-top:20px">Exercise</div>
    <div style="margin-top:8px"><input type="text" id="stats-ex" list="exercise-names" placeholder="Pick an exercise…" value="${esc(statsExercise)}"></div>
    <div id="ex-stats"></div>`;
  $("#view").innerHTML = html;

  $("#stats-ex").oninput = e => { statsExercise = e.target.value; drawExerciseStats(); };
  drawExerciseStats();
}

function drawExerciseStats() {
  const box = $("#ex-stats");
  const match = allExerciseNames().find(n => n.toLowerCase() === statsExercise.trim().toLowerCase());
  if (!match) {
    box.innerHTML = `<div class="subtitle" style="margin-top:12px">Pick an exercise above to see records and progression.</div>`;
    return;
  }
  // collect sets per session, chronological
  const sessions = [...state.sessions].sort(sessionSort).reverse();
  const perSession = []; // {date, sets:[{weight,reps}]}
  for (const s of sessions) {
    const ex = s.exercises.find(e => e.name.toLowerCase() === match.toLowerCase());
    if (ex && ex.sets.length) perSession.push({ date: s.date, sets: ex.sets });
  }
  if (!perSession.length) {
    box.innerHTML = `<div class="subtitle" style="margin-top:12px">No sets logged for this exercise yet.</div>`;
    return;
  }
  const allSets = perSession.flatMap(p => p.sets);
  const repMode = allSets.every(s => s.weight === 0);
  const e1rm = s => (s.reps <= 1 ? s.weight : s.weight * (1 + s.reps / 30));
  const points = perSession.map(p => ({
    date: p.date,
    value: repMode ? Math.max(...p.sets.map(s => s.reps)) : Math.max(...p.sets.map(s => s.weight)),
  }));
  const lastDate = parseDate(perSession[perSession.length - 1].date)
    .toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

  let rows = `<div class="stat-row"><span class="k">Times trained</span><span>${perSession.length}</span></div>`;
  if (repMode) {
    const best = allSets.reduce((a, b) => (b.reps > a.reps ? b : a));
    const total = allSets.reduce((a, b) => a + b.reps, 0);
    rows += `<div class="stat-row"><span class="k">Most reps in a set</span><span>${best.reps}</span></div>
      <div class="stat-row"><span class="k">Total reps</span><span>${total}</span></div>`;
  } else {
    const heaviest = Math.max(...allSets.map(s => s.weight));
    const best = allSets.reduce((a, b) => (e1rm(b) > e1rm(a) ? b : a));
    rows += `<div class="stat-row"><span class="k">Heaviest weight</span><span>${fmtWeight(heaviest)} kg</span></div>
      <div class="stat-row"><span class="k">Best set</span><span>${fmtWeight(best.weight)} kg × ${best.reps}</span></div>
      <div class="stat-row"><span class="k">Est. 1RM</span><span>${fmtWeight(Math.round(e1rm(best) * 10) / 10)} kg</span></div>`;
  }
  rows += `<div class="stat-row"><span class="k">Last trained</span><span>${esc(lastDate)}</span></div>`;

  box.innerHTML = `<div class="card">${rows}
    ${points.length >= 2 ? `
      <div class="label" style="margin-top:16px">${repMode ? "Most reps" : "Heaviest set"} per workout, over time</div>
      <canvas id="chart" height="180" style="margin-top:8px"></canvas>` : ""}
  </div>`;
  if (points.length >= 2) drawChart($("#chart"), points, repMode ? "reps" : "kg");
}

function drawChart(canvas, points, unit) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.parentElement.clientWidth - 32;
  const cssH = 180;
  canvas.style.width = cssW + "px";
  canvas.style.height = cssH + "px";
  canvas.width = cssW * dpr;
  canvas.height = cssH * dpr;
  const ctx = canvas.getContext("2d");
  ctx.scale(dpr, dpr);

  const css = getComputedStyle(document.documentElement);
  const primary = css.getPropertyValue("--primary").trim();
  const grid = css.getPropertyValue("--outline-var").trim();
  const muted = css.getPropertyValue("--muted").trim();
  ctx.font = "10px -apple-system, sans-serif";

  const values = points.map(p => p.value);
  const min = Math.min(...values), max = Math.max(...values);
  const range = max - min || 1;
  const yVals = [...new Set([max, (max + min) / 2, min])];
  const yLabels = yVals.map(v => `${fmtWeight(Math.round(v * 10) / 10)} ${unit}`);
  const leftPad = Math.max(...yLabels.map(l => ctx.measureText(l).width)) + 8;
  const topPad = 6, bottomPad = 18;
  const plotB = cssH - bottomPad, plotH = plotB - topPad;
  const yOf = v => (max === min ? topPad + plotH / 2 : topPad + plotH * (1 - (v - min) / range));

  // gridlines + y labels
  ctx.strokeStyle = grid; ctx.fillStyle = muted; ctx.lineWidth = 1;
  yVals.forEach((v, i) => {
    const y = yOf(v);
    ctx.beginPath(); ctx.moveTo(leftPad, y); ctx.lineTo(cssW, y); ctx.stroke();
    ctx.fillText(yLabels[i], 0, y + 3);
  });
  ctx.beginPath(); ctx.moveTo(leftPad, plotB); ctx.lineTo(cssW, plotB); ctx.stroke();

  // x labels: first / mid / last date
  const fmtMon = d => parseDate(d).toLocaleDateString(undefined, { month: "short", year: "2-digit" });
  const xi = points.length >= 3 ? [0, Math.floor(points.length / 2), points.length - 1] : [0, points.length - 1];
  const xLabels = [...new Set(xi.map(i => fmtMon(points[i].date)))];
  xLabels.forEach((l, i) => {
    const w = ctx.measureText(l).width;
    const x = xLabels.length === 1 || i === 0 ? leftPad
      : i === xLabels.length - 1 ? cssW - w
      : leftPad + (cssW - leftPad) / 2 - w / 2;
    ctx.fillText(l, x, cssH - 5);
  });

  // line + fill
  const stepX = (cssW - leftPad) / (points.length - 1);
  const pts = points.map((p, i) => [leftPad + i * stepX, yOf(p.value)]);
  const grad = ctx.createLinearGradient(0, topPad, 0, plotB);
  grad.addColorStop(0, primary + "40");
  grad.addColorStop(1, primary + "00");
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.lineTo(cssW, plotB); ctx.lineTo(leftPad, plotB); ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = primary; ctx.lineWidth = 2.5; ctx.lineJoin = "round"; ctx.lineCap = "round";
  ctx.stroke();
  if (pts.length <= 60) {
    ctx.fillStyle = primary;
    pts.forEach(([x, y]) => { ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill(); });
  }
}

/* ---------- boot ---------- */
document.querySelectorAll("#tabbar button").forEach(b =>
  b.onclick = () => switchTab(b.dataset.tab));

$("#import-file").onchange = async e => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const result = importJson(await file.text());
  if (result.error) toast(result.error);
  else if (!result.imported) toast("Nothing imported — check the file format");
  else toast(`Imported ${result.imported} workouts${result.skipped ? ` (${result.skipped} skipped)` : ""}`);
  render();
};

(async () => {
  try {
    const saved = await idbGet("state");
    if (saved) {
      state.plans = saved.plans || [];
      state.sessions = (saved.sessions || []).sort(sessionSort);
      state.active = saved.active || null;
    }
  } catch (err) {
    console.error("load failed", err);
  }
  render();
})();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
