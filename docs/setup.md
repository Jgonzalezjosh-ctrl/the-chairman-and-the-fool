# Set up the app on a Windows PC

You do this once. Afterwards, double-click `start.bat` to open the app.

Keep every key and the database address private. They go only in the setup window, which saves them on this PC: in a file named `.env` in the app's folder, and in a second copy in `%APPDATA%\The Chairman and The Fool`. With the second copy, a newly downloaded version of the app finds the keys too.

## 1. Get the app

1. Install the LTS version of [Node.js](https://nodejs.org). Keep the standard options.
2. Install [GitHub Desktop](https://desktop.github.com) and sign in.
3. Choose **File > Clone repository**, pick `the-chairman-and-the-fool`, and press **Clone**.
4. Check that **Current branch** at the top says `main`. If not, press it and choose `main`.

## 2. Copy the database address from Neon

1. Open the project in [Neon](https://console.neon.tech) and press **Connect**.
2. Choose the database where you ran `schema.sql` (`neondb`).
3. Copy the connection string. It starts with `postgresql://`.

## 3. Get a Spotify Client ID

The account that makes the Spotify app needs Spotify Premium.

1. Open the [Spotify dashboard](https://developer.spotify.com/dashboard) and press **Create app**.
2. Write any name and description.
3. Under **Redirect URIs**, add exactly `http://127.0.0.1:8888/callback/spotify`.
4. Tick **Web API**, accept the terms, and save.
5. Copy the **Client ID**. The app does not use the Client secret.
6. Under **User Management**, add the name and Spotify email of each other person. Spotify allows five besides you, so six users in all.

## 4. Get a Google Client ID for YouTube Music

1. Open the [Google Cloud console](https://console.cloud.google.com) and create a project.
2. Search for **YouTube Data API v3** and press **Enable**.
3. Open **Google Auth Platform** and press **Get started**. Write an app name and your email, and choose **External**.
4. Under **Audience**, add the Google email of everyone who will use the app as **Test users**.
5. Under **Clients**, press **Create client** and choose **Web application**. Under **Authorized redirect URIs**, add exactly `http://127.0.0.1:8888/callback/youtube`, and press **Create**.
6. Copy the **Client ID** and the **Client secret** right away, because Google shows the secret only once.

Google shows a warning that it has not checked the app. That is expected, because the app is your own. Press **Continue**.

## 5. Start the app

1. In GitHub Desktop, choose **Repository > Show in Explorer**.
2. Double-click `start.bat`. The first time, it asks for the keys from steps 2 to 4. Right-click pastes. Each key is saved as soon as it works. After that, the app checks the saved keys when it starts, and asks again only for one that does not work.
3. The app opens at <http://127.0.0.1:8888>. Keep the black window open while you use it, and close it to stop the app.

Then add a profile, connect its accounts, and choose which playlists to save. To use the app without your PC, continue with [docs/deploy.md](deploy.md).

## Good to know

- **Signing in again:** Spotify sign-ins last six months. Google sign-ins last seven days while the Google app is in "Testing". The app shows the date and a **Sign in again** button, and paused transfers continue after it.
- **YouTube's daily limits:** 100 searches and about 200 added songs a day, shared by everyone. A long transfer to YouTube Music pauses and continues the next day while the app is open. Songs the app already matched need no new search.
- **Covers:** an account connected before covers were added has to sign in to Spotify once more, because Spotify asks for an extra permission. YouTube may refuse covers until the channel's phone number is verified at <https://www.youtube.com/verify>. The songs are copied either way.
- **Syncs** run only while the app is open. One that was missed runs the next time it opens.
- **Saved copies** are refreshed while an account is connected. Spotify and YouTube do not allow old copies to be kept, so a copy that could not be refreshed in time is deleted (7 days for Spotify, 28 for YouTube). Open the app at least once a week. Your playlists on the platforms are never affected.

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "The app is already running" | Open <http://127.0.0.1:8888>, or close the other black window. |
| Spotify says "Invalid redirect URI" | Check step 3.3. It must match exactly, with `127.0.0.1` and not `localhost`. |
| Google says `redirect_uri_mismatch` | Check step 4.5. It must match exactly. |
| Google says "Access blocked" | Add that Google email as a test user (step 4.4). |
| You want to change a key | Double-click `change-keys.bat`. Press Enter to keep a key. |
