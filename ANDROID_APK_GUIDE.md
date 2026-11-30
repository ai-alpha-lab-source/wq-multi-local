# Standalone Android Tablet APK Build Guide (`WQ Agent`)

Yeh Android `.apk` **100% standalone** hai — isko chalane ke liye **na laptop on rakhne ki zaroorat hai, na kisi cloud server ki**. Saare accounts, simulation history, aur **Alpha Memory** aapke tablet ki apni local storage (`IndexedDB`) mein save hoti hai aur WorldQuant Brain API seedha tablet se chalta hai (`CapacitorHttp`).

## PC Par Bina Android Studio Ke `.apk` Kaise Banayein (Free GitHub Actions)

1. **GitHub par ek free private repository banayein** (https://github.com/new).
2. Is poori folder (`d:\wq-multi-local`) ki files (including `.github/`, `mobile/`, `public/`, `src/`, `package.json`) ko us repo mein upload / push karein. *(Note: `data/` aur `node_modules/` `.gitignore` mein hain — upload nahi honge.)*
3. GitHub repo mein **Actions** tab kholein → **Build Android Tablet APK** workflow automatically chalega (ya **Run workflow** button dabayein).
4. ~3 minute mein build green ho jayega — niche **Artifacts** section se **`WQ-Agent-Tablet-APK`** download karein (ZIP ke andar `app-debug.apk` milega).
5. `app-debug.apk` ko apne Android tablet mein bhejein aur tap karke **Install** kar lein!

## Tablet Par Chalane Ke Zaroori Tips
- **First Time Sync:** App kholne ke baad apne accounts add karein aur **🔄 Sync All** dabayein taaki aapke Brain account ke pehle se simulated/unsubmitted alphas tablet memory mein aa jayein.
- **Screen Awake & Battery:** Jab simulations chal rahi hon, app automatically screen wake-lock rakhta hai. Better reliability ke liye Android Settings → Apps → **WQ Agent** → Battery → **Unrestricted** set kar dein.
- **Backup:** Schedule & Backup tab se kabhi bhi **Export JSON Backup** karke apni tablet memory ka backup save kar sakte hain.
