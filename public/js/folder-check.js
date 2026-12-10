// Checks a picked output folder against the request's SKU list before uploading.
// Expected layout:  <any folder name>/<SKU code>/<images>
// A single-SKU request may also have its images directly in the folder.
import { ARCHIVE_EXTENSIONS, IGNORED_FILES } from "./config.js";
import { normSku } from "./ui.js";

export function checkFolder(fileList, skus, allowedExtensions) {
  const files = [...fileList];
  const rootName = (files[0]?.webkitRelativePath || "").split("/")[0];
  const bySku = new Map(skus.map(s => [normSku(s.skuCode), s]));
  const onlySku = skus.length === 1 ? skus[0] : null;

  const groups = new Map();
  const errors = { archives: [], invalid: [], unmatched: new Set(), nested: [], rootFiles: [], alreadyDelivered: new Set() };
  let skipped = 0;

  for (const f of files) {
    const rel = f.webkitRelativePath || "";
    const parts = rel.split("/").slice(1);
    const path = parts.join("/") || f.name;
    const lower = f.name.toLowerCase();

    if (!rel) { errors.invalid.push(f.name); continue; }
    if (IGNORED_FILES.includes(lower) || lower.startsWith(".") ||
        parts.slice(0, -1).some(p => p.startsWith(".") || p === "__MACOSX")) {
      skipped++;
      continue;
    }

    const ext = lower.includes(".") ? lower.split(".").pop() : "";
    if (ARCHIVE_EXTENSIONS.includes(ext)) { errors.archives.push(path); continue; }
    if (!allowedExtensions.includes(ext)) { errors.invalid.push(path); continue; }

    let sku = null;
    if (parts.length === 1) {
      if (onlySku) sku = onlySku;
      else { errors.rootFiles.push(path); continue; }
    } else if (parts.length === 2) {
      sku = bySku.get(normSku(parts[0]));
      if (!sku) { errors.unmatched.add(parts[0]); continue; }
    } else {
      errors.nested.push(path);
      continue;
    }

    if (sku.status === "delivered") { errors.alreadyDelivered.add(sku.skuCode); continue; }
    const g = groups.get(sku.skuCode) || { skuCode: sku.skuCode, expected: sku.expectedImages, files: [], bytes: 0 };
    g.files.push(f);
    g.bytes += f.size;
    groups.set(sku.skuCode, g);
  }

  const list = [...groups.values()].sort((a, b) => a.skuCode.localeCompare(b.skuCode));
  const mismatches = list.filter(g => g.files.length !== g.expected)
    .map(g => ({ skuCode: g.skuCode, expected: g.expected, got: g.files.length }));
  const pendingAfter = skus
    .filter(s => s.status !== "delivered" && !groups.has(s.skuCode))
    .map(s => s.skuCode);

  const errorLines = [];
  if (errors.archives.length) errorLines.push({ title: "Zip or archive files aren't allowed. Extract them first.", items: errors.archives });
  if (errors.invalid.length) errorLines.push({ title: "These file types aren't allowed:", items: errors.invalid });
  if (errors.unmatched.size) errorLines.push({ title: "These folders don't match any SKU code in the request:", items: [...errors.unmatched] });
  if (errors.alreadyDelivered.size) errorLines.push({ title: "These SKUs are already delivered. Remove their folders:", items: [...errors.alreadyDelivered] });
  if (errors.rootFiles.length) errorLines.push({ title: "Put images inside a subfolder named by SKU code:", items: errors.rootFiles });
  if (errors.nested.length) errorLines.push({ title: "Only one folder level is allowed (SKU folder → images):", items: errors.nested });
  if (!list.length && !errorLines.length) errorLines.push({ title: "No images found for any pending SKU.", items: [] });

  return {
    rootName,
    groups: list,
    totalFiles: list.reduce((s, g) => s + g.files.length, 0),
    totalBytes: list.reduce((s, g) => s + g.bytes, 0),
    errors: errorLines,
    mismatches,
    pendingAfter,
    skipped
  };
}
