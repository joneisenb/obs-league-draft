# LoL Draft Overlay (drafter.lol → OBS)

```
Any browser: drafter.lol spectator tab
  └─ 📡 bookmark loads broadcaster.js, which reads the draft → Firebase Realtime Database (free)
                                        │
Streamer's OBS: Browser Source ◄────────┘  overlay on GitHub Pages (free)
Control panel (you): teams, players, score, manual override ──► Firebase
```

No server to run. The streamer only adds one URL to OBS.

| Folder | What it is |
|---|---|
| `overlay/` | The 1920×1080 OBS draft scene (HTML/CSS/JS) |
| `control/` | Control panel for teams (name, logo, score, players), sides, visibility, manual draft |
| `broadcaster/` | Reads the draft on drafter.lol (loaded by a bookmark) |
| `userscript/` | Optional Tampermonkey auto-loader for the broadcaster |
| `shared/` | Draft model, Data Dragon lookup, Firebase client |
| `config.js` | Your Firebase settings |

---

## 1. Try the overlay right now (no setup)

The overlay has a demo mode that plays a fake draft, so you can design before anything else is set up.

```bash
cd lol-draft-overlay
python3 -m http.server 8080
```

Open `http://localhost:8080/overlay/?demo` (or `?demo=fast`). The demo also fills in three earlier games so you can see the Fearless rows.

> It has to be served over http; opening `index.html` directly from disk won't load the modules.

## 2. Firebase (≈10 minutes, free)

1. Go to <https://console.firebase.google.com> → **Add project** (you can turn Analytics off).
2. **Build → Realtime Database → Create database** → pick a region → start in **locked mode**.
3. **Build → Authentication → Get started → Email/Password → Enable.**
4. **Authentication → Users → Add user.** Create one login for yourself (e.g. `overlay@yourteam.gg`). Copy its **User UID**.
5. **Realtime Database → Rules**, paste this, put in your UID, and **Publish**:
   ```json
   {
     "rules": {
       "channels": {
         "$ch": {
           ".read": true,
           ".write": "auth != null && auth.uid === 'PASTE_YOUR_UID_HERE'"
         }
       }
     }
   }
   ```
   Anyone can *read* (the overlay needs that). Only your login can *write*.
6. Copy two values into **`config.js`**:
   - **Database URL**: shown at the top of the Realtime Database "Data" tab (`https://xxx-default-rtdb.firebaseio.com`, or `...firebasedatabase.app` outside the US).
   - **Web API Key**: ⚙ Project settings → General. (If it's not shown yet, click **Add app → Web** and it appears.)

## 3. Host the overlay + control panel (GitHub Pages)

1. Push this folder to a GitHub repo.
2. Repo **Settings → Pages →** Source: *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. After a minute you'll have:
   - Overlay: `https://<you>.github.io/<repo>/overlay/`
   - Control panel: `https://<you>.github.io/<repo>/control/` (sign in with the Firebase user from step 2.4)

Netlify or Cloudflare Pages work the same way if you prefer them.

## 4. The broadcaster bookmark (no installs)

The code that reads drafter.lol is `broadcaster/broadcaster.js`, hosted on your GitHub Pages site. Anyone running a draft loads it into their drafter.lol tab with a bookmark:

1. Open the control panel and sign in. In **Broadcaster bookmark**, drag **📡 Broadcast Draft** to your bookmarks bar. (Ctrl+Shift+B / ⌘+Shift+B shows the bar.)
2. Open a drafter.lol **spectator** link and click the bookmark. A small **Draft Broadcaster** panel appears in the corner.
3. Press **Broadcast this draft → Sign in**. A small window from your GitHub Pages site opens for the login, so drafter.lol's keyboard shortcuts can't grab your typing. If you're already signed into the control panel in that browser, it signs you in instantly and closes.

Because everyone loads the same file from GitHub Pages, **fixing a selector in the repo updates everyone's bookmark**. Nobody re-installs anything. GitHub Pages can take a minute or two to publish a change.

*Optional:* `userscript/drafter-overlay.user.js` is a 10-line Tampermonkey script that loads the same file automatically on drafter.lol, so you don't have to click. Only use it if you want that.

> If clicking the bookmark shows a "Content Security Policy" error, drafter.lol is blocking bookmarklets. Use **Manual override** in the control panel instead.

## 5. Selectors (already set up for drafter.lol)

The broadcaster is already configured for drafter.lol as of November 2026:
- **Slots:** `#blue-ban-1…5`, `#red-ban-1…5`, `#blue-pick-1…5`, `#red-pick-1…5`
- **Champions:** the numeric champion id in ban images (`champions/22-128.webp`), and the name in pick splash images (`splashes/ahri-1280.webp`)
- **Locked vs. hovered:** locked images have a `lock-image` class (bans locked before the page loaded have `grayscale-90` instead)
- **Timer:** `#timer`

You only need the steps below if drafter.lol changes its page and the overlay stops updating.

### Finding the selectors again

The broadcaster has to know where drafter.lol puts each slot. Open a test draft's **spectator link**, then:

1. Right-click blue's first pick slot → **Inspect**. Find the element that represents the *whole slot*. Look for a class on it or a parent that makes it unique, e.g. `.team-blue .pick-slot`.
2. In the DevTools **Console**, check it: `document.querySelectorAll('.team-blue .pick-slot').length` should be **5**.
3. Repeat for red picks, blue bans, red bans, and the timer.
4. Put them in `SEL` at the top of **`broadcaster/broadcaster.js`** and commit.
5. Pick a champion in the draft and watch what changes on the slot element while it's **hovered** vs. **locked** (a class, an attribute, the image opacity). Edit `isLocked()` to match.
6. Once GitHub Pages has updated, reload drafter.lol, click the bookmark, then **Debug**. You'll get colored outlines on every matched element and a readout like:
   ```
   matches (want 5 each, timer 1): {"bluePicks":5,"redPicks":5,"blueBans":5,"redBans":5,"timer":1}
   BLUE bans : Aatrox✓  Jinx✓  ·  ·  ·
   RED  picks: Vi?  ·  ·  ·  ·          (✓ locked, ? hovering)
   ```
   When champions show up with the right ✓ / ? as you draft, you're done.

`readChamp()` already handles champion names in image URLs, `alt`/`title` text and CSS backgrounds, and the overlay matches names loosely (`Kai'Sa`, `Kaisa`, `kaisa` all work), so that part usually works without changes.

> Tip: if drafter.lol uses generated class names like `css-1x2y3z` that change between updates, use structure instead: `[class*="blue"] > div:nth-child(2) > div`.

## 6. Match day

**Whoever runs the draft** (doesn't have to be the streamer):
1. Open the control panel → fill in **Team 1** and **Team 2** (name, logo, players), the score and the game label. Press **⇄ Swap sides** if Team 1 isn't on blue. Each team keeps its players and score when you swap, so between games you only swap sides. Player 1 shows on that team's first pick card; use ↑ ↓ to match the order they actually pick in.
2. Open the drafter.lol **spectator** link → click the **📡 Broadcast Draft** bookmark → **Broadcast this draft** → **Sign in** (pop-up window). The panel shows `live`.
3. Keep that tab open during the draft. If the page reloads, click the bookmark again (you stay signed in for that tab).
4. Next game: open the new spectator link, click the bookmark, Broadcast. Update the score.

Only one person should broadcast per draft. Two broadcasters would send the overlay conflicting data.

**Streamer (one-time OBS setup):**
- Add **Browser Source** → URL = your overlay URL, **1920 × 1080**.
- The overlay has its own dark green background, so put it on the draft scene as a full-screen source. Add `?transparent` to the URL if you'd rather layer it over your own background.
- Put it on the draft scene. Use the control panel's **Overlay visible** toggle to fade it in and out.

**If something breaks mid-draft:** tick **Use manual draft** in the control panel, click **Copy live draft → manual**, and finish entering picks by hand. The overlay switches immediately.

## 6b. Adding teammates

Give each person their own login, so you can remove someone without changing everyone's password.

**One-time:** change the database rules to read from an `admins` list:
```json
{
  "rules": {
    "channels": {
      "$ch": {
        ".read": true,
        ".write": "auth != null && root.child('admins').child(auth.uid).val() === true"
      }
    }
  }
}
```
Then in **Realtime Database → Data**, add `admins` → *your UID* → `true` **before publishing**, or you'll lock yourself out.

**To add a person:**
1. **Authentication → Users → Add user** (their email and a temporary password).
2. Copy their **User UID** and add it under `admins` with the value `true`.
3. Send them the control panel link. They sign in and drag the bookmark to their bookmarks bar.

**To remove a person:** delete their entry under `admins`, or click **Disable account** in Authentication.

Also turn off **Authentication → Settings → User actions → Enable create (sign-up)**, so only people you add can have accounts.

**Role phase:** after the last pick, drafter.lol has a role confirmation phase. The broadcaster keeps sending the finished draft through it (the panel says *live - draft finished*), and picks up role swaps as long as the page still shows all ten champions. If something on the page looks wrong, press **Copy page info** in the panel and send the copied text to whoever maintains the overlay.

**Signed in with the wrong account?** If someone signs in to the bookmarklet with an account that isn't under `admins`, the panel says so and asks for a different account. **Switch account** at the bottom of the panel does the same at any time. On the control panel, use **Sign out** in the top right.

## 7. Designing

The overlay is a full 1920×1080 scene in a clean, League-inspired style: black background, slate panels and cards with thin frames with green accents, header with team names, score, phase and timer, ten pick cards, both ban rows, and the Fearless rows.

- Start with the tokens at the top of `overlay/overlay.css`: theme colors (`--accent` is the green; set it to `#c8aa6e` for League gold), team colors, fonts (Cinzel for titles, Barlow Semi Condensed for everything else), and every position and size. Then restyle freely. Everything is plain HTML/CSS.
- Slot states you can style: `[data-state="empty|hover|locked|nochamp"]`, `.active` (the slot whose turn it is), `.just-locked` (lock-in flash), `#stage.complete` (draft finished) and `#stage.counting` (countdown running).
- Pick cards use Data Dragon **loading-screen art** (tall, 308×560). Bans and Fearless use square icons. Change this in `renderSlot()` in `overlay.js` (`img.splash` gives the wide splash art).
- **Spotlight:** the big splash art in the middle shows the champion being hovered right now, then keeps the last locked-in champion up until the next team starts hovering. When the draft is done it shows the last pick for 3 seconds, then fades out (`SPOT_HIDE_AFTER_DONE_MS` in `overlay.js`). Bans show desaturated and crossed out. Size and position: `--sp-top`, `--sp-w`, `--sp-h`; styles are under `#spotlight` / `.sp-card` (`[data-side]`, `[data-type]`, `[data-state="hover|locked"]`, `.just-locked`).
- **Background picture:** paste an image link into **Background image link** in the control panel, or add an image to the repo as `overlay/background.jpg` (used when the link is empty). It's faint during the draft and brighter once the draft is done or a countdown is running. Tune it with `.bg-art` in `overlay.css`. Riot allows their art in non-commercial fan content such as a student stream, under their *Legal Jibber Jabber* policy.
- **Countdown:** the control panel's **Countdown** card starts a big timer in the middle of the overlay (in place of the spotlight). Use ±1 min to adjust it while it runs. It holds at 0:00 until you press Stop, and the label is editable. It counts toward a fixed end time using each computer's clock, which are normally in sync. Preview it with `?demo=countdown`.
- **Fearless rows:** one row per earlier game (`G1`, `G2`, …) with that game's picks crossed out, read from drafter.lol's Fearless history. Nothing shows in game 1 or when the series isn't Fearless. The history keeps showing even when you switch to the manual draft.
- URL options: `?demo` (fake draft), `?debug` (show the live JSON), `?transparent` (no background), `?ch=name` (separate channel; the control panel's bookmark carries it along automatically).

## Data format

What the broadcaster writes to `channels/<ch>/draft`:

```json
{
  "blue": { "bans": [{"champ": "Aatrox", "locked": true}, …×5], "picks": [{"champ": "Ahri", "locked": false}, …×5] },
  "red":  { … },
  "timer": 23,
  "updatedAt": 1732000000000
}
```

`champ` + `locked:false` = hovering · `locked:true` = locked in · `champ:null, locked:true` = no ban.
`fearless` (optional) = `{ "blue": [[5 champs], …one per earlier game], "red": [...] }`.
The overlay works out the phase and whose turn it is from the standard tournament order (`shared/draft.js`).
