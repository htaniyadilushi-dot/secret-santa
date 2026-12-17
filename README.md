# Secret Santa

A small web app for the office gift exchange. Everyone opens the same link in their phone or laptop browser (nothing to install, no account), picks their name and flips a card to see who they're buying for. The organiser gets a dashboard at `/admin`.

## What it does

- **Participants**: choose their name, then tap a face-down card to see their giftee. Choosing their name again later shows the same giftee. Nobody can draw twice.
- **Fair draw**: the server makes the assignment. Nobody draws themselves, nobody is drawn twice, and the "last person only has their own name left" problem can't happen: every pick is checked to make sure the people still to pick can finish.
- **Admin** (`/admin`): shows counts and each person's status (Picked / Not picked / Needs re-pick). Who is buying for whom stays hidden until the organiser clicks **Show who's buying for whom**.
- **Step out**: removing someone puts their giftee back in the pool. If someone had drawn them, that person goes to "Needs re-pick" and the dashboard shows a "Copy message" button with a note to send on WhatsApp/Teams. When that person opens the link again they see a banner and a fresh deck.
- **Add participant** for late joiners.
- In the rare case that a late joiner or a step-out would leave the last person with only their own name, the app resets one random person's draw so everyone can still finish. That person shows up as "Needs re-pick" with their own copy-ready message.

## Put it online (about 15 minutes, free, no credit card)

You need three free accounts: **GitHub** (holds the files), **Neon** (the database) and **Vercel** (runs the website). Nothing is installed on your computer, and the people taking part only need the link.

### 1. Database (Neon)
1. Sign in at https://neon.com and open your project.
2. Click **Connect**, turn on **Connection pooling** if there's a switch for it, and copy the connection string. It starts with `postgresql://`. Keep it private.

### 2. Files (GitHub)
1. At https://github.com click **+ → New repository**, name it `secret-santa`, choose **Private**, then **Create repository**.
2. Click **uploading an existing file**. Open the unzipped `secret-santa` folder, select everything **inside** it (including the `public` and `test` folders) and drag it in. Click **Commit changes**.
3. Check that `package.json` and `server.js` sit at the top level of the repository, not inside another folder.

### 3. Website (Vercel)
1. Go to https://vercel.com and sign up with **Continue with GitHub**. Choose the free **Hobby** plan.
2. Click **Add New → Project**, find `secret-santa` and click **Import**. (If it isn't listed, click the option to adjust GitHub permissions and allow Vercel to see that repository.)
3. Leave the build settings as they are. Open **Environment Variables** and add:
   - `DATABASE_URL` = the Neon connection string
   - `ADMIN_PASSWORD` = a password only you know (at least 6 characters)
4. Click **Deploy**. After a minute or two Vercel shows your link, e.g. `https://secret-santa-xxxx.vercel.app`.

Share that link. Your dashboard is the same link with `/admin` at the end.

If you add or change an environment variable later, go to **Deployments**, open the menu on the latest one and choose **Redeploy** so the change takes effect.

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

Open http://localhost:3000. Without `DATABASE_URL` it saves to `data/state.json` instead. The same code also runs on any Node host (Render, Railway, a VPS) with `npm start`.

`npm test` runs a stress test of the draw logic (thousands of simulated exchanges with random step-outs and late joiners).
