# Standalone Android Tablet APK + Automatic Silent OTA Update Guide (`WQ Agent`)

Yeh Android `.apk` **100% standalone** hai — isko chalane ke liye **na laptop on rakhne ki zaroorat hai, na kisi cloud server ki**. Saare accounts, simulation history, aur **Alpha Memory** aapke tablet ki apni storage (`IndexedDB`) mein save hoti hai.

## Automatic Silent OTA Updates Kaise Kaam Karte Hain
1. Jab bhi code change hokar GitHub par push hota hai, `.github/workflows/build-apk.yml` **~20 seconds** mein naya `www.zip` + `ota-manifest.json` (`ota-latest` release) publish kar deta hai.
2. Tablet par **WQ Agent** open hote hi background mein update check karta hai:
   - Agar koi simulation **nahi chal rahi** (`STOPPED`), toh update turant download hokar automatically apply/reload ho jata hai.
   - Agar simulations **chal rahi hain** (`RUNNING`), toh update background mein download & stage ho jata hai aur next restart par apply hota hai (running simulations nahi toot-ti!).
3. **Private Repo Setup (1-Time Only):**
   - Agar aapka GitHub repo **Private** hai, toh GitHub → Settings → Developer settings → **Personal access tokens (Fine-grained)** se sirf `wq-multi-local` repo par **Contents: Read-only** token banayein.
   - Tablet app ke **Classic Settings & Alerts → 🔄 Automatic Silent OTA Updates** mein token paste karke **Save Update Settings** dabayein. *(Agar repo Public kar dein, toh token ki bhi zaroorat nahi hai.)*

## Fresh `.apk` Install Karna
- GitHub Actions → **WQ-Agent-Tablet-APK** artifact (ya `ota-latest` release se `app-debug.apk`) download karein aur tablet par install karein.
- First-time install ke baad **🔄 Sync All** dabayein taaki aapke Brain account ke pehle se simulated/unsubmitted alphas tablet memory mein aa jayein.
- Android Settings → Apps → **WQ Agent** → Battery → **Unrestricted** set kar dein.
