// Raise or edit a request.
// Tab "SKU list":    toggle → Add manually (max 10 SKUs, each with its files)
//                            → Excel / CSV / Google Sheet (one row per SKU + a Drive link to its files)
// Tab "Bulk upload": Excel / CSV / Google Sheet with one row per IMAGE (one SKU can have many images)
import { db, collection, getDocs, query, orderBy } from "./firebase.js";
import { getUser, ensureGoogleToken } from "./auth.js";
import {
  DRIVE_REQUESTS_FOLDER_ID, MAX_MANUAL_SKUS, MAX_IMAGES_PER_SKU, ATTACHMENT_EXTENSIONS, ATTACHMENT_ACCEPT, IGNORED_FILES
} from "./config.js";
import { modal, toast, esc, normSku, slugify, todayStr, runPool } from "./ui.js";
import { createUniqueFolder, findOrCreateFolder, uploadFile, exportGoogleSheetCsv } from "./drive.js";
import { downloadTemplate, readSheetFile, readSheetCsv, googleSheetId } from "./excel.js";
import { createRequest, updateRequest, cleanFields, cleanSkus } from "./requests.js";
import { emailAfter } from "./email.js";

let seq = 0;
const newRow = (r = {}) => ({
  key: ++seq, skuCode: "", expectedImages: "", notes: "", referenceLink: "", files: [], attachments: [], locked: false, ...r
});

const extOf = name => (name.toLowerCase().includes(".") ? name.toLowerCase().split(".").pop() : "");
const badFiles = files => files.filter(f => !ATTACHMENT_EXTENSIONS.includes(extOf(f.name))).map(f => f.name);

// Bulk "Upload files": a folder with one subfolder per SKU (name = SKU code),
// or loose files for the single SKU typed in the box.
function groupBulkFiles(files, fallbackSku) {
  const groups = new Map();
  const errors = [];
  const bad = [];
  for (const f of files) {
    const lower = f.name.toLowerCase();
    if (IGNORED_FILES.includes(lower) || lower.startsWith(".")) continue;
    if (!ATTACHMENT_EXTENSIONS.includes(extOf(f.name))) { bad.push(f.name); continue; }
    const parts = (f.webkitRelativePath || "").split("/").slice(1);
    const code = normSku(parts.length >= 2 ? parts[0] : fallbackSku);
    if (!code) { errors.push(`Type the SKU code for files that aren't inside a SKU folder (e.g. ${f.name}).`); break; }
    groups.set(code, [...(groups.get(code) || []), f]);
  }
  if (bad.length) errors.push(`These file types aren't allowed (${ATTACHMENT_EXTENSIONS.join(", ")} only): ${bad.slice(0, 6).join(", ")}${bad.length > 6 ? ` and ${bad.length - 6} more` : ""}`);
  const rows = [...groups.entries()].map(([skuCode, list]) => ({
    skuCode, expectedImages: list.length, notes: "", referenceLink: "", attachments: [], files: list
  }));
  rows.filter(r => r.expectedImages > MAX_IMAGES_PER_SKU)
    .forEach(r => errors.push(`SKU ${r.skuCode} has ${r.expectedImages} files; the limit is ${MAX_IMAGES_PER_SKU}.`));
  if (!rows.length && !errors.length) errors.push("No files found.");
  return { rows, errors };
}

const sourceBox = (kind, hint) => `
  <div class="excel-box src" data-kind="${kind}">
    <p class="hint">${hint}</p>
    <div class="row-between">
      <label class="file-pick big"><input type="file" class="src-file" accept=".xlsx,.xls,.csv"><span class="src-file-name">Choose Excel or CSV file</span></label>
      <button type="button" class="btn btn-ghost btn-sm src-template">Download template</button>
    </div>
    <div class="src-or">or paste a Google Sheet link</div>
    <div class="src-link-row">
      <input class="input src-link" placeholder="https://docs.google.com/spreadsheets/d/…">
      <button type="button" class="btn btn-ghost btn-sm src-load">Load sheet</button>
    </div>
    <div class="src-preview"></div>
  </div>`;

export async function openRequestForm(existing = null) {
  const editing = Boolean(existing);
  const s = {
    tab: "list",          // list | bulk
    mode: "manual",       // manual | sheet   (inside the SKU list tab)
    bulkMode: "sheet",    // sheet | files    (inside the Bulk upload tab)
    bulk: { files: [], rows: [], errors: [] },
    rows: editing ? [] : [newRow()],
    src: { sku: { file: null, sheetId: null, url: "", preview: null }, bulk: { file: null, sheetId: null, url: "", preview: null } },
    busy: false
  };

  const m = modal({
    title: editing ? `Edit request · ${existing.name}` : "Raise an image editing request",
    size: "lg",
    body: `
      <form class="form" novalidate>
        <div class="form-row two">
          <label>Request name (SKU code or brand) *
            <input class="input" name="reqName" maxlength="120" placeholder="8901234567890 or Brand name"></label>
          <label>Priority
            <select class="input" name="priority">
              <option value="normal">Normal</option><option value="high">High</option><option value="urgent">Urgent</option>
            </select></label>
        </div>
        <label>Subject *<input class="input" name="subject" maxlength="200" placeholder="Background removal for festive catalogue"></label>
        <label>Instructions *<textarea class="input" name="instructions" rows="4" maxlength="5000" placeholder="White background, 2000×2000 px, keep natural shadows, export JPG 90%."></textarea></label>
        <div class="form-row two">
          <label>Due date<input class="input" type="date" name="dueDate"></label>
          <div class="stat-box"><span class="muted small">Total</span><strong class="f-total">0 SKUs · 0 images</strong></div>
        </div>

        ${editing ? "" : `
          <div class="tabs">
            <button type="button" class="tab active" data-tab="list">SKU list</button>
            <button type="button" class="tab" data-tab="bulk">Bulk upload</button>
          </div>`}

        <div class="f-tab-list">
          ${editing ? "" : `
            <div class="segmented">
              <button type="button" class="active" data-mode="manual">Add manually (max ${MAX_MANUAL_SKUS})</button>
              <button type="button" data-mode="sheet">Excel / CSV / Google Sheet</button>
            </div>`}
          <div class="f-manual sku-table-wrap">
            <table class="sku-table">
              <thead><tr><th>SKU code *</th><th>Images *</th><th>Notes</th><th>Files</th><th></th></tr></thead>
              <tbody class="f-rows"></tbody>
            </table>
            <button type="button" class="btn btn-ghost btn-sm f-add">+ Add SKU</button>
            <p class="hint f-limit"></p>
          </div>
          ${editing ? "" : `<div class="f-sheet hidden">${sourceBox("sku",
            "One row per SKU: <b>SKU code</b>, <b>Image count</b>, <b>Files link</b> (a Drive folder or file link with that SKU's files) and optional <b>Notes</b>.")}</div>`}
        </div>

        ${editing ? "" : `<div class="f-tab-bulk hidden">
          <div class="segmented">
            <button type="button" class="active" data-bulk="sheet">Excel / CSV / Google Sheet</button>
            <button type="button" data-bulk="files">Upload files</button>
          </div>
          <div class="f-bulk-sheet">${sourceBox("bulk",
            "One row per image: <b>SKU code</b> and <b>Image link</b> (optional <b>Notes</b>). Rows with the same SKU code become one SKU, so one SKU can have hundreds of images.")}</div>
          <div class="f-bulk-files excel-box hidden">
            <p class="hint">Pick a folder with <b>one subfolder per SKU</b> (folder name = SKU code), or pick files for <b>one SKU</b> and type its code. Allowed: ${ATTACHMENT_EXTENSIONS.join(", ")}.</p>
            <div class="src-link-row"><input class="input bf-sku" placeholder="SKU code (for files not inside a SKU folder)"></div>
            <div class="row-between">
              <label class="file-pick big"><input type="file" class="bf-folder" webkitdirectory directory multiple><span>Choose folder</span></label>
              <label class="file-pick big"><input type="file" class="bf-files" multiple accept="${ATTACHMENT_ACCEPT}"><span>Choose files</span></label>
            </div>
            <div class="bf-preview"></div>
          </div>
        </div>`}

        <p class="error-text f-error"></p>
      </form>`,
    footer: `
      <span class="muted small grow f-progress"></span>
      <button type="button" class="btn btn-ghost" data-close>Cancel</button>
      <button type="button" class="btn btn-primary f-submit">${editing ? "Save changes" : "Submit"}</button>`
  });
  const form = m.$("form");
  const setError = msg => { m.$(".f-error").textContent = msg; };
  const setProgress = msg => { m.$(".f-progress").textContent = msg; };

  /* ---------- edit: load existing SKUs ---------- */
  if (editing) {
    form.reqName.value = existing.name || "";
    form.priority.value = existing.priority || "normal";
    form.subject.value = existing.subject || "";
    form.instructions.value = existing.instructions || "";
    form.dueDate.value = existing.dueDate || "";
    m.$(".f-rows").innerHTML = `<tr><td colspan="5"><div class="spinner"></div></td></tr>`;
    const snap = await getDocs(query(collection(db, "requests", existing.id, "skus"), orderBy("skuCode")));
    s.rows = snap.docs.map(d => {
      const x = d.data();
      return newRow({
        skuCode: x.skuCode, expectedImages: String(x.expectedImages), notes: x.notes || "",
        referenceLink: x.referenceLink || "", attachments: x.attachments || [], locked: x.status === "delivered"
      });
    });
  }

  /* ---------- which rows count right now ---------- */
  const bulkFiles = () => !editing && s.tab === "bulk" && s.bulkMode === "files";
  const activeKind = () => (editing || bulkFiles() ? null : s.tab === "bulk" ? "bulk" : s.mode === "sheet" ? "sku" : null);
  const activeRows = () => {
    if (bulkFiles()) return s.bulk.rows;
    const kind = activeKind();
    return kind ? s.src[kind].preview?.rows || [] : s.rows;
  };
  const updateTotal = () => {
    const rows = activeRows();
    const imgs = rows.reduce((t, r) => t + (Number(r.expectedImages) || 0), 0);
    m.$(".f-total").textContent = `${rows.length} SKU${rows.length === 1 ? "" : "s"} · ${imgs} images`;
    if (!editing && !form.reqName.dataset.touched && rows.length === 1 && rows[0].skuCode) {
      form.reqName.value = normSku(rows[0].skuCode);
    }
  };

  /* ---------- tab + toggle ---------- */
  const showSections = () => {
    m.$$("[data-tab]").forEach(b => b.classList.toggle("active", b.dataset.tab === s.tab));
    m.$$("[data-mode]").forEach(b => b.classList.toggle("active", b.dataset.mode === s.mode));
    m.$(".f-tab-list").classList.toggle("hidden", s.tab !== "list");
    m.$(".f-tab-bulk")?.classList.toggle("hidden", s.tab !== "bulk");
    m.$(".f-manual").classList.toggle("hidden", s.mode !== "manual");
    m.$(".f-sheet")?.classList.toggle("hidden", s.mode !== "sheet");
    m.$$("[data-bulk]").forEach(b => b.classList.toggle("active", b.dataset.bulk === s.bulkMode));
    m.$(".f-bulk-sheet")?.classList.toggle("hidden", s.bulkMode !== "sheet");
    m.$(".f-bulk-files")?.classList.toggle("hidden", s.bulkMode !== "files");
    updateTotal();
  };
  m.$$("[data-bulk]").forEach(b => b.addEventListener("click", () => { s.bulkMode = b.dataset.bulk; showSections(); }));

  /* ---------- bulk: upload files ---------- */
  const renderBulkFiles = () => {
    const { rows, errors } = s.bulk;
    const imgs = rows.reduce((t, r) => t + r.expectedImages, 0);
    m.$(".bf-preview").innerHTML =
      (errors.length ? `<div class="alert alert-error"><ul>${errors.map(x => `<li>${esc(x)}</li>`).join("")}</ul></div>` : "") +
      (rows.length ? `
        <div class="alert alert-info"><strong>${rows.length} SKU${rows.length === 1 ? "" : "s"} · ${imgs} files</strong></div>
        <table class="sku-table compact">
          <thead><tr><th>SKU code</th><th>Files</th></tr></thead>
          <tbody>${rows.slice(0, 8).map(r => `<tr><td class="mono">${esc(r.skuCode)}</td><td>${r.expectedImages}</td></tr>`).join("")}</tbody>
        </table>${rows.length > 8 ? `<p class="hint">…and ${rows.length - 8} more SKUs</p>` : ""}` : "");
    updateTotal();
  };
  const pickBulk = input => {
    s.bulk.files = [...input.files];
    input.value = "";
    s.bulk = { files: s.bulk.files, ...groupBulkFiles(s.bulk.files, m.$(".bf-sku").value) };
    renderBulkFiles();
  };
  m.$(".bf-folder")?.addEventListener("change", e => pickBulk(e.target));
  m.$(".bf-files")?.addEventListener("change", e => pickBulk(e.target));
  m.$(".bf-sku")?.addEventListener("input", () => {
    if (!s.bulk.files.length) return;
    s.bulk = { files: s.bulk.files, ...groupBulkFiles(s.bulk.files, m.$(".bf-sku").value) };
    renderBulkFiles();
  });
  m.$$("[data-tab]").forEach(b => b.addEventListener("click", () => { s.tab = b.dataset.tab; showSections(); }));
  m.$$("[data-mode]").forEach(b => b.addEventListener("click", () => { s.mode = b.dataset.mode; showSections(); }));

  /* ---------- manual rows (max 10 when raising) ---------- */
  const limit = editing ? Infinity : MAX_MANUAL_SKUS;
  const renderRows = () => {
    m.$(".f-rows").innerHTML = s.rows.map(r => `
      <tr data-key="${r.key}" class="${r.locked ? "locked" : ""}">
        <td><input class="input" data-f="skuCode" value="${esc(r.skuCode)}" placeholder="SKU code" ${r.locked || (editing && r.attachments.length) ? "disabled" : ""}></td>
        <td><input class="input num" data-f="expectedImages" type="number" min="1" max="${MAX_IMAGES_PER_SKU}" value="${esc(r.expectedImages)}" placeholder="6" ${r.locked ? "disabled" : ""}></td>
        <td><input class="input" data-f="notes" value="${esc(r.notes)}" placeholder="Optional" ${r.locked ? "disabled" : ""}></td>
        <td class="nowrap">
          ${r.locked ? `<span class="muted small">Delivered</span>` : `
            <label class="file-pick"><input type="file" multiple data-f="files" accept="${ATTACHMENT_ACCEPT}"><span>${r.files.length ? `${r.files.length} new` : "Add files"}</span></label>`}
          ${r.attachments.length ? `<span class="muted small"> · ${r.attachments.length} saved</span>` : ""}
        </td>
        <td>${!r.locked && s.rows.length > 1 ? `<button type="button" class="icon-btn f-remove" aria-label="Remove SKU">&times;</button>` : ""}</td>
      </tr>`).join("");
    const full = s.rows.length >= limit;
    m.$(".f-add").disabled = full;
    m.$(".f-limit").textContent = editing ? "" : full
      ? `${MAX_MANUAL_SKUS} of ${MAX_MANUAL_SKUS} SKUs. For more, use Excel / CSV / Google Sheet.`
      : `${s.rows.length} of ${MAX_MANUAL_SKUS} SKUs`;
    updateTotal();
  };
  renderRows();

  m.$(".f-rows").addEventListener("input", e => {
    const tr = e.target.closest("tr[data-key]");
    const f = e.target.dataset.f;
    if (!tr || !f || f === "files") return;
    s.rows.find(r => r.key === Number(tr.dataset.key))[f] = e.target.value;
    updateTotal();
  });
  m.$(".f-rows").addEventListener("change", e => {
    if (e.target.dataset.f !== "files") return;
    const row = s.rows.find(r => r.key === Number(e.target.closest("tr").dataset.key));
    row.files = [...e.target.files];
    e.target.nextElementSibling.textContent = row.files.length ? `${row.files.length} new` : "Add files";
  });
  m.$(".f-rows").addEventListener("click", e => {
    if (!e.target.closest(".f-remove")) return;
    const key = Number(e.target.closest("tr").dataset.key);
    s.rows = s.rows.filter(r => r.key !== key);
    renderRows();
  });
  m.$(".f-add").addEventListener("click", () => {
    if (s.rows.length >= limit) return;
    s.rows.push(newRow());
    renderRows();
  });
  form.reqName.addEventListener("input", () => { form.reqName.dataset.touched = "1"; });

  /* ---------- Excel / CSV / Google Sheet (both kinds) ---------- */
  m.$$(".src").forEach(box => {
    const kind = box.dataset.kind;
    const st = s.src[kind];

    box.querySelector(".src-template").addEventListener("click", () => downloadTemplate(kind));

    box.querySelector(".src-file").addEventListener("change", async e => {
      st.file = e.target.files[0] || null;
      st.sheetId = null;
      st.url = "";
      box.querySelector(".src-link").value = "";
      box.querySelector(".src-file-name").textContent = st.file ? st.file.name : "Choose Excel or CSV file";
      st.preview = null;
      if (st.file) {
        try { st.preview = await readSheetFile(st.file, kind); }
        catch (err) { st.preview = { rows: [], errors: ["Couldn't read this file: " + err.message] }; }
      }
      renderPreview(box, st, kind);
    });

    box.querySelector(".src-load").addEventListener("click", async () => {
      const url = box.querySelector(".src-link").value.trim();
      const id = googleSheetId(url);
      if (!id) { st.preview = { rows: [], errors: ["That isn't a Google Sheet link. It should look like https://docs.google.com/spreadsheets/d/…"] }; return renderPreview(box, st, kind); }
      const tokenReady = ensureGoogleToken(); // inside the click
      const btn = box.querySelector(".src-load");
      btn.disabled = true;
      btn.textContent = "Loading…";
      try {
        await tokenReady;
        const csv = await exportGoogleSheetCsv(id);
        st.preview = readSheetCsv(csv, kind);
        st.sheetId = id;
        st.url = url;
        st.file = null;
        box.querySelector(".src-file").value = "";
        box.querySelector(".src-file-name").textContent = "Choose Excel or CSV file";
      } catch (err) {
        st.preview = { rows: [], errors: [`Couldn't open the sheet: ${err.message}. Check the link and that your account can open it.`] };
      } finally {
        btn.disabled = false;
        btn.textContent = "Load sheet";
      }
      renderPreview(box, st, kind);
    });
  });

  function renderPreview(box, st, kind) {
    const p = st.preview;
    const out = box.querySelector(".src-preview");
    if (!p) { out.innerHTML = ""; updateTotal(); return; }
    const imgs = p.rows.reduce((t, r) => t + r.expectedImages, 0);
    const errors = p.errors.length ? `
      <div class="alert alert-error"><strong>Fix these and load again:</strong>
        <ul>${p.errors.slice(0, 12).map(x => `<li>${esc(x)}</li>`).join("")}</ul>
        ${p.errors.length > 12 ? `<div>…and ${p.errors.length - 12} more</div>` : ""}</div>` : "";
    const source = st.sheetId ? "Google Sheet" : st.file?.name || "";
    const table = p.rows.length ? `
      <div class="alert alert-info">${esc(source)}: <strong>${p.rows.length} SKU${p.rows.length === 1 ? "" : "s"} · ${imgs} images</strong></div>
      <table class="sku-table compact">
        <thead><tr><th>SKU code</th><th>Images</th><th>${kind === "bulk" ? "Image links" : "Files link"}</th><th>Notes</th></tr></thead>
        <tbody>${p.rows.slice(0, 8).map(r => `
          <tr>
            <td class="mono">${esc(r.skuCode)}</td>
            <td>${r.expectedImages}</td>
            <td>${kind === "bulk"
              ? `${r.attachments.length} link${r.attachments.length === 1 ? "" : "s"}`
              : r.referenceLink ? `<a href="${esc(r.referenceLink)}" target="_blank" rel="noopener">Open</a>` : `<span class="muted">—</span>`}</td>
            <td class="clip">${esc(r.notes)}</td>
          </tr>`).join("")}</tbody>
      </table>
      ${p.rows.length > 8 ? `<p class="hint">…and ${p.rows.length - 8} more SKUs</p>` : ""}` : "";
    out.innerHTML = errors + table;
    updateTotal();
  }

  showSections();

  /* ---------- submit ---------- */
  m.$(".f-submit").addEventListener("click", async () => {
    if (s.busy) return;
    setError("");
    const user = getUser();
    const fields = {
      name: form.reqName.value, subject: form.subject.value, instructions: form.instructions.value,
      priority: form.priority.value, dueDate: form.dueDate.value
    };
    const kind = editing ? null : activeKind();
    const src = kind ? s.src[kind] : null;
    try {
      cleanFields(fields);
      if (src) {
        if (!src.preview) throw new Error(kind === "bulk" ? "Choose a file or load a Google Sheet for the bulk upload." : "Choose a file or load a Google Sheet.");
        if (src.preview.errors.length) throw new Error("Fix the errors in the sheet first.");
      }
      if (!editing && !kind && !bulkFiles() && s.rows.length > MAX_MANUAL_SKUS) throw new Error(`Add at most ${MAX_MANUAL_SKUS} SKUs manually. Use a sheet for more.`);
      if (bulkFiles()) {
        if (!s.bulk.files.length) throw new Error("Choose a folder or files for the bulk upload.");
        if (s.bulk.errors.length) throw new Error(s.bulk.errors[0]);
      }
      const wrong = !kind && !bulkFiles() ? badFiles(s.rows.flatMap(r => r.files)) : [];
      if (wrong.length) throw new Error(`These file types aren't allowed (${ATTACHMENT_EXTENSIONS.join(", ")} only): ${wrong.slice(0, 5).join(", ")}`);
      cleanSkus(activeRows());
    } catch (err) {
      setError(err.message);
      return;
    }

    const rowFiles = bulkFiles() ? s.bulk.rows : !kind ? s.rows.filter(r => r.files.length) : [];
    const needsDrive = Boolean(src?.file || rowFiles.length);
    const tokenReady = ensureGoogleToken(); // inside the click: uploads + the email
    tokenReady.catch(() => {});
    s.busy = true;
    m.lock(true);
    m.$(".f-submit").disabled = true;

    try {
      if (needsDrive) {
        setProgress("Connecting to Google…");
        await tokenReady;
      }
      let requestFolder = existing?.requestFolder || null;
      let newFolder = null;
      if (needsDrive && !requestFolder) {
        setProgress("Creating the request folder…");
        newFolder = await createUniqueFolder(`${slugify(fields.name)}_${todayStr()}`, DRIVE_REQUESTS_FOLDER_ID);
        requestFolder = { id: newFolder.id, name: newFolder.name, link: newFolder.link };
      }

      // The sheet itself: an uploaded file is saved in the request folder; a Google Sheet is linked
      let excel = null;
      if (src?.file) {
        setProgress("Uploading the sheet…");
        const f = await uploadFile(src.file, requestFolder.id);
        excel = { id: f.id, name: f.name, link: f.link };
      } else if (src?.sheetId) {
        excel = { id: src.sheetId, name: "Google Sheet", link: src.url };
      }

      // Manual rows: each SKU's files go into a subfolder named by its SKU code
      const added = {};
      const folderLinks = {};
      const jobs = [];
      rowFiles.forEach(r => r.files.forEach(file => jobs.push({ code: normSku(r.skuCode), file })));
      if (jobs.length) {
        const folders = new Map();
        for (const code of new Set(jobs.map(j => j.code))) {
          setProgress(`Preparing folder ${code}…`);
          const folder = await findOrCreateFolder(code, requestFolder.id);
          folders.set(code, folder.id);
          folderLinks[code] = folder.link;
        }
        let done = 0;
        await runPool(jobs, 4, async job => {
          const f = await uploadFile(job.file, folders.get(job.code));
          (added[job.code] = added[job.code] || []).push(f);
          setProgress(`Uploading files: ${++done} / ${jobs.length}`);
        });
      }
      // Bulk files: link the SKU folder and keep only the first 20 file links (a SKU can have thousands)
      const rows = activeRows().map(r => {
        const code = normSku(r.skuCode);
        const all = [...(r.attachments || []), ...(added[code] || [])];
        return bulkFiles()
          ? { ...r, files: undefined, referenceLink: folderLinks[code] || "", attachments: all.slice(0, 20) }
          : { ...r, attachments: all };
      });

      setProgress("Saving…");
      let result;
      if (editing) {
        result = await updateRequest(user, existing, fields, rows, { requestFolder: newFolder ? requestFolder : undefined });
        toast(result ? "Request updated." : "Nothing changed.", result ? "success" : "info");
      } else {
        result = await createRequest(user, fields, rows, { excel, requestFolder });
        toast(`Request "${fields.name.trim()}" raised with ${rows.length} SKU(s).`, "success");
      }
      m.lock(false);
      m.close(true);
      if (result) emailAfter(result.id || existing.id, result.historyId, tokenReady);
    } catch (err) {
      setError(err.message || "Something went wrong.");
      s.busy = false;
      m.lock(false);
      m.$(".f-submit").disabled = false;
      setProgress("");
    }
  });
}