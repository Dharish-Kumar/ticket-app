// Put an In progress request on hold without uploading (reason required).
import { getUser, ensureGoogleToken } from "./auth.js";
import { modal, toast } from "./ui.js";
import { holdRequest } from "./requests.js";
import { emailAfter } from "./email.js";

export function openHold(req) {
  const m = modal({
    title: `Put on hold · ${req.name}`,
    body: `
      <label class="form-label">Reason *
        <textarea class="input h-reason" rows="4" placeholder="Waiting for reference images for 3 SKUs"></textarea>
      </label>
      <p class="hint">The requester is emailed in this request's thread.</p>
      <p class="error-text h-error"></p>`,
    footer: `<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary h-save">Put on hold</button>`
  });
  m.$(".h-reason").focus();

  m.$(".h-save").addEventListener("click", async () => {
    const reason = m.$(".h-reason").value.trim();
    if (reason.length < 3) { m.$(".h-error").textContent = "Write why the request is on hold."; return; }
    const tokenReady = ensureGoogleToken(); // inside the click, for the email
    tokenReady.catch(() => {});
    m.lock(true);
    m.$(".h-save").disabled = true;
    try {
      const res = await holdRequest(getUser(), req.id, reason);
      toast(`"${req.name}" is on hold.`, "success");
      m.lock(false);
      m.close(true);
      emailAfter(req.id, res.historyId, tokenReady);
    } catch (err) {
      m.$(".h-error").textContent = err.message;
      m.lock(false);
      m.$(".h-save").disabled = false;
    }
  });
}
