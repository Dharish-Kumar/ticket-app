// Sign-in, roles, and the Google token used for Drive uploads and Gmail emails.
import {
  auth, db, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged,
  doc, getDoc, setDoc, updateDoc, serverTimestamp
} from "./firebase.js";
import { ALLOWED_DOMAIN, BOOTSTRAP_ADMINS, GOOGLE_CLIENT_ID } from "./config.js";
import { $, show } from "./ui.js";

let currentUser = null;
export const ROLES = ["admin", "contributor", "editor"];
export const ROLE_LABEL = { admin: "Admin", contributor: "Contributor", editor: "Editor" };
// { email, name, photo, role, isAdmin, canRequest (raise/edit/delete), canWork (start/upload) }
export const getUser = () => currentUser;

export async function login() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ hd: ALLOWED_DOMAIN, prompt: "select_account" });
  await signInWithPopup(auth, provider);
}

export async function logout() {
  if (window.google?.accounts?.oauth2 && token) google.accounts.oauth2.revoke(token, () => {});
  token = null;
  expiry = 0;
  await signOut(auth);
}

// cb({ status: "signedOut" | "noAccess" | "ready", user?, error? })
export function watchAuth(cb) {
  let pendingError = "";
  onAuthStateChanged(auth, async fbUser => {
    if (!fbUser) {
      currentUser = null;
      cb({ status: "signedOut", error: pendingError });
      pendingError = "";
      return;
    }
    const email = (fbUser.email || "").toLowerCase();
    if (!email.endsWith("@" + ALLOWED_DOMAIN.toLowerCase())) {
      pendingError = `Only @${ALLOWED_DOMAIN} accounts can use this app.`;
      await signOut(auth);
      return;
    }
    const profile = { name: fbUser.displayName || email, photo: fbUser.photoURL || "" };
    try {
      const ref = doc(db, "users", email);
      let snap = await getDoc(ref);
      if (!snap.exists() && BOOTSTRAP_ADMINS.map(e => e.toLowerCase()).includes(email)) {
        await setDoc(ref, { email, role: "admin", active: true, ...profile, createdAt: serverTimestamp(), lastLogin: serverTimestamp() });
        snap = await getDoc(ref);
      }
      const data = snap.data();
      if (!data || !data.active || !ROLES.includes(data.role)) {
        currentUser = null;
        cb({ status: "noAccess", user: { email, ...profile } });
        return;
      }
      updateDoc(ref, { ...profile, lastLogin: serverTimestamp() }).catch(() => {});
      currentUser = {
        email, ...profile, role: data.role,
        isAdmin: data.role === "admin",
        canRequest: ["admin", "contributor"].includes(data.role),
        canWork: ["admin", "editor"].includes(data.role)
      };
      cb({ status: "ready", user: currentUser });
    } catch (err) {
      pendingError = "Couldn't check your access: " + err.message;
      await signOut(auth);
    }
  });
}

/* ---------- Google token: Drive + Gmail (Google Identity Services) ----------
   About an hour per token. Google opens its permission popup only right after a click, so:
   - ensureGoogleToken(): call it FIRST in a click handler (before any await).
   - getGoogleToken(): for long uploads. If expired, shows the Reconnect bar and waits.
   - currentToken(): a valid token or null (emails never wait for a click). */
const SCOPES = [
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.metadata"
];
let client = null;
let token = null;
let expiry = 0;
let gmailOk = false;
let requesting = false;
let waiting = [];

function initClient() {
  if (client) return client;
  if (!window.google?.accounts?.oauth2) throw new Error("Google sign-in is still loading. Try again in a moment.");
  client = google.accounts.oauth2.initTokenClient({
    client_id: GOOGLE_CLIENT_ID,
    scope: SCOPES.join(" "),
    callback: resp => {
      if (resp.error) return settle(new Error(resp.error_description || resp.error));
      token = resp.access_token;
      expiry = Date.now() + (Number(resp.expires_in) || 3600) * 1000;
      gmailOk = google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPES[1], SCOPES[2]);
      if (!google.accounts.oauth2.hasGrantedAllScopes(resp, SCOPES[0])) {
        return settle(new Error("Google Drive access is needed. Click again and tick the Drive permission."));
      }
      settle(null, token);
    },
    error_callback: err => settle(new Error(
      err?.type === "popup_closed" ? "The Google permission window was closed."
        : err?.type === "popup_failed_to_open" ? "The browser blocked the Google popup. Allow popups for this site."
          : "Google access wasn't granted."
    ))
  });
  return client;
}

function settle(err, value) {
  requesting = false;
  show("#reconnectBar", false);
  const list = waiting;
  waiting = [];
  list.forEach(w => (err ? w.reject(err) : w.resolve(value)));
}

const valid = () => token && Date.now() < expiry - 2 * 60 * 1000;
const wait = () => new Promise((resolve, reject) => waiting.push({ resolve, reject }));

function requestToken() {
  if (requesting) return;
  requesting = true;
  try {
    initClient().requestAccessToken({ prompt: "", login_hint: currentUser?.email || "" });
  } catch (err) {
    settle(err);
  }
}

export function ensureGoogleToken() {
  if (valid()) return Promise.resolve(token);
  const p = wait();
  requestToken();
  return p;
}

export function getGoogleToken() {
  if (valid()) return Promise.resolve(token);
  const p = wait();
  if (!requesting) show("#reconnectBar", true);
  return p;
}

export const currentToken = () => (valid() ? token : null);
export const gmailAllowed = () => gmailOk;
export function invalidateGoogleToken() { expiry = 0; }

export function initReconnectBar() {
  $("#reconnectBtn").addEventListener("click", requestToken);
}