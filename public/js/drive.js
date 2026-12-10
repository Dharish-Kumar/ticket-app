// Google Drive API helpers (Shared Drives). Files go straight from the browser to Drive.
import { getGoogleToken as getDriveToken, invalidateGoogleToken as invalidateDriveToken } from "./auth.js";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD_API = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const SIMPLE_LIMIT = 5 * 1024 * 1024;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const backoff = a => Math.min(30000, 1000 * 2 ** a) + Math.random() * 1000;
const escQ = s => String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'");

export const folderLink = id => `https://drive.google.com/drive/folders/${id}`;
export const fileLink = id => `https://drive.google.com/file/d/${id}/view`;
export const isFolder = item => item.mimeType === FOLDER_MIME;

async function apiError(res) {
  let msg = `Google Drive error ${res.status}`;
  try {
    const j = await res.json();
    if (j?.error?.message) msg = j.error.message;
  } catch { /* ignore */ }
  const err = new Error(msg);
  err.status = res.status;
  return err;
}

async function isRateLimit(res) {
  try {
    const j = await res.json();
    return /rateLimit/i.test(j?.error?.errors?.[0]?.reason || "");
  } catch {
    return false;
  }
}

async function driveFetch(url, options = {}, retries = 5) {
  for (let attempt = 0; ; attempt++) {
    const token = await getDriveToken();
    let res;
    try {
      res = await fetch(url, { ...options, headers: { ...(options.headers || {}), Authorization: `Bearer ${token}` } });
    } catch (err) {
      if (attempt >= retries) throw new Error("Network error: " + err.message);
      await sleep(backoff(attempt));
      continue;
    }
    if (res.ok) return res;
    if (res.status === 401) {
      invalidateDriveToken();
      if (attempt >= retries) throw await apiError(res);
      continue;
    }
    const retryable = res.status === 429 || res.status >= 500 ||
      (res.status === 403 && await isRateLimit(res.clone()));
    if (retryable && attempt < retries) {
      await sleep(backoff(attempt));
      continue;
    }
    throw await apiError(res);
  }
}

export async function createFolder(name, parentId) {
  const res = await driveFetch(`${API}/files?supportsAllDrives=true&fields=id,name,webViewLink`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parentId] })
  });
  const f = await res.json();
  return { id: f.id, name: f.name, link: f.webViewLink || folderLink(f.id) };
}

export async function findChildFolder(name, parentId) {
  const q = `name = '${escQ(name)}' and '${escQ(parentId)}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const url = `${API}/files?q=${encodeURIComponent(q)}&corpora=allDrives&supportsAllDrives=true` +
    `&includeItemsFromAllDrives=true&fields=files(id,name,webViewLink)&pageSize=1`;
  const f = (await (await driveFetch(url)).json()).files?.[0];
  return f ? { id: f.id, name: f.name, link: f.webViewLink || folderLink(f.id) } : null;
}

export async function findOrCreateFolder(name, parentId) {
  return (await findChildFolder(name, parentId)) || createFolder(name, parentId);
}

// base, base_v2, base_v3 … whichever doesn't exist yet
export async function createUniqueFolder(baseName, parentId) {
  let name = baseName;
  let v = 2;
  while (await findChildFolder(name, parentId)) name = `${baseName}_v${v++}`;
  return createFolder(name, parentId);
}

// A Google Sheet's first tab as CSV text (needs the person to have access to the sheet)
export async function exportGoogleSheetCsv(sheetId) {
  const res = await driveFetch(`${API}/files/${encodeURIComponent(sheetId)}/export?mimeType=text%2Fcsv&supportsAllDrives=true`);
  return res.text();
}

export async function listChildren(folderId) {
  const q = `'${escQ(folderId)}' in parents and trashed = false`;
  const fields = "nextPageToken,files(id,name,mimeType,size,thumbnailLink,webViewLink)";
  let all = [];
  let pageToken = "";
  do {
    const url = `${API}/files?q=${encodeURIComponent(q)}&corpora=allDrives&supportsAllDrives=true` +
      `&includeItemsFromAllDrives=true&pageSize=1000&orderBy=folder,name_natural` +
      `&fields=${encodeURIComponent(fields)}` + (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
    const data = await (await driveFetch(url)).json();
    all = all.concat(data.files || []);
    pageToken = data.nextPageToken || "";
  } while (pageToken);
  return all;
}

export async function uploadFile(file, parentId, name = file.name) {
  const meta = { name, parents: [parentId] };
  const type = file.type || "application/octet-stream";
  const fields = "fields=id,name,webViewLink";
  const done = f => ({ id: f.id, name: f.name, link: f.webViewLink || fileLink(f.id), size: file.size });

  if (file.size <= SIMPLE_LIMIT) {
    const boundary = "req" + Math.random().toString(36).slice(2);
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n`,
      `--${boundary}\r\nContent-Type: ${type}\r\n\r\n`, file, `\r\n--${boundary}--`
    ]);
    const res = await driveFetch(`${UPLOAD_API}?uploadType=multipart&supportsAllDrives=true&${fields}`, {
      method: "POST",
      headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
      body
    });
    return done(await res.json());
  }

  for (let attempt = 0; ; attempt++) {
    try {
      const init = await driveFetch(`${UPLOAD_API}?uploadType=resumable&supportsAllDrives=true&${fields}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": type,
          "X-Upload-Content-Length": String(file.size)
        },
        body: JSON.stringify(meta)
      });
      const location = init.headers.get("Location");
      if (!location) throw new Error("Drive didn't return an upload address.");
      const res = await driveFetch(location, { method: "PUT", headers: { "Content-Type": type }, body: file }, 0);
      return done(await res.json());
    } catch (err) {
      const retryable = !err.status || [401, 403, 404, 410, 429].includes(err.status) || err.status >= 500;
      if (!retryable || attempt >= 3) throw err;
      await sleep(backoff(attempt));
    }
  }
}