# Changelog

## 3.23.1

- **Less work in busy chats.** Looking for pinned messages takes about a fifth of the effort, and stable volume no longer makes Firefox
  re-measure the page 20 times a second.
- **Side Eye connects to a channel's chat within a few seconds.** When you came from the Browse page it could take up to 30, and
  deleted messages weren't recovered until then.
- **Volume memory keeps to the right channel.** Changing the volume and then quickly switching could save it for the next channel.
- Recovered messages no longer pile up at the top of chat.
- Watch time and the activity list are saved in small pieces instead of being rewritten in full all the time, and an alert sound that
  can't play no longer holds up saving.
- Sound processing for a video Twitch has replaced is let go after a while, so it doesn't build up.
- A pin isn't marked as ended when chat is closed, and the 🎚 and 📌 buttons can't show up twice.
- "Delete my paints" says what happened right below its button, also when it fails.

## 3.23.0

- **Ads go quiet, and you know when the stream is back.** During an ad the sound drops and the corner of the player counts down the whole
  break, even when it's six ads in a row. Press **Hear it** to keep the sound. Afterwards it tells you if chat went wild while you were
  gone, with a button to watch that part, and offers to catch up if the ad left you behind. It doesn't block ads.
- **Rewind to the loud moments.** Move the mouse over a live stream to see how busy chat was over the last 4 minutes. Click a spike to
  replay it; the stream keeps running quietly behind it. **Save last 30 s** puts a video file in your Downloads.
- **Wake me when they're back.** On a break or a starting-soon screen, press it in the new **Stream** tab (or the 🎚 menu). The stream goes quiet
  and you hear a sound when they return.
- **Stream tab: what did I miss?** Opened a stream late? Side Eye's popup shows its best clips (they play right there), when chat went
  off and what they've been playing.
- Nothing is added to the Twitch page until you use it. Ad recovery and rewind each have a switch in Settings → Player & audio.
- Side Eye's small regular checks now share one timer, and rest in tabs you aren't looking at.

Fixed:

- **People on your watchlist no longer vanish when Firefox Sync fails.** A very long list of hidden words could stop the whole sync, and the
  next restart then removed whoever you'd just added. Lists too long for Firefox Sync now stay on this computer, and Settings says so.
- **Memory no longer climbs while you watch a busy chat for hours.** Side Eye was holding on to every old chat row.
- **Remove in the People tab works the first time.** The popup kept redrawing itself and losing your first click. The
  person filter in Activity stays open too.
- **No more delay label on VODs and clips.** Clicking it skipped the video ahead by up to 30 seconds.
- **A channel's About, Videos and Schedule tabs no longer clear the mod log and deleted-message recovery**, or pause your alerts.
- **7TV emotes load on channels with lots of them.** Side Eye uses 7TV's newer, much smaller download and waits longer if it's slow.
- 7TV and BTTV live updates wait longer and longer between tries when the connection keeps dropping, instead of retrying every 2 seconds.
- The viewer tracker asks Twitch less often in mid-size chats (it was 2 to 2.5 times too often), slows down when Twitch refuses, and
  one request without an answer no longer freezes it.
- VOD unmute only ever looks at videos Twitch itself is playing.

## 3.22.1

- **The Who's watching box under the stream is gone.** Side Eye still looks for your watchlist and tells you when someone turns up. See who's
  there in the People tab, where **Look for my people** (for big chats) and **Track viewers** are too.

## 3.22.0

- **See which of your people are watching, right on the Twitch page.** A new **Who's watching** box under the stream shows everyone on
  your watchlist: watching now, left, or not there. Type any other name to check them or add them.
- **Get told when they show up.** You get a message and a sound when someone on your watchlist is in the stream you're watching. Turn it
  off in the People tab: **Tell me when they show up**.
- **Works in big chats without an extra tab.** Twitch only lists chats of up to about 1,000 people. Press **Look for my people** once and
  Side Eye keeps searching bigger ones in the background, and says how sure it is while it looks. It's off until you press it, because
  it uses a part of Twitch that isn't official.
- **All viewers** in the box opens the full viewer tracker.
- **Full speed**: a new switch in the tracker's Settings runs it as fast as the original Viewer Metrics (5,000 requests a minute instead
  of 900), for very big streams. It's off by default because Twitch is more likely to block you for a while with it on.
- **Who's here** works with the tracker even when **Connect to chat directly** is off.

## 3.21.0

- **Viewer tracker, with everything from Viewer Metrics built in.** Press **Track viewers** in the People tab to open a page for the stream
  you're on: every logged-in viewer it can find (search, sort, account age, bio), live graphs, an estimate of how many are
  bots, how long people stay, and exports you can save and reopen.
- **Who's here works in big chats too** while the tracker is running: it checks the names the tracker has found and says how many that is.
- The tracker only runs while its tab is open. It uses a part of Twitch that isn't official, so Twitch could change or block it.
- Based on [Viewer Metrics](https://github.com/viewermetrics/viewermetrics) (MIT license).

## 3.20.0

- **See who's in the stream with you.** The People tab has a new **Who's here** box: type any Twitch name to check if they're in the
  chat of the stream you have open. People on your watchlist get a green dot when they're there.
- It uses Twitch's own list, which covers chats of up to about 1,000 people. Twitch doesn't share the list for bigger chats, so there
  you'll see who has written something since you opened the stream.
- Nothing extra to turn on, and the names you check never leave your computer.

## 3.19.0

- **See what people are answering.** Hover a reply, or a message that just tags someone (`@name lol no`), and the whole original
  message pops up. For replies it's the exact message. For tags it's the likeliest one, marked "Probably", because Twitch doesn't
  say which message they meant. Turn it off in **Settings → Chat → Show what a message is answering**.

## 3.18.0

- **The emote bar scrolls and holds many more emotes.** The row above the chat box now has up to 80 instead of 12: the ones you
  use most, then what chat is using, then more of the channel's emotes. Point at it and turn the mouse wheel to scroll.

## 3.17.1

- Updates now come from the add-on's new GitHub address, `allen1versonfr/side-eye`. Nothing else changed.

## 3.17.0

- **New name and icon: Twitch Chat Watcher is now Side Eye**, with a side-eyeing cat. It's the same add-on: your settings,
  watchlist and history stay, and it keeps updating by itself.

## 3.16.0

- **See images before you send them.** Put an image link in the chat box and the picture shows above it. If the link is broken,
  it says so. ✕ hides the preview and keeps the link. Turn it off in **Settings → Chat → Preview images before sending**.

## 3.15.0

- **Catch-up prompt.** When you fall 8 seconds or more behind the streamer, a small prompt under the delay offers to catch up.
  Accept and the stream plays slightly faster (1.1×) until you're close to live, so you don't miss anything. ✕ hides it for that
  stream. Change the seconds or turn it off in **Settings → Player & audio → Offer to catch up**.

## 3.14.0

- **Emote bar.** A row above the chat box with the emotes you use most, this channel's first. Click one to add it to your
  message, or Shift+click to send it right away. **Settings → Emotes → Emote bar sends right away** swaps the two.

## 3.13.3

- **Fixed TikTok slides playing audio on their own.** TikTok previews in chat load the player only after you click
  **Load TikTok player**.

## 3.13.2

- **Discord image attachments in Twitch chat.** Shared Discord CDN and media-proxy images display inline,
  including signed links and links that specify an image format in the query string.

## 3.13.1

- **Inline Instagram, TikTok, and Reddit previews.** Embeddable posts open below their message in normal Twitch chat.
  TikTok videos start paused.
- **Fixed duplicate Pinned Channels sections.** Twitch sidebar rebuilds and extension reloads now show a single list.

## 3.13.0

- **Link previews in Twitch chat.** Direct image links display inline below the message. Public YouTube, TikTok,
  and X links show available thumbnails or excerpts, and other recognized social links get a clickable card.

## 3.12.1

- **Larger VIP stream banners.** Banners have larger text, more room, and stay visible for 12 seconds.

## 3.12.0

- **VIP stream banners.** Toggle VIP on a person in the People tab to show their new chat messages at the top
  of the player. Banners use the person's highlight color and can be dismissed or left to disappear after six seconds.

## 3.11.0

- **Pin followed streamers.** Use the pin button on a followed channel to keep it in Pinned Channels at the top of
  the Twitch sidebar, even when the streamer is offline or hidden by Twitch's list limit.
- **Stable Volume works with Compressor and Boost.** It measures audio after compression, leaves peak headroom
  for manual boost, and holds its gain through quiet pauses.
- **Twitch chat highlights have more colors.** New watchlist entries get unused colors. Use **Fix duplicate colors**
  in the People tab to reassign repeats in your existing watchlist.

## 3.10.1

- **Fixed streams getting muted on their own.**
  - Remembering each channel's volume also saved mutes Twitch made by itself (for example when Firefox blocks autoplay
    with sound), so that channel opened muted on every later visit. Now only changes you make are remembered, and only
    the volume level comes back, never "muted" (this also clears mutes saved by mistake before).
  - Middle-clicking a link or button over the player (to open it in a new tab) no longer mutes the stream.
  - With stable volume, the compressor, boost or mono on, the stream could go silent (while the player said unmuted) if
    Firefox paused the add-on's audio, for example when you switched headphones. It now starts again right away.

## 3.10.0

- **Fixed 7TV emotes that stopped working.** Emote lists are refreshed every 10 minutes; if 7TV (or Twitch's channel
  lookup) didn't answer during a refresh, the channel's 7TV emotes were replaced by an empty list and every emote turned
  back into plain text, and the open page never picked them up again. Now a failed refresh keeps the emotes you had and
  tries again a minute later; a failed first load is retried after 10 seconds; global and personal emote lookups that
  fail are retried instead of being remembered as "no emotes"; and each open chat checks once a minute that its emotes
  match and repairs itself if it missed an update.
- **A roomier, easier-to-navigate menu.**
  - Settings now opens on a list of categories (Alerts & read aloud, Chat, Emotes, Highlights & filters, Player & audio,
    Moderation, Auto-claim, Nametag paints, Watch time, Sync & data), each with an icon and a summary of what's inside.
    Pick one to see just its options, with a back button. In a full tab the categories stay in a sidebar.
  - The old Chat tab is gone: its options are in Settings with everything else, and one search box finds any of them
    (with the category it's in).
  - Fewer, bigger tabs with icons: People, Activity, Pins, Paints, Settings. Status moved to the header, with a green
    dot when chat is being read.
  - Wider popup, options shown as cards with more space between them and easier-to-read descriptions.

## 3.9.0

**Pins**
- **Fixed missed pins.** Pinned messages are now read from Twitch's own data behind the pinned card (the message, who
  sent it and who pinned it), so pins are caught even when the card is collapsed, truncated or stacked behind a poll or
  hype train. The old text reading is kept as a fallback, pinned cards are no longer mistaken for chat rows, and new
  pins are noticed within a moment instead of every few seconds. Hype Chats are also saved from the chat connection.
- Each pin shows how long it stayed up ("Pinned for 50 min") or "Pinned now"; Hype Chats are labeled.
- **📌 button in chat** (next to the chat settings) lists this channel's pins without leaving Twitch.
- **Export** the pinned history (or just what your search/filter shows) as a text file.

**Stable volume**
- Loudness is measured the way loudness meters do (bass counts less, presence a bit more), so it matches what you hear.
- Sudden very loud moments (jump scares, alert sounds) are turned down at once instead of over a second.
- Each channel's settled level is remembered, so a new stream, a refresh or your next visit starts at the right volume.

**Read aloud**
- New "When the Twitch tab isn't in view" option (another tab, minimized, or another app).
- Emote names are left out by default ("hype KEKW KEKW" is read as "hype"; emote-only messages are skipped); turn on
  "Read emote names" to hear them.
- "Say who wrote it" can be turned off; the channel is only said when it changes.
- The same message is never read twice within a minute.

## 3.8.0

- **Stable volume** (Settings → Player & audio, or the player's 🎚 menu): evens out loud and quiet moments so you don't
  have to keep adjusting the volume. Loud jumps are pulled down within a fraction of a second (a limiter catches the first
  instant), quiet parts are raised gently after a short hold, silence is never boosted, and your own volume slider keeps
  working. Gentle / Normal / Strong; the 🎚 menu shows the adjustment live. Off by default.
- **Read aloud** (Settings → Read aloud): text-to-speech for highlighted messages, by default only while Firefox isn't
  in focus. Optionally also watchlist messages and @mentions/replies. Choose the voice, speed and volume, and test it.
  Links are read as "link" and emote spam is collapsed; if messages pile up it skips to the newest.
- **Pins tab**: a history of pinned chat messages. Messages pinned in Twitch chat are saved automatically, and you can
  pin any message yourself (right-click → Pin this message). Search, filter by channel or by who pinned it, copy, jump
  back to the message, remove, clear. Stored only on this computer.

## 3.7.0

- **Emote suggestions learn from you.** `;`, as-you-type, Tab completion and emote-menu search now rank by:
  what you send (recent use counts more, old use slowly fades), what you send **in this channel**, which emote you
  picked for what you typed (pick KEKHeim after typing `ke` and it comes first for `ke` next time), and what chat is
  spamming right now. Each suggestion says why: "your pick", "used 6× here", "used 20×", "popular in chat".
  Everything stays on this computer; Reset emote usage clears it.
- **Emote-only chat:** Twitch's servers only accept Twitch emotes from viewers there, so 7TV/BTTV/FFZ emotes can't be
  sent by any extension. Suggestions now put Twitch emotes first and mark the others "won't send in emote-only", and the
  emote-spam button only offers emotes you can send. **Moderators and the broadcaster** are exempt from emote-only, so
  for them 7TV emotes and the duplicate-message bypass keep working as normal.

## 3.6.0

- **Bypass duplicate message check** (like 7TV): send the same message again within 30 seconds. Every other repeat
  gets an invisible character at the end so Twitch accepts it. Works with Enter and the Chat button. It's skipped in
  emote-only chat, where Twitch would reject the invisible character as text (the emote-spam button now does the
  same). On by default; Chat → Emotes → Bypass duplicate message check.
- **Suggest emotes as you type** (like 7TV): matching emotes pop up for every word, no `;` needed. Tab inserts the
  highlighted one, ↑/↓ pick, Esc hides them for that word, and Enter still sends your message as typed. Off by
  default; Chat → Emotes → Suggest emotes as you type. Commands (`/ban …`) and @mentions are left alone.

## 3.5.2

- **Fixed VOD unmute not working.** It now also listens on Twitch's newer video hosts (twitchcdn.net and others), works
  for requests from Twitch's player worker, swaps every muted segment right away instead of checking each stretch
  first, and restores fMP4 VODs' muted init segment too. Originals that are already gone still fall back to the muted
  audio. Turn on Debug logging (Settings → Data) to see what it restored in the add-on's console.
- Needs permission for the extra Twitch video hosts, so Firefox asks once when updating.

## 3.5.1

- **Easier settings**: a search box on the Chat and Settings tabs filters every option as you type (press `/` to jump
  to it), and points you to matches on the other tab. Section chips at the top jump straight to a section, and every
  section folds open or closed with one click (remembered), plus Collapse all / Expand all.
- **VOD unmute is now in Settings**, in its own **VODs** section, next to **Player & audio** (moved from the Chat tab).
- A dismissible **"New in this version"** card links to the new options, which carry a **New** tag.
- Clearer section names: **Watchlist alerts** and **Watchlist highlight**.

## 3.5.0

- **VOD unmute**: muted parts of VODs play with their original audio when Twitch still has the unmuted segments
  (usually within about a day of the stream). The first segment of each muted stretch is checked before swapping, and
  any swapped segment that fails to load falls back to the muted one, so playback never breaks. On by default
  (Player → Unmute VODs). Needs new permissions to read Twitch's VOD playlists on its video CDNs (CloudFront, Akamai, ttvnw).
- **Emote suggestions now open with `;`** instead of `:` (type `;kek`, or just `;` for your most used emotes).
- **Spam popup opacity**: new slider in settings, from almost clear to solid. The popup turns solid while you hover it.

## 3.4.3

- **Personalized emote autocomplete:** typing `:` opens suggestions for your most-used emotes, ranked from your own emote usage history.
- Continue typing after the colon to filter suggestions; matching emotes are prioritized by how often you use them, with usage counts shown beside them.
- New installs without usage history fall back to favorites and recently used emotes.
- Uses the existing emote autocomplete setting and local usage statistics; no new permissions or external services.


## 3.4.2

- Stabilized the emote-spam popup by reusing its rows instead of rebuilding the interface on every chat message.
- Kept popup position synchronized with chat input while scrolling, resizing, and returning to the tab; constrained its height so it stays compact and scrollable when space is limited.
- Retained usable emote image URLs when Twitch's first DOM pass has no image source.
- Refreshed suggestions when any active spam wave expires and cleared stale suggestions when the feature is toggled off.
- Verified the chat editor actually clears before reporting a burst as sent; when Twitch rejects or disables sending, the text remains available for manual recovery.
- Automated tests pass. Live Twitch chat behavior still requires a real-browser check.


## 3.4.1

- **Smarter "Join in on emote spam" suggestions**: refreshes as the chat wave changes and shows up to three currently active emotes, ranked by activity, participation, and recency.
- **Compact one-click sending**: select an emote suggestion to send a burst without a separate Send button. Burst size is based on observed spam and capped to avoid oversized messages.
- Suggestions expire when the spam wave fades, and the popup uses a more compact, less intrusive layout.
- Added tests for active-suggestion ranking, expiry, duplicate handling, and login normalization.

## 3.4.0

- **Join in on emote spam** now shows up to **3 emotes** at once (newest on top), each with its own Send button.
- **Send as often as you like**: the button stays after you press it and counts how many times you sent it.
  Repeats get an invisible character at the end so Twitch doesn't block them as duplicate messages.
  The box closes 12 seconds after the last spam or click.

## 3.3.0

- **Deleted messages Twitch removes from chat come back**: when a moderator deletes a message or times someone out and
  Twitch takes the line out of chat entirely (or never draws it, because it was deleted within a split second or while
  chat was paused), the add-on puts it back where it was, marked "deleted" or "timed out", with links still clickable.
  Follows the "When a message is deleted" setting (show, crossed out, Twitch default, hide).
- Deleted and timed-out messages now have a **red background** (and a red edge on the left) so they stand out,
  instead of being faded. The "has been timed out / banned" lines in chat are red too.
- **Refresh button** ⟳ in the player's control bar: reloads the stream when it freezes or keeps buffering, without
  reloading the page (VODs keep their position). Turn it off in Chat → Player & audio.

## 3.2.1

- Fix: the stream delay didn't show. It's now also shown in the player's control bar (next to 🎚), so it appears even when
  Twitch's viewer count isn't found, and the delay is read from Twitch's player more reliably (with Twitch's own Video Stats
  and the buffer size as fallbacks).

## 3.2.0

- **BTTV and FFZ emotes** in chat, the emote menu, `:` suggestions and Tab completion, next to 7TV's
  (channel emotes win over global ones on a name clash: 7TV, then BTTV, then FFZ).
- **7TV personal emotes**: 7TV subscribers' personal emotes show on their messages.
- **Live emote updates**: added, removed and renamed 7TV and BTTV emotes change right away (FFZ within 10 minutes),
  with a line in chat saying what changed. Removed emotes turn back into text.
- Each provider can be switched on or off without reloading.

## 3.1.0

- **Stream delay** (⏳) next to the viewer count and watch time, colored by how far behind live you are. Click it to catch up.
- **Audio compressor** with light / medium (like 7TV's) / strong presets, makeup gain, a limiter against clipping and a live meter.
- **Volume boost** up to 400% and **mono**, from a new 🎚 button in the player or the Chat tab.
- **Better volume control**: scroll over the video (Shift for fine steps), middle-click to mute, on-screen volume, and each channel
  remembers its own volume.
- **No reloads needed**: Twitch tabs that were already open start working right after installing, updating or re-enabling
  the add-on (Status → Connect open tabs does it by hand), and turning 7TV emotes off takes them out of chat immediately.

## 3.0.0

- **7TV emotes** in chat (channel + global, zero-width emotes stack), with a big preview on hover. No 7TV extension needed.
- **Emote menu** (☺ next to the chat box): favorites, recently used, your most used, popular in this chat, 7TV, with search.
  Right-click any emote to favorite it. Your emote usage is counted on this computer and shown in the Chat tab.
- **`:` emote suggestions** and a **Tab completion carousel** while typing.
- **Join in on emote spam**: a button that sends the emote chat is spamming (only when you click it).
- **Message history**: ↑/↓ in an empty chat box.
- **Highlight words** (with color, sound, title flashing, optional notification; shown in Activity) and **highlight by badge**.
- **Filters** for words and people, **timestamps**, text size, alternating backgrounds, separators,
  **message details** on hover + Shift, and **hide shared chat**.
- **Deleted-message and deleted-link recovery**: see what a deleted or timed-out message said (links stay clickable),
  crossed out or hidden if you prefer.
- **Moderation**: ban/timeout lines in chat, a 🛡 moderation panel, Activity → Mod log, first-time / returning /
  timed-out-before marks, a copy of chat when it's cleared, and for moderators: hover purge/timeout/ban buttons and bulk removal
  (sent as Twitch's own chat commands). With "Twitch's mod tools first", moderators get Twitch's own card on name clicks.
- **Auto-claim** the channel-points bonus, Moments and Drops (plus an optional background Drops check every 30 minutes).
- The add-on now keeps a logged-out, read-only connection to Twitch chat for the channels you have open (can be turned off).
- Removed the active chatters counter next to the viewer count.

## 2.5.0

- **Active chatters** next to the viewer count (💬): how many different people chatted in the last 10 minutes
  (or 5 / 30 / 60 minutes, or since you opened the channel). Hover for both numbers. Twitch doesn't show who's
  connected to chat, so this counts people who actually sent a message in the chat your tab shows.
- Fix: dropdown settings that hold numbers (Activity history size, chatter window) were saved incorrectly;
  changing Activity history could clear the Activity log.

## 2.4.0

- **Mention & reply alerts**: a sound (Chime by default, your choice) when someone @mentions you or replies to you in chat,
  plus an optional desktop notification. They show in Activity with an "@ you" / "replied to you" tag and can be filtered.
- Your Twitch username is detected automatically from twitch.tv (or type it in Settings → Mentions & replies to you).
- Doesn't fire for your own messages, chat history, look-alike names (@alison ≠ @ali), or replies to other people;
  a burst of pings plays one sound.

## 2.3.0

- **Watch time**: tracks how long you watch each streamer (only while their stream is actually playing on their channel page)
  and shows it next to the live viewer count. Activity → Watch time lists every streamer with today / 7 days / all-time
  totals and a 7-day chart. The profile card shows your watch time on that streamer.
- Stored only on this computer (never synced or sent anywhere), with daily totals and viewing sessions kept for future features.
  Export, import (merges without double-counting) and reset in Settings → Watch time.
- Several tabs on the same stream count once; a sleeping computer doesn't add time; optional "only while the tab is visible".
- Paint and watch-time import/export open in the full page, because Firefox closes the toolbar popup for file pickers.

## 2.2.0

- **Nametag paints**: free custom name styles — solid colors, multi-stop and radial gradients, static or animated rainbows,
  glow/shadow, outline and weight — with a live Twitch-style preview, 12 presets, favorites, import/export.
- **Share paints**: publish your paint (verified with Twitch sign-in) so other Chat Watcher users see it. Needs the paint
  server in `server/` to be deployed. Viewers opt in to seeing others' paints.
- Hide any one person's paint from their profile card; turn animation or paints off; reduced-motion respected;
  7TV-painted names left alone by default.
- Profile card now uses the extension's own stylesheet, so it renders even on pages with strict style policies.

## 2.1.1

- Security hardening: the add-on now asks only for access to twitch.tv instead of all browser tabs.
- Badge images shown in the profile card are copied without any page attributes.
- Release workflow: Mozilla signing keys are only visible to the signing step, actions are pinned to exact versions.

## 2.1.0

- **Profile card**: click a name or @mention in chat to see that person's recent messages, watch or unwatch them, change their color, or open Twitch's own card. Configurable in Settings (click, Ctrl+click, or off).
- **Jump to message**: Activity entries, profile-card messages and desktop notifications scroll chat to the exact message and flash it.
- **Firefox Sync**: the watchlist and settings sync across computers signed in to Firefox. Message counts and activity stay local.
- Installable signed releases with automatic updates.
- Requires Firefox 140 or newer.

## 2.0.0

- Popup and settings page with People, Activity, Settings and Status tabs.
- Per-person colors, sounds, notes and pause switch; message counts and last-seen.
- Sound choices, volume, cooldown, desktop notifications, tab-title flashing.
- Highlight styles, channel filter, backlog skipping, backup import/export.
- Right-click "Watch this chat user".
- Sturdier chat detection (live, VOD, 7TV, FrankerFaceZ) that ignores mentions and replies.
