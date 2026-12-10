# Image Editing Tickets: setup guide

HTML, CSS and JavaScript + Firebase (login, database, hosting) + Google Shared Drive (files).

```
ticket-app/
├── public/                 ← the website
│   ├── index.html
│   ├── css/style.css
│   └── js/
│       ├── config.js       ← THE ONLY JS FILE YOU EDIT
│       ├── app.js          ← starts everything
│       ├── firebase.js     ← Firebase connection
│       ├── auth.js         ← Google login + Drive permission
│       ├── drive.js        ← Google Drive upload / list
│       ├── tickets.js      ← table, add ticket, start work
│       ├── upload.js       ← folder upload, rename, complete
│       ├── files.js        ← "view files" popup
│       ├── history.js      ← activity history
│       └── ui.js           ← small helpers
├── firestore.rules         ← security (edit your domain here)
├── firestore.indexes.json
└── firebase.json           ← hosting settings
```

Do every step while signed in with your **company Google Workspace account**.

## Step 1: Shared Drive
1. Open drive.google.com → **Shared drives** → **New** → name it `Image Editing`.
2. Inside it, create two folders: `Requests` and `Completed Work`.
3. Open each folder and copy the ID from the address bar
   (`https://drive.google.com/drive/folders/THIS_IS_THE_ID`).
4. Shared drive → **Manage members** → add your employees (or a Google Group) as **Contributor** or **Content manager**.

## Step 2: Firebase project
1. Go to console.firebase.google.com → **Add project** (Spark, the free plan, is fine). Analytics is optional.
2. Project overview → **</>** (Web) → register the app → copy the `firebaseConfig` values.
3. **Build → Authentication → Get started → Google → Enable → Save.**
4. **Build → Firestore Database → Create database** → Production mode → location `asia-south1 (Mumbai)`.

## Step 3: Google Cloud settings (same project)
Go to console.cloud.google.com and select the same project at the top.
1. **APIs & Services → Library** → search **Google Drive API** → **Enable**.
2. **APIs & Services → OAuth consent screen** (Google Auth Platform → Audience): set user type to **Internal**.
   On **Data access**, add the scope `https://www.googleapis.com/auth/drive`.
3. **APIs & Services → Credentials** → open **Web client (auto created by Google Service)**.
   Under **Authorized JavaScript origins** add:
   - `http://localhost:5000`
   - `https://YOUR_PROJECT_ID.web.app`
   - `https://YOUR_PROJECT_ID.firebaseapp.com`

   Save, then copy the **Client ID**.

## Step 4: Fill in the config
- `public/js/config.js`: Firebase config, Client ID, your domain, and the two folder IDs.
- `firestore.rules`: replace `yourcompany[.]com` with your domain (keep the `[.]`).

## Step 5: Install tools and run
Install Node.js (LTS) from nodejs.org, then in a terminal inside the `ticket-app` folder:

```bash
npm install -g firebase-tools
firebase login
firebase use --add                        # pick your project, alias: default
firebase deploy --only firestore:rules    # upload the security rules
firebase emulators:start --only hosting   # test at http://localhost:5000
```

When everything works:

```bash
firebase deploy --only hosting
```

Your app is live at `https://YOUR_PROJECT_ID.web.app`.

## Step 6: Test checklist
1. Sign in with a company account. A personal Gmail account should be refused.
2. Add a ticket with 1–2 attachments. Allow the Google Drive permission popup the first time.
3. Click **Start work**. The status should change to *In progress*.
4. Click **Upload folder** and choose a folder of images. Try one that has a .zip file inside; it should be blocked.
5. After the upload, check that you see the success message, the folder link and **View files inside**, and that the status is *Completed*.
6. Click the history icon. You should see each step with emails and times.
7. In Drive, open the folder → (i) **Activity** to see who uploaded the files.

## Good to know
- Folder upload works in desktop Chrome, Edge, Firefox and Safari. It doesn't work on phones.
- The uploader must keep the tab open until the upload finishes. If the Google session expires during a long upload, a **Reconnect and continue** bar appears.
- Failed files can be retried; only the failed ones are uploaded again.
- Google Drive allows about 750 GB of uploads per user per day.
- To change the rename format, edit `targetName` at the top of `js/upload.js`.
