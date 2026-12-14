# Secret Santa

A small web app for the office gift exchange. Everyone opens the same link in their phone or laptop browser (nothing to install, no account), picks their name and flips a card to see who they're buying for. The organiser gets a blind dashboard at `/admin`.

## What it does

- **Participants**: choose their name, then tap a face-down card to see their giftee. Choosing their name again later shows the same giftee. Nobody can draw twice.
- **Fair draw**: the server makes the assignment. Nobody draws themselves, nobody is drawn twice, and the "last person only has their own name left" problem can't happen: every pick is checked to make sure the people still to pick can finish.
- **Blind admin** (`/admin`): shows counts and each person's status (Picked / Not picked / Needs re-pick). It never shows who drew whom or which names have been drawn.
- **Step out**: removing someone puts their giftee back in the pool. If someone had drawn them, that person goes to "Needs re-pick" and the dashboard shows a "Copy message" button with a note to send on WhatsApp/Teams. When that person opens the link again they see a banner and a fresh deck.
- **Add participant** for late joiners.
- In the rare case that a late joiner or a step-out would leave the last person with only their own name, the app resets one random person's draw so everyone can still finish. That person shows up as "Needs re-pick" with their own copy-ready message.

## Put it online (about 15 minutes, no coding)

You need three free accounts: **GitHub** (to hold the files), **Neon** (the database) and **Render** (to run the app).

### 1. Create the database (Neon)
1. Sign up at https://neon.com and create a project (any name, choose the region closest to you, e.g. Singapore).
2. On the project dashboard, click **Connect** and copy the connection string. It starts with `postgresql://`.

### 2. Upload the code (GitHub)
1. Sign in at https://github.com and click **New repository**. Name it `secret-santa` and make it **Private**.
2. Click **uploading an existing file**, then drag in everything from this folder (`server.js`, `logic.js`, `store.js`, `package.json`, the `public` folder and the rest). Click **Commit changes**.

### 3. Run the app (Render)
1. Sign up at https://render.com with your GitHub account.
2. Click **New → Web Service** and pick your `secret-santa` repository.
3. Settings:
   - Runtime: **Node**
   - Build command: `npm install`
   - Start command: `npm start`
   - Instance type: **Free**
4. Under **Environment Variables** add:
   - `DATABASE_URL` = the Neon connection string from step 1
   - `ADMIN_PASSWORD` = a password only you know (at least 6 characters)
5. Click **Create Web Service**. After a couple of minutes Render shows your link, e.g. `https://secret-santa-xxxx.onrender.com`.

Share that link with everyone. Your dashboard is the same link with `/admin` at the end.

**Heads-up:** on Render's free plan the app goes to sleep after 15 minutes with no visitors. The next person to open it waits about a minute while it wakes up. Nothing is lost, because everything is stored in Neon. To avoid the wait, open the link yourself shortly before you announce it.

## Good to know

- **There's no PIN, so it runs on trust.** Anyone who opens the link can choose any name, see that person's giftee, or use up their draw. When you share the link, ask everyone to choose only their own name.
- **Step-outs and privacy:** when you remove someone and a "needs to pick again" banner appears, you can work out that the flagged person had drawn whoever you just removed. That's unavoidable with this flow, so just keep it to yourself.
- **Database access:** the pairings are stored in the database so the app can show each person their giftee. The dashboard never shows them, but anyone who opens the Neon database directly could. Don't share the Neon login.
- **Testing and starting over:** at the bottom of the dashboard, **Clear all draws** puts everyone back to "Not picked" (keeping the current names), and **Start fresh** goes back to the original 38 names. Both ask you to type RESET first. Run a test with a few people, then press Start fresh before you share the link with everyone.

## Run it on your own computer (optional)

Install Node.js 20 or newer, then in this folder:

```
npm install
ADMIN_PASSWORD=choose-one npm start
```

Open http://localhost:3000. Without `DATABASE_URL` it saves to `data/state.json` instead.

`npm test` runs a stress test of the draw logic (thousands of simulated exchanges with random step-outs and late joiners).
