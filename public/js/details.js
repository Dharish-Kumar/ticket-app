// Request details: all fields + the SKU list with attachments and delivery status.
import { db, collection, getDocs, query, orderBy } from "./firebase.js";
import { modal, esc, badge, formatDate, formatDay } from "./ui.js";

export async function openDetails(req, act) {
  const link = (href, label) => `<a href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}</a>`;
  const m = modal({
    title: req.name,
    subtitle: esc(req.subject),
    size: "lg",
    body: `
      <dl class="detail-grid">
        <dt>Status</dt><dd>${badge(req.status)}${req.archived ? ` <span class="muted small">· deleted</span>` : ""}</dd>
        ${req.status === "on_hold" && req.holdReason ? `<dt>Hold reason</dt><dd class="pre">${esc(req.holdReason)}</dd>` : ""}
        <dt>Progress</dt><dd>${req.skusDelivered || 0} of ${req.skuCount} SKUs · ${req.imagesDelivered || 0} of ${req.imageCount} images</dd>
        <dt>Priority</dt><dd class="prio prio-${esc(req.priority)}">${esc(req.priority)}</dd>
        <dt>Due date</dt><dd>${formatDay(req.dueDate)}</dd>
        <dt>Raised by</dt><dd>${esc(req.createdBy?.name)} (${esc(req.createdBy?.email)}) · ${formatDate(req.createdAt)}</dd>
        <dt>Editor</dt><dd>${req.assignedTo ? `${esc(req.assignedTo.name)} (${esc(req.assignedTo.email)})` : "—"}</dd>
        <dt>Files</dt><dd class="link-list">
          ${req.excel ? link(req.excel.link, "Excel sheet") : ""}
          ${req.requestFolder ? link(req.requestFolder.link, "Request files") : ""}
          ${req.output ? link(req.output.folderLink, "Output folder") : ""}
          ${req.output ? `<button class="link-btn d-files">View output files</button>` : ""}
          ${!req.excel && !req.requestFolder && !req.output ? "—" : ""}
        </dd>
        <dt>Instructions</dt><dd class="pre">${esc(req.instructions)}</dd>
      </dl>
      <h3 class="section-title">SKUs</h3>
      <div class="d-skus"><div class="spinner"></div></div>`
  });
  m.$(".d-files")?.addEventListener("click", () => { m.close(); act("files", req); });

  try {
    const snap = await getDocs(query(collection(db, "requests", req.id, "skus"), orderBy("skuCode")));
    const skus = snap.docs.map(d => d.data());
    m.$(".d-skus").innerHTML = `
      <div class="table-wrap bordered"><table class="table compact">
        <thead><tr><th>SKU code</th><th>Expected</th><th>Delivered</th><th>Status</th><th>Attachments</th><th>Notes</th></tr></thead>
        <tbody>${skus.map(s => `
          <tr>
            <td class="mono">${esc(s.skuCode)}</td>
            <td>${s.expectedImages}</td>
            <td>${s.deliveredImages || 0}</td>
            <td>${s.status === "delivered" ? `<span class="badge badge-completed">Delivered</span>` : `<span class="badge badge-open">Pending</span>`}</td>
            <td class="nowrap">
              ${(s.attachments || []).slice(0, 3).map(a => `<a class="att-link" href="${esc(a.link)}" target="_blank" rel="noopener" title="${esc(a.name)}">${esc(a.name)}</a>`).join("")}
              ${(s.attachments || []).length > 3 ? `<span class="muted small"> +${s.attachments.length - 3}</span>` : ""}
              ${s.referenceLink ? `<a class="att-link" href="${esc(s.referenceLink)}" target="_blank" rel="noopener">Reference</a>` : ""}
              ${!(s.attachments || []).length && !s.referenceLink ? `<span class="muted">—</span>` : ""}
            </td>
            <td class="clip" title="${esc(s.notes)}">${esc(s.notes || "—")}</td>
          </tr>`).join("")}</tbody>
      </table></div>`;
  } catch (err) {
    m.$(".d-skus").innerHTML = `<p class="error-text">${esc(err.message)}</p>`;
  }
}