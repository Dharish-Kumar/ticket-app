// Entry point: login, top bar, page switching.
import { firebaseConfig, ALLOWED_DOMAIN } from "./config.js";
import { $, show, initials } from "./ui.js";
import { watchAuth, login, logout, initReconnectBar, ROLE_LABEL } from "./auth.js";
import { initDashboard, stopDashboard } from "./dashboard.js";
import { initUsers, stopUsers } from "./users.js";
import { openRequestForm } from "./request-form.js";

initReconnectBar();
$("#loginDomain").textContent = ALLOWED_DOMAIN;

if (firebaseConfig.apiKey.startsWith("PASTE")) {
  show("#loadingView", false);
  show("#loginView", true);
  $("#loginError").textContent = "Setup needed: fill in js/config.js with your Firebase, Google and Drive details.";
  $("#loginBtn").disabled = true;
} else {
  watchAuth(state => {
    show("#loadingView", false);
    show("#loginView", state.status !== "ready");
    show("#appView", state.status === "ready");
    show("#loginForm", state.status === "signedOut");
    show("#noAccess", state.status === "noAccess");

    if (state.status === "ready") {
      setProfile(state.user);
      show("#addRequestBtn", state.user.canRequest);
      show("#navUsers", state.user.isAdmin);
      $("#navRequests").textContent = state.user.isAdmin ? "Requests" : state.user.canRequest ? "My requests" : "My dashboard";
      goTo("requests");
      initDashboard();
    } else {
      stopDashboard();
      stopUsers();
      $("#loginError").textContent = state.error || "";
      if (state.status === "noAccess") $("#noAccessEmail").textContent = state.user.email;
    }
  });
}

$("#loginBtn").addEventListener("click", async () => {
  $("#loginError").textContent = "";
  try {
    await login();
  } catch (err) {
    if (["auth/popup-closed-by-user", "auth/cancelled-popup-request"].includes(err.code)) return;
    $("#loginError").textContent = err.code === "auth/unauthorized-domain"
      ? "This web address isn't allowed yet. Add it in Firebase → Authentication → Settings → Authorized domains."
      : err.message;
  }
});
$("#otherAccountBtn").addEventListener("click", logout);

/* ---------- navigation ---------- */
function goTo(page) {
  show("#requestsPage", page === "requests");
  show("#usersPage", page === "users");
  $("#navRequests").classList.toggle("active", page === "requests");
  $("#navUsers").classList.toggle("active", page === "users");
  if (page === "users") initUsers(); else stopUsers();
}
$("#navRequests").addEventListener("click", () => goTo("requests"));
$("#navUsers").addEventListener("click", () => goTo("users"));
$("#addRequestBtn").addEventListener("click", () => { goTo("requests"); openRequestForm(); });

/* ---------- profile ---------- */
function setProfile(user) {
  $("#profileName").textContent = user.name;
  $("#profileEmail").textContent = user.email;
  $("#profileRole").textContent = ROLE_LABEL[user.role] || user.role;
  $("#profileRole").className = `role-pill role-${user.role}`;
  $("#profileInitials").textContent = initials(user.name);
  const img = $("#profileImg");
  show(img, false);
  show("#profileInitials", true);
  if (user.photo) {
    img.onload = () => { show(img, true); show("#profileInitials", false); };
    img.src = user.photo;
  }
}
$("#profileBtn").addEventListener("click", e => { e.stopPropagation(); $("#profileMenu").classList.toggle("hidden"); });
document.addEventListener("click", e => { if (!e.target.closest(".profile")) show("#profileMenu", false); });
$("#logoutBtn").addEventListener("click", () => { show("#profileMenu", false); logout(); });