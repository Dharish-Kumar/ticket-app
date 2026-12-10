// =========================================================
//  CONFIG: the only JS file you edit
//  (also edit the two marked lines at the top of firestore.rules)
// =========================================================

// Firebase console → Project settings → General → Your apps → Web app → Config
export const firebaseConfig = {
  apiKey: "AIzaSyDLFAwkZIkz3vv-uDlHkz6tvzL3XFyH0QQ",
  authDomain: "imageediting-ticketing-system.firebaseapp.com",
  projectId: "imageediting-ticketing-system",
  storageBucket: "imageediting-ticketing-system.firebasestorage.app",
  messagingSenderId: "317013757505",
  appId: "1:317013757505:web:9213bbf7d58847339740c0",
  measurementId: "G-PNDRD738PS"
};

// Google Cloud → Google Auth Platform → Clients → Web client → Client ID
export const GOOGLE_CLIENT_ID = "317013757505-m4h2j6bn5sa5q511u9bhg3q90cqk2jo5.apps.googleusercontent.com";

// Only accounts from this domain can sign in
export const ALLOWED_DOMAIN = "bigbasket.com";

// Always admins (can add other people on the Users page). Same list as in firestore.rules.
export const BOOTSTRAP_ADMINS = ["dharishkumar.k@bigbasket.com"];

// Shared Drive folder IDs: the last part of https://drive.google.com/drive/folders/<ID>
export const DRIVE_REQUESTS_FOLDER_ID = "16CCQW8ratrBeUed4eUzVfzDrc6_DRMMD"; // Excel sheets + reference files
export const DRIVE_OUTPUT_FOLDER_ID = "1y7m04VRxxcN5eu4Dx7vFdbl4MozgmgHv";     // finished images (change each quarter)

// ---------- Email ----------
// Which steps send an email in the request's thread
export const EMAIL_EVENTS = [
  "created", "started", "partial_delivery", "on_hold", "resumed",
  "edited", "completed", "archived", "restored"
];
// Extra people always copied on every email (optional)
export const EMAIL_CC = [];

// ---------- Upload rules ----------
// Output uploads (finished work)
export const ALLOWED_EXTENSIONS = [
  "jpg", "jpeg", "png", "webp", "svg", "mp4", "pdf", "doc", "docx",
  "tif", "tiff", "psd", "psb", "heic", "gif", "bmp", "ai", "eps",
  "cr2", "cr3", "nef", "arw", "dng", "raf", "orf", "rw2"
];
// Request attachments (SKU files + bulk upload)
export const ATTACHMENT_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "svg", "mp4", "pdf", "doc", "docx"];
export const ATTACHMENT_ACCEPT = ATTACHMENT_EXTENSIONS.map(e => "." + e).join(",");

export const ARCHIVE_EXTENSIONS = ["zip", "rar", "7z", "tar", "gz", "tgz", "bz2", "xz"];
export const IGNORED_FILES = [".ds_store", "thumbs.db", "desktop.ini"];
export const UPLOAD_CONCURRENCY = 5;
export const MAX_SKUS_PER_UPLOAD = 450;
export const MAX_SKUS = 2000;
export const MAX_MANUAL_SKUS = 10;        // "Add manually" tab
export const MAX_IMAGES_PER_SKU = 5000;   // bulk upload: one SKU with many images
export const PAGE_SIZE = 50;
