// Admin: who can use the app, and their role.
import { db, collection, doc, getDoc, setDoc, onSnapshot, query, orderBy, serverTimestamp } from "./firebase.js";
import { getUser } from "./auth.js";
import { ALLOWED_DOMAIN } from "./config.js";
import { $, esc, toast, formatDate } from "./ui.js";

let unsub = null;
let bound = false;

export function initUsers() {
  bind();
  unsub?.();
  unsub = onSnapshot(query(collection(db, "users"), orderBy("email")), snap => {
    const me = getUser();
    const users = snap.docs.map(d => d.data());
    $("#userBody").innerHTML = users.map(u => {
      const self = u.email === me.email ? "disabled" : "";
      return `
        <tr data-email="${esc(u.email)}">
          <td><div>${esc(u.name || "—")}</div><div class="muted small">${esc(u.email)}</div></td>
          <td><select class="input slim u-role" ${self}>
            <option value="editor" ${u.role === "editor" ? "selected" : ""}>Editor</option>
            <option value="contributor" ${u.role === "contributor" ? "selected" : ""}>Contributor</option>
            <option value="admin" ${u.role === "admin" ? "selected" : ""}>Admin</option>
          </select></td>
          <td><label class="switch"><input type="checkbox" class="u-active" ${u.active ? "checked" : ""} ${self}><span>${u.active ? "Active" : "Removed"}</span></label></td>
          <td class="nowrap">${formatDate(u.lastLogin)}</td>
        </tr>`;
    }).join("");
  }, err => toast("Couldn't load users: " + err.message, "error"));
}

export function stopUsers() { unsub?.(); unsub = null; }

async function save(email, role, active) {
  const me = getUser();
  const ref = doc(db, "users", email);
  const snap = await getDoc(ref);
  await setDoc(ref, {
    email, role, active,
    updatedAt: serverTimestamp(), updatedBy: me.email,
    ...(snap.exists() ? {} : { name: email, photo: "", createdAt: serverTimestamp() })
  }, { merge: true });
}

function bind() {
  if (bound) return;
  bound = true;

  $("#addUserForm").addEventListener("submit", async e => {
    e.preventDefault();
    const email = $("#newUserEmail").value.trim().toLowerCase();
    if (!email.endsWith("@" + ALLOWED_DOMAIN.toLowerCase())) return toast(`Use an @${ALLOWED_DOMAIN} address.`, "error");
    try {
      await save(email, $("#newUserRole").value, true);
      $("#newUserEmail").value = "";
      toast("Person added. They can sign in now.", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  });

  $("#userBody").addEventListener("change", async e => {
    const tr = e.target.closest("tr[data-email]");
    if (!tr) return;
    const role = tr.querySelector(".u-role").value;
    const active = tr.querySelector(".u-active").checked;
    try {
      await save(tr.dataset.email, role, active);
      toast("Saved.", "success");
    } catch (err) {
      toast(err.message, "error");
    }
  });
}