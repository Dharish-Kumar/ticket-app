// Activity history of a request (live), with "Resend email" for every entry.
import { db, collection, query, orderBy, onSnapshot } from "./firebase.js";
import { ensureGoogleToken } from "./auth.js";
import { modal, toast, esc, formatDate, EVENT_LABEL } from "./ui.js";
import { notify } from "./email.js";

export function openHistory(req) {
  const m = modal({ title: `History · ${req.name}`, body: `<div class="spinner"></div>` });
  let entries = [];

  const unsub = onSnapshot(
    query(collection(db, "requests", req.id, "history"), orderBy("at", "asc")),
    snap => {
      entries = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
      render();
    },
    err => { m.body.innerHTML = `<p class="error-text">Couldn't load history: ${esc(err.message)}</p>`; }
  );
  m.onClose(unsub);

  function render() {
    if (!entries.length) { m.body.innerHTML = `<p class="muted">No activity yet.</p>`; return; }
    m.body.innerHTML = `<ol class="timeline">${entries.map(h => `
      <li class="ev-${esc(h.event)}">
        <div class="t-head"><span class="t-event">${esc(EVENT_LABEL[h.event] || h.event)}</span><span class="t-msg">${esc(h.message)}</span></div>
        ${h.comment ? `<div class="t-comment">“${esc(h.comment)}”</div>` : ""}
        ${h.after && Object.keys(h.after).length ? `<div class="t-changes">${Object.keys(h.after).map(k =>
          `<div><b>${esc(k)}</b>: <s>${esc(h.before?.[k] ?? "—")}</s> → ${esc(h.after[k] ?? "—")}</div>`).join("")}</div>` : ""}
        ${h.details?.mismatches?.length ? `<div class="t-changes">Count differs: ${esc(h.details.mismatches.join(", "))}</div>` : ""}
        <div class="t-meta">
          ${esc(h.byName)} (${esc(h.byEmail)}) · ${formatDate(h.at)}
          ${h.folderLink ? ` · <a href="${esc(h.folderLink)}" target="_blank" rel="noopener">Open folder</a>` : ""}
          ${h.emailStatus ? ` · <span class="${h.emailStatus === "failed" ? "error-inline" : ""}" title="${esc(h.emailError || "")}">email ${esc(h.emailStatus)}</span>` : ""}
          · <button class="link-btn" data-resend="${esc(h.id)}">Resend email</button>
        </div>
      </li>`).join("")}</ol>`;
  }

  m.body.addEventListener("click", async e => {
    const btn = e.target.closest("[data-resend]");
    if (!btn) return;
    const tokenReady = ensureGoogleToken(); // inside the click
    btn.disabled = true;
    btn.textContent = "Sending…";
    try {
      await tokenReady;
      const result = await notify(req.id, btn.dataset.resend, { force: true });
      toast(result === "sent" ? "Email sent." : "The email couldn't be sent. Hover “email failed” to see why.", result === "sent" ? "success" : "error");
    } catch (err) {
      toast(err.message, "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "Resend email";
    }
  });
}
