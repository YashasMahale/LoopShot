# LoopShot: Play Console internal testing, step by step

Internal testing lets up to 100 people you invite install the app from the Play Store before anyone else can. Google doesn't review it the way it reviews a public release, so it's usually available within minutes.

Two different tests, don't mix them up:
- **Internal testing** (this guide): quick, for you and friends.
- **Closed testing with 12+ testers for 14 days**: required before *production* if your developer account is a new personal account. Start it once internal testing looks good.

---

## Part A: On your Mac (one time)

### A1. Install the Android SDK
Install **Android Studio** from https://developer.android.com/studio. Open it once and let the setup wizard download the SDK. It installs to `~/Library/Android/sdk`.

### A2. Create your upload key
This key proves future updates come from you. Run this in Terminal from the project folder and choose a strong password when asked:

```bash
keytool -genkeypair -v -keystore android/loopshot-upload.jks -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

Then create the properties file the build reads:

```bash
cp android/keystore.properties.example android/keystore.properties
```

Open `android/keystore.properties` and put your password in both `storePassword` and `keyPassword`.

**Back up `android/loopshot-upload.jks` and the password** (password manager plus a cloud drive). Both are gitignored, so git won't save them for you. If you lose them, Google can reset the upload key, but that takes a support request and a few days.

### A3. Build the release bundle

```bash
npx cap sync android
```
```bash
cd android && ./gradlew bundleRelease
```

The file to upload is `android/app/build/outputs/bundle/release/app-release.aab`.

Each new upload needs a higher `versionCode` in `android/app/build.gradle` (it's 2 now; use 3 next time).

---

## Part B: In Play Console

### B1. Create the app
Home → **Create app**
- App name: `LoopShot`
- Default language: English (United States)
- App or game: **Game**
- Free or paid: **Free** (an app can never change from free to paid later)
- Tick both declarations → **Create app**

### B2. Add testers
Left menu: **Test and release → Testing → Internal testing** → **Testers** tab
1. **Create email list** → name it `Friends` → add the Gmail addresses of your testers, including your own → Save.
2. Tick the list → **Save**.
3. Copy the **Join on the web** link. Send it to testers later, once the release is live.

### B3. Create the release
Same page → **Create new release**
1. **App signing:** when asked, choose **Use Google-generated key** (Play App Signing, the default) and continue. Google keeps the real signing key; you keep only the upload key.
2. **App bundles:** upload `app-release.aab`.
3. **Release name:** filled in automatically (`2 (1.3.1)`); leave it.
4. **Release notes:** paste the block from `store/play-listing.md`.
5. **Next** → check the summary. Warnings (yellow) are fine for internal testing; errors (red) must be fixed.
6. **Save and publish** (or **Start rollout to Internal testing**).

### B4. Finish "Set up your app" (Dashboard)
Play shows these tasks on the Dashboard. Some may block publishing even for internal testing, so it's quickest to fill them all now. Answers for LoopShot:

| Task | Answer |
|---|---|
| **Privacy policy** | `https://project-tgtho.vercel.app/privacy` |
| **App access** | All functionality is available without any access restrictions (guest play works; anyone can create an account) |
| **Ads** | No, my app does not contain ads |
| **Content rating** | Start questionnaire → email `yashasmahale@gmail.com`, category **Game** → answer **No** to violence, sexual content, language, controlled substances, gambling. "Users can interact or exchange content": **No** (no chat; only usernames on the leaderboard). Expect **Everyone / PEGI 3**. |
| **Target audience** | Ages **13 and over** only (13–15, 16–17, 18+). Choosing under 13 brings in Google's Families rules, and the privacy policy says accounts aren't for under-13s. Answer **No** to "unintentionally appeal to children". |
| **News app** | No |
| **Data safety** | See B5 |
| **Government apps** | No |
| **Financial features** | My app doesn't provide any financial features |
| **Health** | None |
| **Store listing** | Copy everything from `store/play-listing.md`; upload the graphics from `store/graphics/` |
| **Store settings** | Category: **Casual** (or Arcade). Contact email: `yashasmahale@gmail.com` |

### B5. Data safety answers
- Does your app collect or share any of the required user data types? **Yes**
- Is all user data encrypted in transit? **Yes** (HTTPS)
- Which account creation methods? **Username and password** + **OAuth** (Google/Apple sign-in)
- Delete account URL: `https://project-tgtho.vercel.app/delete-account`
- Can users request that some or all data is deleted without deleting the account? **No**

Data types (mark each **Collected**, **not shared**, **optional**: users can play without an account):

| Data type | Purposes |
|---|---|
| Personal info → **Email address** | Account management |
| Personal info → **User IDs** (username, Google/Apple account ID) | App functionality, Account management |
| App activity → **Other actions** (high scores) | App functionality |

Not collected: location, contacts, photos, financial info, device IDs, crash logs, analytics (the Vercel analytics run on the website only).

### B6. Testers install it
1. Send testers the **Join on the web** link from B2.
2. They open it signed in with the Gmail you added → **Accept invite** → **Download it on Google Play**.
3. The first time can take up to an hour to show up. If Play says "not available", wait and retry.

---

## Part C: After it's live

- **Google sign-in (when you turn it on):** live Google sign-in is currently not configured (`/api/auth/providers` returns `google: null`), so the button stays hidden. When you enable it, Android needs an **Android OAuth client** in Google Cloud Console with package `com.yashasmahale.loopshot` and the **SHA-1** fingerprints from Play Console → **Test and release → Setup → App signing** (add both the *App signing key* and *Upload key* SHA-1s). Without these, sign-in fails only in Play-installed builds.
- **Next upload:** bump `versionCode`, run A3 again, then Internal testing → Create new release.
- **Closed testing (12 testers, 14 days):** Test and release → Testing → Closed testing → promote this release or create a new one. Production access unlocks after the 14 days.
