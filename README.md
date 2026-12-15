<p align="center"><img src="public/favicon.svg" width="112" height="112" alt="Grab"></p>

<h1 align="center">Grab</h1>

<p align="center"><b>Paste a link, get the video, pictures or audio.</b></p>

<p align="center">A tool of <a href="https://github.com/fatihacan1/dispatch-app">Dispatch</a> · Node · yt-dlp + gallery-dl · local page on port 3240</p>

Paste a link and get the video, images or audio. Works with Instagram, X, YouTube, TikTok, Reddit, Pinterest, Threads, Facebook, Vimeo, Bluesky, SoundCloud and about 1,800 more sites.

- **Any link works.** Share links, short links (t.co, vm.tiktok, pin.it, Instagram `/share/`), mirror hosts (fxtwitter, vxtwitter, ddinstagram) and tracking parameters are handled. Paste a whole message: every link in it is downloaded.
- **Picks the right tool.** It uses yt-dlp for video and audio, and gallery-dl for picture posts and mixed carousels. If the first tool finds nothing, it tries the other.
- **X without signing in.** X posts go through the FixTweet API first, so photos and videos come down even when X refuses guests.
- **Live shelf.** Downloads show progress as they run. Video cards play on hover, and clicking a card opens a viewer you can move through with the arrow keys. From there you can open the file in its folder or copy its path.
- **Private posts.** In Settings, pick the browser you are signed in with, or give it a `cookies.txt` file.
- **Agent API.** Agents can use Grab over HTTP on `127.0.0.1:3240`; read `GET /help` for the endpoints.

```
npm install
npm run grab        # http://127.0.0.1:3240
```

On first start, yt-dlp and the gallery-dl standalone build are downloaded into `bin/`, and both are refreshed once a day. ffmpeg comes from `ffmpeg-static`. Downloads go to `~/Downloads/Grab/<date>/<id>/`, and you can change that folder in Settings.

## In Dispatch

Install it from Tools > Market with one click. It gets its own button on the left rail, and agents can download links for you through its API (they read `GET /help` first).

Only download what you have the right to.

## License

MIT. Use it, change it, ship it, sell it. See [LICENSE](LICENSE).
