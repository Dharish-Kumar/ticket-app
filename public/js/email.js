// Activity emails, sent from the signed-in person's own Gmail.
// All emails of one request stay in ONE thread: same subject + In-Reply-To/References
// pointing at the first email's Message-ID.
import { db, doc, getDoc, getDocs, collection, query, orderBy, limit, updateDoc } from "./firebase.js";
import { currentToken, gmailAllowed, getUser } from "./auth.js";
import { EMAIL_EVENTS, EMAIL_CC } from "./config.js";
import { renderEmail } from "./email-template.js";
import { toast } from "./ui.js";

/** After a saved change: wait for the Google token asked for at the click, then email. */
export async function emailAfter(requestId, historyId, tokenPromise) {
  if (!historyId) return;
  try { await tokenPromise; } catch { /* handled below: no token → failed */ }
  const result = await notify(requestId, historyId);
  if (result === "failed") toast("Saved, but the email couldn't be sent. Use Resend email in History.", "error", 7000);
}

const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const SKU_EVENTS = ["created", "edited", "partial_delivery", "completed"];

function b64utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const b64url = s => b64utf8(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const encodeHeader = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${b64utf8(s)}?=`);

function buildMime({ fromName, from, to, cc, subject, html, inReplyTo }) {
  const headers = [
    `From: ${encodeHeader(fromName)} <${from}>`,
    `To: ${to.join(", ")}`,
    cc.length ? `Cc: ${cc.join(", ")}` : null,
    `Subject: ${encodeHeader(subject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    inReplyTo ? `In-Reply-To: ${inReplyTo}` : null,
    inReplyTo ? `References: ${inReplyTo}` : null
  ].filter(Boolean);
  return b64url(headers.join("\r\n") + "\r\n\r\n" + b64utf8(html).replace(/.{1,76}/g, "$&\r\n"));
}

async function gmail(path, init = {}) {
  const token = currentToken();
  if (!token) throw new Error("Google permission expired. Use Resend email in History.");
  const res = await fetch(GMAIL + path, {
    ...init,
    headers: { ...(init.headers || {}), Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body?.error?.message || `Gmail error ${res.status}`);
  return body;
}

/** Send the email for one history entry. Never throws: the result is saved on the entry. */
export async function notify(requestId, historyId, { force = false } = {}) {
  const me = getUser();
  const reqRef = doc(db, "requests", requestId);
  const histRef = doc(db, "requests", requestId, "history", historyId);
  try {
    const [reqSnap, histSnap] = await Promise.all([getDoc(reqRef), getDoc(histRef)]);
    const req = reqSnap.data();
    const hist = histSnap.data();
    if (!req || !hist) return "missing";
    if (!force && !EMAIL_EVENTS.includes(hist.event)) return "off";
    if (!gmailAllowed()) throw new Error("Gmail permission wasn't granted. Sign in again and allow sending email.");

    const skus = SKU_EVENTS.includes(hist.event)
      ? (await getDocs(query(collection(reqRef, "skus"), orderBy("skuCode"), limit(300)))).docs.map(d => d.data())
      : [];
    const to = [req.createdBy?.email].filter(Boolean);
    const cc = [...new Set([req.assignedTo?.email, ...EMAIL_CC].map(e => String(e || "").toLowerCase()))]
      .filter(e => e && !to.includes(e));
    const thread = req.emailThread;
    const subject = thread?.subject || `[Image Request] ${req.name} - ${req.subject}`;
    const html = renderEmail({ requestId, req, hist, skus, appUrl: location.origin });

    const raw = buildMime({ fromName: me.name, from: me.email, to, cc, subject, html, inReplyTo: thread?.messageId || null });
    const payload = { raw };
    if (thread?.threadId && thread.owner === me.email) payload.threadId = thread.threadId; // same mailbox → same thread id
    const sent = await gmail("/messages/send", { method: "POST", body: JSON.stringify(payload) });

    if (!thread) {
      const msg = await gmail(`/messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`);
      const messageId = (msg.payload?.headers || []).find(h => h.name.toLowerCase() === "message-id")?.value || null;
      await updateDoc(reqRef, { emailThread: { messageId, threadId: sent.threadId, owner: me.email, subject } }).catch(() => {});
    }
    await updateDoc(histRef, { emailStatus: "sent", emailError: "" });
    return "sent";
  } catch (err) {
    await updateDoc(histRef, { emailStatus: "failed", emailError: String(err.message).slice(0, 300) }).catch(() => {});
    return "failed";
  }
}
