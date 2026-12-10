// Requests dashboard: live table, status filters with counts, search, row actions.
import {
  db, collection, doc, getDoc, getDocs, query, where, orderBy, limit, onSnapshot, getCountFromServer
} from "./firebase.js";
import { getUser, ensureGoogleToken } from "./auth.js";
import { PAGE_SIZE } from "./config.js";
import {
  $, $$, esc, show, toast, badge, formatDate, formatDay, isOverdue, normSku, ICONS
} from "./ui.js";
import { startWork, resumeRequest, archiveRequest, restoreRequest } from "./requests.js";
import { emailAfter } from "./email.js";
import { openRequestForm } from "./request-form.js";
import { openUpload } from "./upload.js";
import { openFiles } from "./files.js";
import { openHistory } from "./history.js";
import { openHold } from "./hold.js";
import { openDetails } from "./details.js";

const FILTERS = [["all", "All"], ["open", "Open"], ["in_progress", "In progress"], ["on_hold", "On hold"], ["completed", "Completed"]];
let filter = "all";
let pageLimit = PAGE_SIZE;
let rows = [];
let skuResults = null;
let unsubscribe = null;
let busyId = null;
let bound = false;
let countTimer = 0;

export function initDashboard() {
  bind();
  renderFilters();
  subscribe();
  openFromLink();
}

export function stopDashboard() {
  unsubscribe?.();
  unsubscribe = null;
  rows = [];
}

/* ---------- data ---------- */
function subscribe() {
  unsubscribe?.();
  show("#listLoading", true);
  const cons = [where("archived", "==", filter === "archived")];
  if (!["all", "archived"].includes(filter)) cons.push(where("status", "==", filter));
  unsubscribe = onSnapshot(
    query(collection(db, "requests"), ...cons, orderBy("createdAt", "desc"), limit(pageLimit)),
    snap => {
      rows = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
      show("#loadMoreBtn", snap.size >= pageLimit && !skuResults);
      show("#listLoading", false);
      render();
      clearTimeout(countTimer);
      countTimer = setTimeout(refreshCounts, 400);
    },
    err => {
      show("#listLoading", false);
      toast("Couldn't load requests: " + err.message, "error", 8000);
    }
  );
}

async function refreshCounts() {
  const base = collection(db, "requests");
  try {
    const counts = await Promise.all(FILTERS.map(async ([key]) => {
      const cons = [where("archived", "==", false)];
      if (key !== "all") cons.push(where("status", "==", key));
      return [key, (await getCountFromServer(query(base, ...cons))).data().count];
    }));
    counts.forEach(([key, n]) => { const el = $(`[data-count="${key}"]`); if (el) el.textContent = n; });
  } catch { /* counts are optional */ }
}

async function searchSku() {
  const code = normSku($("#searchInput").value);
  if (!code) { clearSkuSearch(); return; }
  const snap = await getDocs(query(collection(db, "requests"),
    where("archived", "==", false), where("skuCodes", "array-contains", code), limit(50)));
  skuResults = snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
  $("#skuSearchInfo").innerHTML = `${skuResults.length} request(s) contain SKU <strong>${esc(code)}</strong>.`;
  show("#skuSearchBar", true);
  show("#loadMoreBtn", false);
  render();
}

function clearSkuSearch() {
  skuResults = null;
  show("#skuSearchBar", false);
  render();
}

// Email button link: ?request=<id>
async function openFromLink() {
  const id = new URLSearchParams(location.search).get("request");
  if (!id) return;
  history.replaceState(null, "", location.pathname);
  const snap = await getDoc(doc(db, "requests", id));
  if (snap.exists()) openDetails({ id: snap.id, ...snap.data() }, act);
}

/* ---------- UI ---------- */
function renderFilters() {
  const user = getUser();
  const list = user.canRequest ? [...FILTERS, ["archived", "Deleted"]] : FILTERS;
  $("#statusFilters").innerHTML = list.map(([key, label]) => `
    <button class="chip ${filter === key ? "active" : ""}" data-filter="${key}">
      ${label}${key !== "archived" ? ` <span class="chip-count" data-count="${key}">·</span>` : ""}
    </button>`).join("");
}

function bind() {
  if (bound) return;
  bound = true;

  $("#statusFilters").addEventListener("click", e => {
    const chip = e.target.closest("[data-filter]");
    if (!chip) return;
    filter = chip.dataset.filter;
    pageLimit = PAGE_SIZE;
    skuResults = null;
    show("#skuSearchBar", false);
    $$("#statusFilters .chip").forEach(c => c.classList.toggle("active", c === chip));
    subscribe();
  });

  $("#searchInput").addEventListener("input", e => { if (!e.target.value) clearSkuSearch(); else render(); });
  $("#searchInput").addEventListener("keydown", e => { if (e.key === "Enter") searchSku(); });
  $("#clearSkuSearch").addEventListener("click", () => { $("#searchInput").value = ""; clearSkuSearch(); });
  $("#loadMoreBtn").addEventListener("click", () => { pageLimit += PAGE_SIZE; subscribe(); });

  $("#requestBody").addEventListener("click", e => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const r = (skuResults || rows).find(x => x.id === btn.dataset.id);
    if (r) act(btn.dataset.act, r);
  });
}

function visibleRows() {
  if (skuResults) return skuResults;
  const s = $("#searchInput").value.trim().toLowerCase();
  if (!s) return rows;
  return rows.filter(r =>
    [r.name, r.subject, r.instructions, r.createdBy?.email, r.createdBy?.name, r.assignedTo?.email]
      .some(v => String(v || "").toLowerCase().includes(s)) ||
    (r.skuCodes || []).some(c => c.toLowerCase().includes(s)));
}

function render() {
  const user = getUser();
  if (!user) return;
  const list = visibleRows();
  $("#requestBody").innerHTML = list.map(r => rowHtml(r, user)).join("");
  const loading = !$("#listLoading").classList.contains("hidden");
  show("#emptyState", list.length === 0 && !loading);
  $("#emptyText").textContent = user.canRequest ? "Use “Raise request” to add one." : "New requests will appear here.";
}

const firstLine = s => String(s || "").split("\n")[0];

function rowHtml(r, user) {
  const id = esc(r.id);
  const mine = r.assignedTo?.email === user.email;
  const archivedView = filter === "archived";
  const busy = busyId === r.id ? "disabled" : "";
  const b = (act, label, cls = "btn-outline") =>
    `<button class="btn btn-sm ${cls}" data-act="${act}" data-id="${id}" ${busy}>${label}</button>`;

  // Admin: everything. Contributor: edit/delete own requests. Editor: start + upload.
  const owns = r.createdBy?.email === user.email;
  const manage = user.isAdmin || (user.role === "contributor" && owns); // edit, delete, restore
  const pause = user.isAdmin || mine || owns;                           // hold, resume
  const editDelete = manage ? [b("edit", "Edit"), b("delete", "Delete", "btn-danger-ghost")] : [];
  let actions = [];
  if (archivedView) actions = manage ? [b("restore", "Restore")] : [];
  else if (r.status === "open") actions = [...(user.canWork ? [b("start", "Start work", "btn-primary")] : []), ...editDelete];
  else if (r.status === "in_progress") actions = pause ? [b("hold", "Hold")] : [];
  else if (r.status === "on_hold") actions = [...(pause ? [b("resume", "Resume", mine ? "btn-primary" : "btn-outline")] : []), ...editDelete];
  else if (r.status === "completed") actions = manage ? [b("delete", "Delete", "btn-danger-ghost")] : [];
  let actionCell = actions.join("");
  if (!actions.length && r.assignedTo && !mine && r.status !== "completed") {
    actionCell = `<span class="muted small">With ${esc(r.assignedTo.name)}</span>`;
  }
  if (!actions.length && r.status === "completed") {
    actionCell = `<span class="done-text">✓ ${esc(r.output?.lastUploadBy?.name || "Done")}</span>`;
  }

  const canUpload = user.canWork && !archivedView && r.status === "in_progress" && mine;
  const output = [
    r.output ? `<a href="${esc(r.output.folderLink)}" target="_blank" rel="noopener" title="${esc(r.output.folderName)}"></a>
      <button class="link-btn" data-act="files" data-id="${id}">View ${r.output.fileCount} files</button>
      <span class="muted small">${r.skusDelivered || 0} of ${r.skuCount} SKUs</span>` : "",
    canUpload ? b("upload", "Upload", "btn-primary") : ""
  ].join("") || `<span class="muted">—</span>`;

  const files = [
    r.excel ? `<a href="${esc(r.excel.link)}" target="_blank" rel="noopener">Excel sheet</a>` : "",
    r.requestFolder ? `<a href="${esc(r.requestFolder.link)}" target="_blank" rel="noopener">Request files</a>` : ""
  ].join("") || `<span class="muted">—</span>`;

  const prio = r.priority && r.priority !== "normal" ? ` · <span class="prio prio-${esc(r.priority)}">${esc(r.priority)}</span>` : "";

  return `
    <tr>
      <td class="name-cell">
        <button class="link-btn title-btn" data-act="details" data-id="${id}">${esc(r.name)}</button>
        <div class="muted small">${r.skuCount} SKU${r.skuCount === 1 ? "" : "s"} · ${r.imageCount} images${prio}</div>
      </td>
      <td class="clip" title="${esc(r.subject)}">${esc(r.subject)}</td>
      <td class="clip muted" title="${esc(r.instructions)}">
        <button class="link-btn plain" data-act="details" data-id="${id}">${esc(firstLine(r.instructions))}</button>
      </td>
      <td><div>${esc(r.createdBy?.name)}</div><div class="muted small">${esc(r.createdBy?.email)}</div></td>
      <td class="nowrap">${formatDate(r.createdAt)}</td>
      <td class="nowrap ${isOverdue(r.dueDate, r.status) ? "overdue" : ""}">${formatDay(r.dueDate)}</td>
      <td>
        ${badge(r.status, r.status === "on_hold" ? r.holdReason : "")}
        ${r.status === "on_hold" && r.holdReason ? `<div class="muted small clip hold-note" title="${esc(r.holdReason)}">${esc(r.holdReason)}</div>` : ""}
      </td>
      <td class="nowrap"><div class="cell-stack">${files}</div></td>
      <td class="nowrap"><div class="cell-stack">${output}</div></td>
      <td><div class="action-row">${actionCell}</div></td>
      <td class="center"><button class="icon-btn" data-act="history" data-id="${id}" title="History" aria-label="History">${ICONS.history}</button></td>
    </tr>`;
}

/* ---------- actions ---------- */
async function run(r, fn, okMsg) {
  const tokenReady = ensureGoogleToken(); // asked inside the click: used for the email
  tokenReady.catch(() => {});
  busyId = r.id;
  render();
  try {
    const res = await fn();
    toast(okMsg, "success");
    emailAfter(r.id, res?.historyId, tokenReady);
  } catch (err) {
    toast(err.message, "error", 7000);
  } finally {
    busyId = null;
    render();
  }
}

export function act(type, r) {
  const user = getUser();
  switch (type) {
    case "start":
      if (confirm(`Start work on "${r.name}"? It will be assigned to you.`)) {
        run(r, () => startWork(user, r.id), "Started. The request is now In progress.");
      }
      break;
    case "resume":
      run(r, () => resumeRequest(user, r.id), "Resumed. The request is In progress again.");
      break;
    case "delete": {
      const typed = prompt(`Delete "${r.name}"?\n\nIt disappears from the dashboards but stays in history, and Drive files are kept. You can restore it within 30 days.\n\nType DELETE to confirm:`);
      if (typed === null) return;
      if (typed.trim().toUpperCase() !== "DELETE") { toast("Nothing was deleted."); return; }
      run(r, () => archiveRequest(user, r.id), "Request deleted.");
      break;
    }
    case "restore":
      run(r, () => restoreRequest(user, r.id), "Request restored.");
      break;
    case "edit": openRequestForm(r); break;
    case "hold": openHold(r); break;
    case "upload": openUpload(r); break;
    case "files": openFiles(r); break;
    case "history": openHistory(r); break;
    case "details": openDetails(r, act); break;
  }
}