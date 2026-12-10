// "View files" popup: browses an output folder (SKU subfolders, 1000+ images) with search and infinite scroll.
import { ensureGoogleToken } from "./auth.js";
import { listChildren, folderLink, fileLink, isFolder } from "./drive.js";
import { modal, toast, esc, formatBytes, copyText, downloadText, ICONS } from "./ui.js";

const BATCH = 120;

export function openFiles(req) {
  let tokenReady = ensureGoogleToken(); // inside the click
  tokenReady.catch(() => {});
  let stack = [{ id: req.output.folderId, name: req.output.folderName }];
  let items = [];
  let filtered = [];
  let rendered = 0;
  let loadId = 0;

  const m = modal({
    title: `${req.name} · output`,
    size: "xl",
    toolbar: `
      <input class="input search v-search" type="search" placeholder="Search file name">
      <span class="muted small v-count"></span>
      <span class="grow"></span>
      <button class="btn btn-ghost btn-sm v-copy">Copy all links</button>
      <button class="btn btn-ghost btn-sm v-csv">Download list (CSV)</button>
      <a class="btn btn-ghost btn-sm v-open" target="_blank" rel="noopener">Open in Drive</a>`,
    body: `<div class="file-grid v-grid"></div><div class="v-sentinel"></div><p class="muted center v-status"></p>`
  });
  m.onClose(() => { loadId++; });

  const crumbs = () => {
    m.$(".m-sub").innerHTML = stack.length < 2 ? "" : `<span class="crumbs">${stack.map((c, i) =>
      i === stack.length - 1 ? `<span class="current">${esc(c.name)}</span>`
        : `<span><button data-crumb="${i}">${esc(c.name)}</button> / </span>`).join("")}</span>`;
  };

  async function load() {
    const current = stack[stack.length - 1];
    const mine = ++loadId;
    crumbs();
    m.$(".v-grid").innerHTML = "";
    m.$(".v-count").textContent = "";
    m.$(".v-status").textContent = "Loading files…";
    m.$(".v-open").href = folderLink(current.id);
    items = [];
    try {
      await tokenReady;
      const list = await listChildren(current.id);
      if (mine !== loadId) return;
      items = list;
      applyFilter();
    } catch (err) {
      if (mine === loadId) m.$(".v-status").textContent = "Couldn't load files: " + err.message;
    }
  }

  function applyFilter() {
    const s = m.$(".v-search").value.trim().toLowerCase();
    filtered = s ? items.filter(i => i.name.toLowerCase().includes(s)) : items;
    rendered = 0;
    m.$(".v-grid").innerHTML = "";
    const folders = items.filter(isFolder).length;
    m.$(".v-count").textContent = `${items.length - folders} files${folders ? ` · ${folders} folders` : ""}${s ? ` · ${filtered.length} match` : ""}`;
    m.$(".v-status").textContent = filtered.length ? "" : (s ? "No files match your search." : "This folder is empty.");
    renderMore();
  }

  function renderMore() {
    const next = filtered.slice(rendered, rendered + BATCH);
    m.$(".v-grid").insertAdjacentHTML("beforeend", next.map(tile).join(""));
    rendered += next.length;
  }

  function tile(item) {
    if (isFolder(item)) {
      return `<button class="tile" data-folder="${esc(item.id)}" data-name="${esc(item.name)}" title="${esc(item.name)}">
        <div class="thumb folder-thumb">${ICONS.folder}</div>
        <div class="tile-name">${esc(item.name)}</div><div class="tile-size">Folder</div></button>`;
    }
    const ext = item.name.includes(".") ? item.name.split(".").pop() : "file";
    const img = item.thumbnailLink
      ? `<img loading="lazy" referrerpolicy="no-referrer" alt="" src="${esc(item.thumbnailLink.replace(/=s\d+$/, "=s320"))}" onerror="this.parentNode.classList.add('no-thumb');this.remove()">`
      : "";
    return `<a class="tile" href="${esc(item.webViewLink || fileLink(item.id))}" target="_blank" rel="noopener" title="${esc(item.name)}">
      <div class="thumb${img ? "" : " no-thumb"}" data-ext="${esc(ext)}">${img}</div>
      <div class="tile-name">${esc(item.name)}</div><div class="tile-size">${formatBytes(item.size)}</div></a>`;
  }

  m.$(".v-search").addEventListener("input", applyFilter);
  m.$(".v-grid").addEventListener("click", e => {
    const t = e.target.closest("[data-folder]");
    if (!t) return;
    tokenReady = ensureGoogleToken();
    tokenReady.catch(() => {});
    stack.push({ id: t.dataset.folder, name: t.dataset.name });
    m.$(".v-search").value = "";
    load();
  });
  m.el.addEventListener("click", e => {
    const c = e.target.closest("[data-crumb]");
    if (!c) return;
    tokenReady = ensureGoogleToken();
    tokenReady.catch(() => {});
    stack = stack.slice(0, Number(c.dataset.crumb) + 1);
    m.$(".v-search").value = "";
    load();
  });
  m.$(".v-copy").addEventListener("click", async () => {
    const files = filtered.filter(i => !isFolder(i));
    if (!files.length) return toast("No files to copy.");
    await copyText(files.map(f => `${f.name}\t${f.webViewLink || fileLink(f.id)}`).join("\n"));
    toast(`Copied ${files.length} links`, "success");
  });
  m.$(".v-csv").addEventListener("click", () => {
    const files = filtered.filter(i => !isFolder(i));
    if (!files.length) return toast("No files to export.");
    const q = v => `"${String(v).replace(/"/g, '""')}"`;
    downloadText(`${stack[stack.length - 1].name}.csv`.replace(/[\\/:*?"<>|]/g, "_"),
      ["File name,Size (bytes),Link"].concat(files.map(f => [q(f.name), f.size || 0, q(f.webViewLink || fileLink(f.id))].join(","))).join("\n"));
  });

  new IntersectionObserver(entries => {
    if (entries[0].isIntersecting && rendered < filtered.length) renderMore();
  }, { root: m.body, rootMargin: "400px" }).observe(m.$(".v-sentinel"));

  load();
}
