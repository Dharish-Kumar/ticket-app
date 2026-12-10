// Upload output: pick folder → check against SKUs → upload to the Output Shared Drive →
// all SKUs done = Completed, some = On hold (comment required) → email in the thread.
import { db, collection, doc, getDoc, getDocs, query, orderBy } from "./firebase.js";
import { getUser, ensureGoogleToken } from "./auth.js";
import { ALLOWED_EXTENSIONS, DRIVE_OUTPUT_FOLDER_ID, MAX_SKUS_PER_UPLOAD, UPLOAD_CONCURRENCY } from "./config.js";
import { modal, toast, esc, formatBytes, slugify, todayStr, runPool, copyText, ICONS } from "./ui.js";
import { createUniqueFolder, findOrCreateFolder, uploadFile } from "./drive.js";
import { checkFolder } from "./folder-check.js";
import { recordUpload } from "./requests.js";
import { emailAfter } from "./email.js";
import { openFiles } from "./files.js";

const warnLeave = e => { e.preventDefault(); e.returnValue = ""; };
const list = (items, max = 8) =>
  `<ul>${items.slice(0, max).map(x => `<li>${esc(x)}</li>`).join("")}</ul>${items.length > max ? `<div>…and ${items.length - max} more</div>` : ""}`;

export async function openUpload(req) {
  const m = modal({
    title: `Upload output · ${req.name}`,
    subtitle: esc(`${req.skuCount} SKUs · ${req.imageCount} images`),
    body: `<div class="u-body"><div class="spinner"></div></div>
           <input type="file" class="u-input" webkitdirectory directory multiple hidden>`
  });
  const body = m.$(".u-body");
  const input = m.$(".u-input");
  const w = { skus: [], report: null, root: null, folders: new Map(), files: 0, bytes: 0, failed: [], comment: "", token: null };

  const skuSnap = await getDocs(query(collection(db, "requests", req.id, "skus"), orderBy("skuCode")));
  w.skus = skuSnap.docs.map(d => d.data());
  const pending = w.skus.filter(s => s.status !== "delivered");

  const busy = on => {
    m.lock(on);
    on ? window.addEventListener("beforeunload", warnLeave) : window.removeEventListener("beforeunload", warnLeave);
  };
  m.onClose(() => window.removeEventListener("beforeunload", warnLeave));

  /* ---------- step: pick ---------- */
  function pickStep() {
    body.innerHTML = `
      <label class="dropzone u-pick">
        ${ICONS.uploadFolder}
        <strong>Choose output folder</strong>
        <span class="muted small">Folders only. Zip files and single files aren't accepted.</span>
      </label>
      <ul class="rules">
        <li>Inside the folder, make one subfolder per SKU, named with the SKU code, with its images inside.</li>
        <li>Pending now: <strong>${pending.length}</strong> of ${w.skus.length} SKUs. Upload all of them to complete the request, or some of them to deliver part of it (the request goes On hold with your comment).</li>
        <li>Saved in Drive as <code>${esc(req.output?.folderName || `${slugify(req.name)}_${todayStr()}`)}</code></li>
        <li>Keep this tab open until the upload finishes.</li>
      </ul>`;
    body.querySelector(".u-pick").addEventListener("click", () => input.click());
  }

  input.addEventListener("change", () => {
    const files = [...input.files];
    input.value = "";
    if (!files.length) return;
    w.report = checkFolder(files, w.skus, ALLOWED_EXTENSIONS);
    w.comment = "";
    reviewStep();
  });

  /* ---------- step: review ---------- */
  function reviewStep(error = "") {
    const r = w.report;
    const needComment = r.pendingAfter.length > 0 || r.mismatches.length > 0;
    const tooMany = r.groups.length > MAX_SKUS_PER_UPLOAD;
    body.innerHTML = `
      <dl class="summary">
        <dt>Selected folder</dt><dd>${esc(r.rootName)}</dd>
        <dt>SKUs in this upload</dt><dd>${r.groups.length} of ${pending.length} pending</dd>
        <dt>Images</dt><dd>${r.totalFiles} (${formatBytes(r.totalBytes)})</dd>
        <dt>After this upload</dt><dd>${r.pendingAfter.length === 0
          ? `<span class="badge badge-completed">Completed</span>`
          : `<span class="badge badge-on_hold">On hold</span> <span class="muted small">${r.pendingAfter.length} SKU(s) still pending</span>`}</dd>
      </dl>
      ${r.errors.map(e => `<div class="alert alert-error"><strong>${esc(e.title)}</strong>${e.items.length ? list(e.items) : ""}</div>`).join("")}
      ${tooMany ? `<div class="alert alert-error">Upload at most ${MAX_SKUS_PER_UPLOAD} SKUs at a time.</div>` : ""}
      ${r.mismatches.length ? `<div class="alert alert-warn"><strong>Image count differs from the request:</strong>${list(r.mismatches.map(x => `${x.skuCode}: ${x.got} of ${x.expected}`))}</div>` : ""}
      ${r.pendingAfter.length && !r.errors.length ? `<div class="alert alert-info">Not in this upload: ${esc(r.pendingAfter.slice(0, 10).join(", "))}${r.pendingAfter.length > 10 ? ` and ${r.pendingAfter.length - 10} more` : ""}.</div>` : ""}
      ${r.skipped ? `<p class="hint">${r.skipped} system file(s) will be skipped.</p>` : ""}
      ${needComment && !r.errors.length ? `
        <label class="form-label">${r.pendingAfter.length ? "Why is the rest on hold? *" : "Note about the image count *"}
          <textarea class="input u-comment" rows="3" placeholder="${r.pendingAfter.length ? "SKU 8901234567891 is waiting for a reference image" : "2 angles weren't available for this SKU"}">${esc(w.comment)}</textarea>
        </label>` : ""}
      ${error ? `<p class="error-text">${esc(error)}</p>` : ""}
      <div class="modal-actions">
        <button class="btn btn-ghost u-again">Choose another folder</button>
        <button class="btn btn-primary u-start" ${r.errors.length || tooMany ? "disabled" : ""}>
          ${r.errors.length ? "Fix the folder to continue" : `Upload ${r.totalFiles} images`}</button>
      </div>`;
    body.querySelector(".u-again").addEventListener("click", () => input.click());
    body.querySelector(".u-comment")?.addEventListener("input", e => { w.comment = e.target.value; });
    body.querySelector(".u-start").addEventListener("click", () => {
      const tokenReady = ensureGoogleToken(); // inside the click
      tokenReady.catch(() => {});
      w.token = tokenReady;
      if (needComment && w.comment.trim().length < 3) return reviewStep("Add the comment first.");
      run(tokenReady, r.groups.flatMap(g => g.files.map(file => ({ skuCode: g.skuCode, file }))));
    });
  }

  /* ---------- step: progress ---------- */
  function progressStep(title) {
    body.innerHTML = `
      <p class="strong u-title">${esc(title)}</p>
      <div class="progress lg"><div class="progress-bar u-bar" style="width:0%"></div></div>
      <div class="progress-meta"><span class="u-files"></span><span class="u-bytes"></span></div>
      <p class="muted small ellipsis u-now"></p>
      <p class="warn-text small">Don't close or refresh this tab while uploading.</p>`;
    paint([]);
  }
  function paint(active) {
    const r = w.report;
    const pct = r.totalBytes ? Math.min(100, (w.bytes / r.totalBytes) * 100) : 0;
    const bar = body.querySelector(".u-bar");
    if (!bar) return;
    bar.style.width = `${pct.toFixed(1)}%`;
    body.querySelector(".u-files").textContent = `${w.files} / ${r.totalFiles} images`;
    body.querySelector(".u-bytes").textContent = `${formatBytes(w.bytes)} of ${formatBytes(r.totalBytes)}`;
    body.querySelector(".u-now").textContent = active.length ? `Now: ${active.join(", ")}` : "";
  }
  const setTitle = t => { const el = body.querySelector(".u-title"); if (el) el.textContent = t; };

  async function run(tokenReady, jobs) {
    busy(true);
    progressStep("Connecting to Google Drive…");
    try {
      await tokenReady;
      const fresh = (await getDoc(doc(db, "requests", req.id))).data();
      if (fresh?.status !== "in_progress") throw new Error("This request is no longer In progress. Resume it first.");
      if (!w.root) {
        setTitle("Preparing the output folder…");
        w.root = fresh.output?.folderId
          ? { id: fresh.output.folderId, name: fresh.output.folderName, link: fresh.output.folderLink }
          : await createUniqueFolder(`${slugify(req.name)}_${todayStr()}`, DRIVE_OUTPUT_FOLDER_ID);
      }
      for (const code of new Set(jobs.map(j => j.skuCode))) {
        if (!w.folders.has(code)) {
          setTitle(`Preparing folder ${code}…`);
          w.folders.set(code, (await findOrCreateFolder(code, w.root.id)).id);
        }
      }
    } catch (err) {
      return failStep(err.message, []);
    }

    setTitle(`Uploading to “${w.root.name}”`);
    const active = new Set();
    const failed = [];
    let frame = 0;
    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; paint([...active].slice(0, 3)); });
    };
    await runPool(jobs, UPLOAD_CONCURRENCY, async job => {
      const label = `${job.skuCode}/${job.file.name}`;
      active.add(label);
      schedule();
      try {
        await uploadFile(job.file, w.folders.get(job.skuCode));
        w.files++;
        w.bytes += job.file.size;
      } catch (err) {
        failed.push({ ...job, error: err.message });
      } finally {
        active.delete(label);
        schedule();
      }
    });
    if (failed.length) {
      return failStep(`${failed.length} file(s) couldn't be uploaded. The others are safe in Drive. Retry uploads only the failed ones.`, failed);
    }
    await record();
  }

  async function record() {
    busy(true);
    if (!body.querySelector(".u-title")) progressStep("Updating the request…");
    setTitle("Updating the request…");
    try {
      const res = await recordUpload(getUser(), req.id, {
        folder: w.root,
        delivered: w.report.groups.map(g => ({ skuCode: g.skuCode, files: g.files.length, bytes: g.bytes, folderId: w.folders.get(g.skuCode) })),
        comment: w.comment
      });
      busy(false);
      doneStep(res);
      emailAfter(req.id, res.historyId, w.token);
    } catch (err) {
      failStep(`All files are in Drive, but the request couldn't be updated: ${err.message}`, [], true);
    }
  }

  /* ---------- step: done / failed ---------- */
  function doneStep(res) {
    const completed = res.status === "completed";
    toast(completed ? `"${req.name}" is completed.` : `"${req.name}" is on hold. ${res.remaining} SKU(s) pending.`, "success");
    body.innerHTML = `
      <div class="center">
        <div class="result-icon ${completed ? "ok" : "hold"}">${completed ? ICONS.check : ICONS.pause}</div>
        <h3>${completed ? "Request completed" : "Partial delivery saved"}</h3>
        <p class="muted">${w.report.groups.length} SKU(s), ${w.report.totalFiles} images uploaded.
          ${completed ? "Every SKU is delivered." : `${res.remaining} SKU(s) still pending. The request is On hold with your comment.`}
          The requester is being emailed.</p>
        <div class="link-box">
          <a href="${esc(w.root.link)}" target="_blank" rel="noopener">${esc(w.root.name)}</a>
          <button class="btn btn-ghost btn-sm u-copy">Copy link</button>
        </div>
        <div class="modal-actions center">
          <button class="btn btn-ghost u-view">View files inside</button>
          <button class="btn btn-primary" data-close>Done</button>
        </div>
      </div>`;
    body.querySelector(".u-copy").addEventListener("click", async () => { await copyText(w.root.link); toast("Link copied", "success"); });
    body.querySelector(".u-view").addEventListener("click", () => {
      m.close();
      openFiles({ ...req, output: { folderId: w.root.id, folderName: w.root.name, folderLink: w.root.link } });
    });
  }

  function failStep(message, failed, onlyRecord = false) {
    busy(false);
    w.failed = failed;
    body.innerHTML = `
      <div class="alert alert-error">${esc(message)}</div>
      ${failed.length ? `<ul class="fail-list">${failed.slice(0, 200).map(f => `<li>${esc(f.skuCode)}/${esc(f.file.name)} <span class="muted">(${esc(f.error)})</span></li>`).join("")}</ul>` : ""}
      <div class="modal-actions">
        <button class="btn btn-ghost" data-close>Close</button>
        <button class="btn btn-primary u-retry">Retry</button>
      </div>`;
    body.querySelector(".u-retry").addEventListener("click", () => {
      const tokenReady = ensureGoogleToken();
      tokenReady.catch(() => {});
      w.token = tokenReady;
      if (onlyRecord) return record();
      if (w.failed.length) return run(tokenReady, w.failed.map(({ skuCode, file }) => ({ skuCode, file })));
      w.files = 0;
      w.bytes = 0;
      run(tokenReady, w.report.groups.flatMap(g => g.files.map(file => ({ skuCode: g.skuCode, file }))));
    });
  }

  pickStep();
}
