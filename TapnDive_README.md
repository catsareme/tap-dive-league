# Tap & Dive League

Daily MapTap and Krillion scoreboard for Alissa & Colton, Will & Tess, Sophie & Tyler.

## 1. Create the shared database (Firebase, free)

1. Go to https://console.firebase.google.com, click **Add project**, name it (e.g. `tap-dive-league`). Google Analytics can be turned off.
2. In the project, open **Build > Firestore Database > Create database**. Pick a location (e.g. `us-west1`) and start in **production mode**.
3. Open the **Rules** tab, replace everything with the rules below, and click **Publish**:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /seasons/{year}/days/{day} {
      allow read, write: if true;
    }
  }
}
```

   These rules let anyone with the page link read and submit scores, and nothing else in the database.

4. Open **Project settings** (gear icon) > **Your apps** > click the **</>** (Web) icon, register an app (any nickname, no hosting needed), and copy the `firebaseConfig` values.
5. Paste those values into `window.TDL_FIREBASE` near the top of `index.html`. These values are not secret; they identify the project.

## 2. Host it on GitHub Pages

1. On https://github.com, click **New repository**, name it (e.g. `tap-dive-league`), set it to **Public**, and create it.
2. Click **Add file > Upload files**, upload `index.html` (and this README), and commit.
3. Open **Settings > Pages**. Under **Build and deployment**, set Source to **Deploy from a branch**, branch **main**, folder **/ (root)**, and save.
4. After a minute the site is live at `https://<your-username>.github.io/tap-dive-league/`.

The connection badge in the page header reads **Live · shared** when the database is connected.
