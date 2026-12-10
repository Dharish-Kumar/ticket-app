// HTML for activity emails. Plain tables + inline styles so Gmail and Outlook show it the same.

const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[c]));

const STATUS = {
  open: ["Open", "#DBEAFE", "#1E40AF"],
  in_progress: ["In progress", "#FEF3C7", "#92400E"],
  on_hold: ["On hold", "#FFE4E6", "#9F1239"],
  completed: ["Completed", "#D1FAE5", "#065F46"]
};

const HEADLINE = {
  created: "New image editing request",
  started: "Work started",
  partial_delivery: "Partial delivery: request on hold",
  on_hold: "Request put on hold",
  resumed: "Work resumed",
  edited: "Request updated",
  completed: "Request completed",
  archived: "Request deleted",
  restored: "Request restored"
};

const istTime = ts => {
  const d = ts?.toDate ? ts.toDate() : new Date();
  return d.toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit"
  }) + " IST";
};

const button = (href, label, primary) => href
  ? `<a href="${esc(href)}" style="display:inline-block;padding:10px 18px;margin:4px 8px 4px 0;border-radius:8px;` +
    `font-weight:600;font-size:14px;text-decoration:none;${primary
      ? "background:#2563EB;color:#ffffff;"
      : "background:#ffffff;color:#2563EB;border:1px solid #2563EB;"}">${esc(label)}</a>`
  : "";

const row = (label, value) => value
  ? `<tr><td style="padding:6px 12px 6px 0;color:#64748B;font-size:13px;white-space:nowrap;vertical-align:top">${esc(label)}</td>` +
    `<td style="padding:6px 0;color:#0F172A;font-size:14px">${value}</td></tr>`
  : "";

export function renderEmail({ requestId, req, hist, skus, appUrl }) {
  const [label, bg, fg] = STATUS[req.status] || STATUS.open;
  const badge = `<span style="background:${bg};color:${fg};padding:3px 10px;border-radius:999px;font-size:12px;font-weight:600">${label}</span>`;
  const progress = `${req.skusDelivered || 0} of ${req.skuCount} SKUs · ${req.imagesDelivered || 0} of ${req.imageCount} images`;
  const requestLink = appUrl ? `${appUrl.replace(/\/$/, "")}/?request=${encodeURIComponent(requestId)}` : "";

  const comment = hist.comment
    ? `<div style="margin:16px 0;padding:12px 14px;background:#FFF7ED;border-left:4px solid #F59E0B;border-radius:6px;font-size:14px;color:#0F172A">` +
      `<div style="font-size:12px;color:#92400E;font-weight:600;margin-bottom:4px">Comment from ${esc(hist.byName)}</div>` +
      `${esc(hist.comment).replace(/\n/g, "<br>")}</div>`
    : "";

  const changes = hist.event === "edited" && hist.after && Object.keys(hist.after).length
    ? `<div style="margin:12px 0;font-size:13px;color:#0F172A">` + Object.keys(hist.after).map(k =>
        `<div><b>${esc(k)}</b>: <s style="color:#94A3B8">${esc(hist.before?.[k] ?? "—")}</s> → ${esc(hist.after[k] ?? "—")}</div>`
      ).join("") + `</div>`
    : "";

  const mismatch = hist.details?.mismatches?.length
    ? `<div style="font-size:13px;color:#92400E;margin:8px 0">Image count differs for: ${esc(hist.details.mismatches.join(", "))}</div>`
    : "";

  const skuTable = skus.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:16px 0;font-size:13px">` +
      `<tr style="background:#F8FAFC">` +
      ["SKU code", "Expected", "Delivered", "Status"].map(h =>
        `<th align="left" style="padding:8px 10px;border-bottom:1px solid #E2E8F0;color:#64748B;font-weight:600">${h}</th>`).join("") +
      `</tr>` +
      skus.map(s => `<tr>` +
        `<td style="padding:7px 10px;border-bottom:1px solid #E2E8F0;font-family:monospace">${esc(s.skuCode)}</td>` +
        `<td style="padding:7px 10px;border-bottom:1px solid #E2E8F0">${s.expectedImages}</td>` +
        `<td style="padding:7px 10px;border-bottom:1px solid #E2E8F0">${s.deliveredImages || 0}</td>` +
        `<td style="padding:7px 10px;border-bottom:1px solid #E2E8F0;color:${s.status === "delivered" ? "#065F46" : "#92400E"}">` +
        `${s.status === "delivered" ? "Delivered" : "Pending"}</td></tr>`).join("") +
      `</table>` +
      (req.skuCount > skus.length
        ? `<div style="font-size:12px;color:#64748B">Showing the first ${skus.length} of ${req.skuCount} SKUs. Open the request to see all.</div>`
        : "")
    : "";

  return `<!DOCTYPE html><html><body style="margin:0;background:#F8FAFC;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F8FAFC;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:640px;background:#ffffff;border:1px solid #E2E8F0;border-radius:12px">
<tr><td style="padding:24px 28px">
  <div style="font-size:12px;color:#64748B;text-transform:uppercase;letter-spacing:.5px">${esc(req.name)}</div>
  <h1 style="margin:6px 0 4px;font-size:20px;color:#0F172A">${esc(HEADLINE[hist.event] || "Request update")}</h1>
  <div style="font-size:14px;color:#334155;margin-bottom:16px">${esc(hist.message)}</div>
  <table role="presentation" cellpadding="0" cellspacing="0">
    ${row("By", `${esc(hist.byName)} (${esc(hist.byEmail)})`)}
    ${row("When", esc(istTime(hist.at)))}
    ${row("Status", badge)}
    ${row("Progress", esc(progress))}
    ${row("Subject", esc(req.subject))}
    ${row("Due date", esc(req.dueDate || ""))}
    ${row("Priority", esc(req.priority || "normal"))}
    ${row("Editor", req.assignedTo ? `${esc(req.assignedTo.name)} (${esc(req.assignedTo.email)})` : "")}
  </table>
  ${comment}${changes}${mismatch}${skuTable}
  <div style="margin-top:16px">
    ${button(requestLink, "Open request", true)}
    ${button(req.output?.folderLink, "Open output folder", false)}
    ${button(req.requestFolder?.link, "Request files", false)}
  </div>
</td></tr></table>
<div style="font-size:11px;color:#94A3B8;margin-top:12px">Sent automatically by the Image Editing Request app on behalf of the person named above.</div>
</td></tr></table></body></html>`;
}