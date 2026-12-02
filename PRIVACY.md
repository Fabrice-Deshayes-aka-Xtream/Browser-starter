# Privacy

Browser starter has no server and no analytics. Your configuration is stored locally in the browser (`chrome.storage.local`). An account is only involved if you opt in to the
Google Drive sync below.

The extension requests access to all sites (`<all_urls>`) only to:

- download the RSS/Atom feeds you configure,
- detect the favicon of the links you add.

On Chromium-based browsers, the `tabs` permission is used only to detect Vivaldi's built-in start page and redirect it to this extension. Tab URLs are never stored or sent anywhere.

Other network requests:

- Weather blocks query [Open-Meteo](https://open-meteo.com/) with the coordinates of the city you chose.
- Searches are sent to the search engine you pick, exactly as if you typed them there.

The `search` permission is used only to run a search with the default search engine of your browser (`chrome.search` API) when the "Browser default" engine is selected. 
The extension never reads or changes your browser's search settings, and the terms you search for are not stored or sent anywhere else.

## Google Drive sync (optional)

Disabled by default. If you enable it, you sign in on Google's own page (the extension never sees your password) and grant access to a private, hidden application folder of your
Google Drive (`drive.appdata` scope) plus your account email (to show which account is connected). Your workspaces (layout, blocks, bookmarks, feeds, calendar URLs, search engine
list) are stored there, and read back by your other browsers. The theme, the language and the default search engine are never sent. Data goes directly between your browser and
Google; nothing passes through a server of ours. The optional `identity` permission is requested only when you enable the sync. Disabling the sync revokes the access token; the
files stay in your Drive until you remove the app's data from your Google account.