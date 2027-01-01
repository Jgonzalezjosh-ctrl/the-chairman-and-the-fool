# Put the app on the web

This puts the app on [Render](https://render.com)'s free plan, so it works from any device while your PC is off. The PC version keeps working, and both show the same playlists.

First finish [docs/setup.md](setup.md), because you need the same keys. Type passwords and keys only into Render, Google and Spotify. Never put them in GitHub or in a chat.

## 1. Check the Google client

A web address needs a Google client of the type **Web application**. If yours is a **Desktop app**, make a new one with step 4.5 of [docs/setup.md](setup.md). Then double-click `change-keys.bat` on your PC, paste the new Google ID and secret, and press Enter on the others to keep them.

## 2. Create the app on Render

1. Sign up at [Render](https://dashboard.render.com/register) with your GitHub account. Choose the free plan.
2. Press **New > Blueprint** and connect `the-chairman-and-the-fool`. If it is not listed, give Render access to it when GitHub asks.
3. Write any name and choose the branch `main`.
4. Render asks for six values:

   | Name | What to put |
   | --- | --- |
   | `APP_PASSWORD` | A new password you both will use, with at least 12 characters |
   | The other five | The same values as in the `.env` file on your PC. Right-click the file and open it with Notepad |

   `APP_KEY` must be the same in both places. Otherwise the web and the PC keep asking you to connect the accounts again.
5. Press **Deploy Blueprint** and wait until it says **Live**.
6. Copy the app's address from the top of its page, such as `https://chairman-and-fool.onrender.com`. Yours may have extra letters.

## 3. Allow the web address in Spotify and Google

Use your own address in place of `YOUR-ADDRESS`, and keep the addresses that are already there.

1. **Spotify:** in the [dashboard](https://developer.spotify.com/dashboard), open your app's settings. Under **Redirect URIs**, add `https://YOUR-ADDRESS/callback/spotify` and save.
2. **Google:** in the [Google Cloud console](https://console.cloud.google.com), open **Google Auth Platform > Clients** and your client. Under **Authorized redirect URIs**, add `https://YOUR-ADDRESS/callback/youtube` and save. Google may need from five minutes to a few hours to apply it.

## 4. Keep the automatic syncs running

The free plan puts the app to sleep after 15 minutes without visits. GitHub can wake it every two hours, so that due syncs and paused transfers run.

1. In GitHub, open the repository's **Settings > General**. Under **Default branch**, choose `main`. GitHub runs timers only from the default branch.
2. Open **Settings > Secrets and variables > Actions > Variables** and press **New repository variable**. Write `APP_URL` as the name and `https://YOUR-ADDRESS` as the value. The address is not a secret.
3. To test it, open **Actions > Wake the web app** and press **Run workflow**. A green tick means it works.

Now open your address, type the password and use the app.

## Good to know

- **First visit:** after a sleep, the app takes about a minute to open.
- **Password:** it opens all profiles, so share it only with each other. A device stays signed in for 30 days. To change it, edit `APP_PASSWORD` under **Environment** in Render, which also signs every device out.
- **Sync times:** a sync can run up to about two hours after its time, or later when GitHub is busy.
- **PC and web together:** both can be open. Only one of them transfers songs at a time.
- **Updates:** Render installs each change to `main` by itself. On the PC, press **Fetch** and **Pull** in GitHub Desktop.
- **Limits:** Render's free plan includes 750 hours a month, and this app alone should stay below it. Waking the app uses GitHub's included minutes for private repositories. Google still asks you to sign in again every seven days while the Google app is in "Testing".

## If something goes wrong

| What you see | What to do |
| --- | --- |
| The deploy fails with "not set up yet" | The log names the missing value. Add it under **Environment** in Render. |
| Spotify says "Invalid redirect URI", or Google says `redirect_uri_mismatch` | Check step 3. The address must match exactly and start with `https://`. |
| The accounts ask to connect again and again | `APP_KEY` or the Google values differ between Render and the PC. Make them the same. |
| Syncs do not run | Check step 4, and that the accounts do not need a new sign-in. |
