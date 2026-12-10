// Shared helpers: DOM, modals, toasts, formatting.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

export function show(el, visible = true) {
  const node = typeof el === "string" ? $(el) : el;
  if (node) node.classList.toggle("hidden", !visible);
}

/* ---------- Modal ---------- */
// modal({ title, subtitle, size: "md"|"lg"|"xl", body, footer, toolbar }) → controller
export function modal({ title, subtitle = "", size = "md", body = "", footer = "", toolbar = "" }) {
  const el = document.createElement("div");
  el.className = "modal";
  el.innerHTML = `
    <div class="modal-box ${size}" role="dialog" aria-modal="true">
      <div class="modal-head">
        <div class="min0"><h2 class="ellipsis m-title"></h2><div class="muted small m-sub">${subtitle}</div></div>
        <button class="icon-btn m-x" aria-label="Close">&times;</button>
      </div>
      ${toolbar ? `<div class="modal-toolbar">${toolbar}</div>` : ""}
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ""}
    </div>`;
  el.querySelector(".m-title").textContent = title;

  let locked = false;
  const closers = [];
  const onKey = e => { if (e.key === "Escape") ctl.close(); };
  const ctl = {
    el,
    body: el.querySelector(".modal-body"),
    $: sel => el.querySelector(sel),
    $$: sel => [...el.querySelectorAll(sel)],
    close(force = false) {
      if (locked && !force) { toast("Please wait until the current task finishes."); return false; }
      if (!el.isConnected) return true;
      el.remove();
      document.removeEventListener("keydown", onKey);
      if (!document.querySelector(".modal")) document.body.classList.remove("no-scroll");
      closers.forEach(fn => fn());
      return true;
    },
    lock(v) { locked = v; el.querySelector(".m-x").disabled = v; },
    onClose(fn) { closers.push(fn); }
  };
  el.addEventListener("mousedown", e => { if (e.target === el) ctl.close(); });
  el.addEventListener("click", e => {
    if (e.target.closest(".m-x") || e.target.closest("[data-close]")) ctl.close();
  });
  document.addEventListener("keydown", onKey);
  document.body.appendChild(el);
  document.body.classList.add("no-scroll");
  return ctl;
}

/* ---------- Toast ---------- */
export function toast(message, type = "info", ms = 4500) {
  let stack = $(".toast-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.className = "toast-stack";
    document.body.appendChild(stack);
  }
  const el = document.createElement("div");
  el.className = `toast toast-${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), ms);
}

/* ---------- Formatting ---------- */
const pad = n => String(n).padStart(2, "0");

export function formatDate(ts) {
  const d = ts?.toDate ? ts.toDate() : ts instanceof Date ? ts : null;
  if (!d) return "—";
  return d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatDay(yyyyMmDd) {
  if (!yyyyMmDd) return "—";
  const [y, m, d] = yyyyMmDd.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const isOverdue = (due, status) => Boolean(due) && status !== "completed" && due < todayStr();

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v < 10 ? 1 : 0)} ${units[i]}`;
}

export function slugify(text, fallback = "Request") {
  const s = String(text || "").normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return s || fallback;
}

export const normSku = s => String(s || "").trim().toUpperCase();

export const initials = name =>
  String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join("");

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement("textarea"), { value: text });
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
}

export function downloadText(filename, text, type = "text/csv") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function runPool(items, concurrency, worker) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  }));
}

export const STATUS_LABEL = { open: "Open", in_progress: "In progress", on_hold: "On hold", completed: "Completed" };
export const badge = (status, title = "") =>
  `<span class="badge badge-${esc(status)}" ${title ? `title="${esc(title)}"` : ""}>${STATUS_LABEL[status] || esc(status)}</span>`;

export const EVENT_LABEL = {
  created: "Raised", started: "Started", partial_delivery: "Partial delivery", on_hold: "On hold",
  resumed: "Resumed", edited: "Edited", completed: "Completed", archived: "Deleted", restored: "Restored"
};

export const ICONS = {
  history: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/></svg>`,
  folder: `<svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`,
  uploadFolder: `<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v5M9.5 13.5 12 11l2.5 2.5"/></svg>`,
  check: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
  pause: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M9 6v12M15 6v12"/></svg>`
};
