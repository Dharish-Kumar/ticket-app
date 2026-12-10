// Request lifecycle: every change is written together with a history entry.
// firestore.rules checks each change (role, status, who is assigned).
import {
  db, collection, doc, getDocs, runTransaction, writeBatch, serverTimestamp, deleteField
} from "./firebase.js";
import { MAX_SKUS, MAX_SKUS_PER_UPLOAD, MAX_IMAGES_PER_SKU } from "./config.js";
import { normSku } from "./ui.js";

const PRIORITIES = ["normal", "high", "urgent"];
const now = serverTimestamp;
const historyCol = id => collection(db, "requests", id, "history");
export const skuDocId = code => normSku(code).replace(/\//g, "_").slice(0, 400) || "_";

const entry = (user, event, message, extra = {}) => ({
  event, message, byEmail: user.email, byName: user.name, at: now(), ...extra
});

/* ---------- validation ---------- */
export function cleanFields(f) {
  const name = String(f.name || "").trim();
  const subject = String(f.subject || "").trim();
  const instructions = String(f.instructions || "").trim();
  if (!name) throw new Error("Enter a request name (SKU code or brand name).");
  if (!subject) throw new Error("Enter a subject.");
  if (!instructions) throw new Error("Enter the instructions.");
  if (f.dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(f.dueDate)) throw new Error("Due date must be a date.");
  return {
    name: name.slice(0, 120),
    nameLower: name.slice(0, 120).toLowerCase(),
    subject: subject.slice(0, 200),
    instructions: instructions.slice(0, 5000),
    priority: PRIORITIES.includes(f.priority) ? f.priority : "normal",
    dueDate: f.dueDate || null
  };
}

export function cleanSkus(rows) {
  if (!rows?.length) throw new Error("Add at least one SKU.");
  if (rows.length > MAX_SKUS) throw new Error(`At most ${MAX_SKUS} SKUs per request.`);
  const seen = new Set();
  return rows.map(r => {
    const skuCode = normSku(r.skuCode);
    if (!skuCode) throw new Error("Every SKU row needs a SKU code.");
    if (seen.has(skuCode)) throw new Error(`SKU ${skuCode} appears twice.`);
    seen.add(skuCode);
    const n = Number(r.expectedImages);
    if (!Number.isInteger(n) || n < 1 || n > MAX_IMAGES_PER_SKU) throw new Error(`Image count for ${skuCode} must be a whole number from 1 to ${MAX_IMAGES_PER_SKU}.`);
    return {
      skuCode,
      expectedImages: n,
      notes: String(r.notes || "").trim().slice(0, 1000),
      referenceLink: String(r.referenceLink || "").trim().slice(0, 500),
      attachments: (r.attachments || []).filter(a => a.link).map(a => ({ id: a.id || "", name: a.name || "", link: a.link, size: Number(a.size) || 0 }))
    };
  });
}

async function commitChunks(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const batch = writeBatch(db);
    ops.slice(i, i + 400).forEach(op => op(batch));
    await batch.commit();
  }
}

/* ---------- Admin: raise ---------- */
export async function createRequest(user, fields, skuRows, { excel = null, requestFolder = null } = {}) {
  const f = cleanFields(fields);
  const skus = cleanSkus(skuRows);
  const imageCount = skus.reduce((s, r) => s + r.expectedImages, 0);
  const ref = doc(collection(db, "requests"));
  const hRef = doc(historyCol(ref.id));

  await commitChunks([
    b => b.set(ref, {
      ...f,
      status: "open", holdReason: "", archived: false,
      skuCount: skus.length, imageCount, skusDelivered: 0, imagesDelivered: 0,
      skuCodes: skus.map(s => s.skuCode),
      excel, requestFolder,
      createdBy: { email: user.email, name: user.name },
      assignedTo: null, output: null, emailThread: null,
      createdAt: now(), updatedAt: now()
    }),
    ...skus.map(s => b => b.set(doc(db, "requests", ref.id, "skus", skuDocId(s.skuCode)), {
      ...s, deliveredImages: 0, status: "pending", deliveredBy: null, deliveredAt: null, outputFolderId: null
    })),
    b => b.set(hRef, entry(user, "created",
      `Raised the request with ${skus.length} SKU${skus.length === 1 ? "" : "s"} and ${imageCount} images`,
      { details: { skuCount: skus.length, imageCount } }))
  ]);
  return { id: ref.id, historyId: hRef.id };
}

/* ---------- Admin: edit (Open or On hold) ---------- */
export async function updateRequest(user, req, fields, skuRows, { requestFolder } = {}) {
  if (req.archived) throw new Error("Restore the request before editing it.");
  if (!["open", "on_hold"].includes(req.status)) throw new Error("Only Open or On hold requests can be edited.");
  const f = cleanFields(fields);
  const next = cleanSkus(skuRows);
  const ref = doc(db, "requests", req.id);

  const before = {}, after = {};
  for (const k of ["name", "subject", "instructions", "priority", "dueDate"]) {
    if ((f[k] ?? null) !== (req[k] ?? null)) { before[k] = req[k] ?? null; after[k] = f[k] ?? null; }
  }

  const existingSnap = await getDocs(collection(db, "requests", req.id, "skus"));
  const existing = new Map(existingSnap.docs.map(d => [d.data().skuCode, { ref: d.ref, ...d.data() }]));
  const nextCodes = new Set(next.map(s => s.skuCode));
  const ops = [];
  const changes = { added: [], removed: [], changed: [] };

  for (const [code, old] of existing) {
    if (nextCodes.has(code)) continue;
    if (old.status === "delivered") throw new Error(`SKU ${code} is already delivered and can't be removed.`);
    changes.removed.push(code);
    ops.push(b => b.delete(old.ref));
  }
  for (const s of next) {
    const old = existing.get(s.skuCode);
    if (!old) {
      changes.added.push(s.skuCode);
      ops.push(b => b.set(doc(db, "requests", req.id, "skus", skuDocId(s.skuCode)), {
        ...s, deliveredImages: 0, status: "pending", deliveredBy: null, deliveredAt: null, outputFolderId: null
      }));
    } else if (old.status !== "delivered" && (
      old.expectedImages !== s.expectedImages || (old.notes || "") !== s.notes ||
      (old.referenceLink || "") !== s.referenceLink ||
      JSON.stringify(old.attachments || []) !== JSON.stringify(s.attachments)
    )) {
      changes.changed.push(s.skuCode);
      ops.push(b => b.update(old.ref, {
        expectedImages: s.expectedImages, notes: s.notes, referenceLink: s.referenceLink, attachments: s.attachments
      }));
    }
  }

  const skuSummary = [
    changes.added.length && `${changes.added.length} SKU(s) added`,
    changes.removed.length && `${changes.removed.length} removed`,
    changes.changed.length && `${changes.changed.length} changed`
  ].filter(Boolean).join(", ");
  const changedFields = Object.keys(after);
  if (!changedFields.length && !skuSummary && !requestFolder) return null;

  const imageCount = next.reduce((sum, s) => {
    const old = existing.get(s.skuCode);
    return sum + (old?.status === "delivered" ? old.expectedImages : s.expectedImages);
  }, 0);
  ops.push(b => b.update(ref, {
    ...f,
    skuCount: next.length,
    imageCount,
    skuCodes: next.map(s => s.skuCode),
    ...(requestFolder ? { requestFolder } : {}),
    updatedAt: now()
  }));
  const hRef = doc(historyCol(req.id));
  const parts = [changedFields.length && `changed ${changedFields.join(", ")}`, skuSummary].filter(Boolean);
  ops.push(b => b.set(hRef, entry(user, "edited", `Edited the request: ${parts.join("; ") || "attachments added"}`,
    { before, after, details: changes })));
  await commitChunks(ops);
  return { historyId: hRef.id };
}

/* ---------- Status changes (transactions: safe when two people click at once) ---------- */
async function transition(id, check, update, historyFn) {
  const ref = doc(db, "requests", id);
  const hRef = doc(historyCol(id));
  await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error("Request not found.");
    const req = snap.data();
    check(req);
    tx.update(ref, { ...update(req), updatedAt: now() });
    tx.set(hRef, historyFn(req));
  });
  return { historyId: hRef.id };
}

const assigned = (req, user) => req.assignedTo?.email === user.email;

export const startWork = (user, id) => transition(id,
  req => {
    if (req.archived) throw new Error("This request was deleted.");
    if (req.status !== "open") throw new Error("Someone already started this request.");
  },
  () => ({ status: "in_progress", assignedTo: { email: user.email, name: user.name }, startedAt: now() }),
  () => entry(user, "started", "Started work on the request"));

export const holdRequest = (user, id, reason) => transition(id,
  req => {
    if (!reason?.trim()) throw new Error("Write why the request is on hold.");
    if (req.status !== "in_progress") throw new Error("Only an In progress request can be put on hold.");
    if (!user.isAdmin && !assigned(req, user) && req.createdBy?.email !== user.email) throw new Error("Only the assigned editor, the requester or an admin can do this.");
  },
  () => ({ status: "on_hold", holdReason: reason.trim().slice(0, 1000), heldAt: now() }),
  () => entry(user, "on_hold", "Put the request on hold", { comment: reason.trim().slice(0, 1000) }));

export const resumeRequest = (user, id) => transition(id,
  req => {
    if (req.archived) throw new Error("Restore the request first.");
    if (req.status !== "on_hold") throw new Error("Only an On hold request can be resumed.");
    if (!user.isAdmin && !assigned(req, user) && req.createdBy?.email !== user.email) throw new Error("Only the assigned editor, the requester or an admin can do this.");
  },
  () => ({ status: "in_progress", holdReason: "" }),
  () => entry(user, "resumed", "Resumed work on the request"));

export const archiveRequest = (user, id) => transition(id,
  req => {
    if (req.archived) throw new Error("Already deleted.");
    if (req.status === "in_progress") throw new Error("An editor is working on this request. Put it on hold first.");
  },
  () => ({ archived: true, archivedAt: now(), archivedBy: user.email }),
  () => entry(user, "archived", "Deleted the request (archived). Drive files are kept"));

export const restoreRequest = (user, id) => transition(id,
  req => {
    if (!req.archived) throw new Error("This request isn't deleted.");
    const at = req.archivedAt?.toMillis?.() || 0;
    if (Date.now() - at > 30 * 864e5) throw new Error("Requests can be restored within 30 days of deleting.");
  },
  () => ({ archived: false, archivedAt: deleteField(), archivedBy: deleteField() }),
  () => entry(user, "restored", "Restored the request"));

/* ---------- Editor: record an upload (all SKUs → Completed, some → On hold) ---------- */
export async function recordUpload(user, id, { folder, delivered, comment }) {
  if (!delivered.length) throw new Error("Nothing was uploaded.");
  if (delivered.length > MAX_SKUS_PER_UPLOAD) throw new Error(`Upload at most ${MAX_SKUS_PER_UPLOAD} SKUs at a time.`);
  const ref = doc(db, "requests", id);
  const hRef = doc(historyCol(id));
  const note = String(comment || "").trim().slice(0, 2000);

  const result = await runTransaction(db, async tx => {
    const snap = await tx.get(ref);
    const req = snap.data();
    if (!req) throw new Error("Request not found.");
    if (req.archived) throw new Error("This request was deleted.");
    if (req.status !== "in_progress") throw new Error("Resume the request before uploading.");
    if (!assigned(req, user)) throw new Error("Only the assigned editor can upload.");

    const skuRefs = delivered.map(d => doc(db, "requests", id, "skus", skuDocId(d.skuCode)));
    const skuSnaps = await Promise.all(skuRefs.map(r => tx.get(r)));
    skuSnaps.forEach((s, i) => {
      if (!s.exists()) throw new Error(`SKU ${delivered[i].skuCode} isn't part of this request.`);
      if (s.data().status === "delivered") throw new Error(`SKU ${delivered[i].skuCode} is already delivered.`);
    });

    const files = delivered.reduce((s, d) => s + d.files, 0);
    const bytes = delivered.reduce((s, d) => s + d.bytes, 0);
    const skusDelivered = (req.skusDelivered || 0) + delivered.length;
    const imagesDelivered = (req.imagesDelivered || 0) + files;
    const remaining = req.skuCount - skusDelivered;
    const done = remaining <= 0;
    if (!done && !note) throw new Error("Some SKUs are still pending. Add a comment explaining the hold.");
    const mismatches = delivered
      .map((d, i) => ({ code: d.skuCode, got: d.files, expected: skuSnaps[i].data().expectedImages }))
      .filter(m => m.got !== m.expected)
      .map(m => `${m.code}: ${m.got} of ${m.expected}`);

    skuRefs.forEach((r, i) => tx.update(r, {
      status: "delivered",
      deliveredImages: delivered[i].files,
      deliveredBy: { email: user.email, name: user.name },
      deliveredAt: now(),
      outputFolderId: delivered[i].folderId
    }));

    tx.update(ref, {
      status: done ? "completed" : "on_hold",
      holdReason: done ? "" : note,
      skusDelivered,
      imagesDelivered,
      output: {
        folderId: folder.id,
        folderName: folder.name,
        folderLink: folder.link,
        fileCount: (req.output?.fileCount || 0) + files,
        totalBytes: (req.output?.totalBytes || 0) + bytes,
        uploads: (req.output?.uploads || 0) + 1,
        lastUploadAt: now(),
        lastUploadBy: { email: user.email, name: user.name }
      },
      updatedAt: now(),
      ...(done ? { completedAt: now() } : { heldAt: now() })
    });

    const progress = `${skusDelivered} of ${req.skuCount} SKUs, ${imagesDelivered} of ${req.imageCount} images`;
    tx.set(hRef, entry(user, done ? "completed" : "partial_delivery",
      done
        ? `Uploaded the last ${delivered.length} SKU(s) (${files} images). The request is Completed: ${progress}`
        : `Uploaded ${delivered.length} SKU(s) (${files} images) and put the request on hold: ${progress}`,
      { comment: note, folderLink: folder.link, details: { skus: delivered.map(d => d.skuCode), files, bytes, remaining, mismatches } }));
    return { status: done ? "completed" : "on_hold", remaining };
  });
  return { ...result, historyId: hRef.id };
}