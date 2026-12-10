// Reads SKU sheets: Excel (.xlsx/.xls), CSV, or a Google Sheet link (exported as CSV).
//  kind "sku"  → one row per SKU:   SKU code | Image count | Files link | Notes
//  kind "bulk" → one row per IMAGE: SKU code | Image link | Notes   (rows grouped by SKU)
import * as XLSX from "https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs";
import { normSku } from "./ui.js";
import { MAX_IMAGES_PER_SKU } from "./config.js";

const ALIASES = {
  skuCode: ["sku code", "sku", "skucode", "sku_code", "sku id", "sku no"],
  expectedImages: ["image count", "images", "image_count", "no of images", "count", "number of images"],
  filesLink: ["files link", "file link", "drive link", "folder link", "files", "link", "reference link", "reference", "url"],
  imageLink: ["image link", "image url", "file link", "link", "url", "drive link", "image", "file", "image name", "file name"],
  notes: ["notes", "note", "instructions", "remarks", "comment"]
};

const TEMPLATES = {
  sku: {
    file: "sku-list-template.xlsx",
    rows: [
      ["SKU code", "Image count", "Files link", "Notes"],
      ["8901234567890", 6, "https://drive.google.com/drive/folders/…", "White background"],
      ["8901234567891", 8, "https://drive.google.com/drive/folders/…", ""]
    ],
    widths: [22, 12, 50, 36]
  },
  bulk: {
    file: "bulk-images-template.xlsx",
    rows: [
      ["SKU code", "Image link", "Notes"],
      ["8901234567890", "https://drive.google.com/file/d/…/view", "Front"],
      ["8901234567890", "https://drive.google.com/file/d/…/view", "Back"],
      ["8901234567890", "https://drive.google.com/file/d/…/view", "Side"]
    ],
    widths: [22, 60, 30]
  }
};

export function downloadTemplate(kind = "sku") {
  const t = TEMPLATES[kind];
  const ws = XLSX.utils.aoa_to_sheet(t.rows);
  ws["!cols"] = t.widths.map(wch => ({ wch }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, kind === "bulk" ? "Images" : "SKUs");
  XLSX.writeFile(wb, t.file);
}

/* ---------- read ---------- */
export async function readSheetFile(file, kind) {
  const isCsv = /\.csv$/i.test(file.name) || file.type === "text/csv";
  const wb = isCsv
    ? XLSX.read(await file.text(), { type: "string" })
    : XLSX.read(await file.arrayBuffer(), { type: "array" });
  return parseWorkbook(wb, kind);
}

export function readSheetCsv(csvText, kind) {
  return parseWorkbook(XLSX.read(csvText, { type: "string" }), kind);
}

// https://docs.google.com/spreadsheets/d/<ID>/edit… → <ID>
export function googleSheetId(url) {
  const m = String(url || "").match(/\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/);
  return m ? m[1] : null;
}

function parseWorkbook(wb, kind) {
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) return { rows: [], errors: ["The file has no sheets."] };
  const grid = XLSX.utils.sheet_to_json(sheet, { header: 1, blankrows: false, defval: "" });
  if (!grid.length) return { rows: [], errors: ["The sheet is empty."] };
  const header = grid[0].map(h => String(h).trim().toLowerCase());
  const col = key => header.findIndex(h => ALIASES[key].includes(h));
  return kind === "bulk" ? parseBulk(grid, col) : parseSkuList(grid, col);
}

const cell = (line, i) => (i >= 0 ? String(line[i] ?? "").trim() : "");

// One row per SKU
function parseSkuList(grid, col) {
  const c = { sku: col("skuCode"), count: col("expectedImages"), link: col("filesLink"), notes: col("notes") };
  if (c.sku < 0 || c.count < 0) {
    return { rows: [], errors: ['The first row must have "SKU code" and "Image count" columns. Download the template.'] };
  }
  const rows = [];
  const errors = [];
  const seen = new Set();
  grid.slice(1).forEach((line, i) => {
    const rowNo = i + 2;
    const skuCode = normSku(cell(line, c.sku));
    const countRaw = cell(line, c.count);
    if (!skuCode && !countRaw) return;
    if (!skuCode) return errors.push(`Row ${rowNo}: SKU code is empty.`);
    if (seen.has(skuCode)) return errors.push(`Row ${rowNo}: SKU ${skuCode} appears twice.`);
    const n = Number(countRaw);
    if (!Number.isInteger(n) || n < 1 || n > MAX_IMAGES_PER_SKU) {
      return errors.push(`Row ${rowNo}: image count for ${skuCode} must be a whole number from 1 to ${MAX_IMAGES_PER_SKU}.`);
    }
    const link = cell(line, c.link);
    if (link && !/^https?:\/\//i.test(link)) return errors.push(`Row ${rowNo}: files link for ${skuCode} must start with https://`);
    seen.add(skuCode);
    rows.push({ skuCode, expectedImages: n, referenceLink: link, notes: cell(line, c.notes), attachments: [] });
  });
  if (!rows.length && !errors.length) errors.push("No SKU rows found under the header.");
  return { rows, errors };
}

// One row per image; rows with the same SKU code become one SKU
function parseBulk(grid, col) {
  const c = { sku: col("skuCode"), link: col("imageLink"), notes: col("notes") };
  if (c.sku < 0 || c.link < 0) {
    return { rows: [], errors: ['The first row must have "SKU code" and "Image link" columns. Download the template.'] };
  }
  const groups = new Map();
  const errors = [];
  grid.slice(1).forEach((line, i) => {
    const rowNo = i + 2;
    const skuCode = normSku(cell(line, c.sku));
    const link = cell(line, c.link);
    if (!skuCode && !link) return;
    if (!skuCode) return errors.push(`Row ${rowNo}: SKU code is empty.`);
    if (!link) return errors.push(`Row ${rowNo}: image link for ${skuCode} is empty.`);
    const g = groups.get(skuCode) || { skuCode, links: [], notes: new Set() };
    const isUrl = /^https?:\/\//i.test(link);
    g.links.push({ id: "", name: isUrl ? `Image ${g.links.length + 1}` : link, link: isUrl ? link : "", size: 0 });
    const note = cell(line, c.notes);
    if (note) g.notes.add(note);
    groups.set(skuCode, g);
  });

  const rows = [...groups.values()].map(g => ({
    skuCode: g.skuCode,
    expectedImages: g.links.length,
    referenceLink: "",
    notes: [...g.notes].slice(0, 5).join("; ").slice(0, 1000),
    attachments: g.links.filter(l => l.link)
  }));
  rows.filter(r => r.expectedImages > MAX_IMAGES_PER_SKU)
    .forEach(r => errors.push(`SKU ${r.skuCode} has ${r.expectedImages} images; the limit is ${MAX_IMAGES_PER_SKU}.`));
  if (!rows.length && !errors.length) errors.push("No image rows found under the header.");
  return { rows, errors };
}