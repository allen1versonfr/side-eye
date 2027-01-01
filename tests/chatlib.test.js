// Run with: node --test tests/
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../chatlib.js");

test("chat previews use the actual image and restrict metadata requests to supported providers", () => {
  const image = L.chatLinkPreview("Look (https://i.imgur.com/picture.PNG?size=large).");
  assert.equal(image.image, "https://i.imgur.com/picture.PNG?size=large");
  assert.equal(L.chatLinkPreview("https://127.0.0.1/picture.png"), null);
  assert.equal(L.chatLinkPreview("https://user@example.org/picture.png"), null);
  assert.equal(L.chatLinkPreview("https://youtube.com.example.org/watch?v=dQw4w9WgXcQ"), null);
  const youtube = L.chatLinkPreview("https://youtu.be/dQw4w9WgXcQ?si=tracking");
  assert.equal(youtube.image, "https://i.ytimg.com/vi/dQw4w9WgXcQ/mqdefault.jpg");
  assert.equal(new URL(youtube.metadata).searchParams.get("url"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  const post = L.chatLinkPreview("https://twitter.com/TwitterDev/status/560070183650213889/photo/1");
  assert.equal(new URL(post.metadata).origin, "https://publish.x.com");
  assert.equal(new URL(post.metadata).searchParams.get("url"), "https://x.com/TwitterDev/status/560070183650213889");
  assert.equal(L.chatLinkPreview("https://www.instagram.com/reels/example/?igsh=tracking").embed, "https://www.instagram.com/reel/example/embed/");
  const tiktok = L.chatLinkPreview("https://www.tiktok.com/@scout2015/video/6718335390845095173?foo=bar");
  assert.equal(tiktok.embed, "https://www.tiktok.com/player/v1/6718335390845095173?autoplay=0&music_info=0");
  assert.equal(L.tiktokEmbed("1234/evil"), null);
  const reddit = L.chatLinkPreview("https://redd.it/135shj5");
  assert.equal(new URL(reddit.metadata).searchParams.get("url"), "https://www.reddit.com/r/all/comments/135shj5/");
  assert.equal(L.redditEmbed('<a href="https://www.reddit.com/r/reddit/comments/135shj5/example/">Post</a>'),
    "https://embed.reddit.com/r/reddit/comments/135shj5/example/?embed=true");
  assert.equal(L.redditEmbed('<a href="https://www.reddit.com.example.org/r/reddit/comments/135shj5/">Post</a>'), null);
});

test("Discord image previews preserve signed CDN and media-proxy links", () => {
  const signed = "https://cdn.discordapp.com/attachments/123/456/clipboard.png?ex=abcd&is=1234&hm=fedc";
  const proxy = "https://media.discordapp.net/attachments/123/456/clipboard?ex=abcd&is=1234&hm=fedc&format=webp&width=800";
  for (const link of [signed, proxy]) {
    const preview = L.chatLinkPreview(link);
    assert.equal(preview.label, "Discord image");
    assert.equal(preview.href, link);
    assert.equal(preview.image, link);
  }
  assert.equal(L.chatLinkPreview("https://cdn.discordapp.com/attachments/123/456/video.mp4"), null);
  assert.equal(L.chatLinkPreview("https://discord.com/channels/123/456/789"), null);
});

test("parseIrc reads tags, prefix, command and trailing text", () => {
  const m = L.parseIrc("@badge-info=;badges=moderator/1,subscriber/12;display-name=Some\\sOne;id=abc;first-msg=1 :someone!someone@someone.tmi.twitch.tv PRIVMSG #chan :hello there: friend\r\n");
  assert.equal(m.command, "PRIVMSG");
  assert.equal(m.nick, "someone");
  assert.deepEqual(m.params, ["#chan", "hello there: friend"]);
  assert.equal(m.tags["display-name"], "Some One");
  assert.equal(m.tags["badge-info"], "");
  assert.equal(L.parseIrc("PING :tmi.twitch.tv").params[0], "tmi.twitch.tv");
  assert.equal(L.parseIrc(""), null);
  assert.equal(L.parseIrc("@only-tags"), null);
});

test("unescapeTag handles Twitch's escapes", () => {
  assert.equal(L.unescapeTag("a\\sb\\:c\\\\d\\n"), "a b;c\\d\n");
});

test("ircEvent turns PRIVMSG into a chat message", () => {
  const ev = L.ircEvent(L.parseIrc("@badges=vip/1;color=#FF0000;display-name=Bob;id=m1;login=bob;room-id=1;source-room-id=2;tmi-sent-ts=1700000000000;returning-chatter=1 :bob!bob@bob.tmi.twitch.tv PRIVMSG #Chan :\x01ACTION waves\x01"));
  assert.equal(ev.k, "msg");
  assert.equal(ev.ch, "chan");
  assert.equal(ev.login, "bob");
  assert.equal(ev.text, "waves");
  assert.equal(ev.action, true);
  assert.equal(ev.time, 1700000000000);
  assert.deepEqual(ev.badges, { vip: "1" });
  assert.equal(ev.returning, true);
  assert.equal(ev.first, false);
  assert.equal(ev.source, "2");
  assert.equal(ev.color, "#FF0000");
});

test("ircEvent reads deletes, bans, timeouts, clears and room state", () => {
  const del = L.ircEvent(L.parseIrc("@login=bob;target-msg-id=m1;tmi-sent-ts=5 :tmi.twitch.tv CLEARMSG #chan :bad link https://x.y"));
  assert.deepEqual(del, { k: "del", ch: "chan", id: "m1", login: "bob", text: "bad link https://x.y", time: 5 });
  const to = L.ircEvent(L.parseIrc("@ban-duration=600;tmi-sent-ts=6 :tmi.twitch.tv CLEARCHAT #chan :Bob"));
  assert.equal(to.k, "ban");
  assert.equal(to.login, "bob");
  assert.equal(to.duration, 600);
  assert.equal(to.permanent, false);
  const ban = L.ircEvent(L.parseIrc("@tmi-sent-ts=7 :tmi.twitch.tv CLEARCHAT #chan :bob"));
  assert.equal(ban.permanent, true);
  assert.equal(L.ircEvent(L.parseIrc("@tmi-sent-ts=8 :tmi.twitch.tv CLEARCHAT #chan")).k, "clear");
  assert.deepEqual(L.ircEvent(L.parseIrc("@room-id=123;slow=0 :tmi.twitch.tv ROOMSTATE #chan")), { k: "room", ch: "chan", room: "123" });
  assert.equal(L.ircEvent(L.parseIrc(":tmi.twitch.tv 001 justinfan1 :Welcome")), null);
});

test("sevenTvSet keeps valid emotes, builds safe URLs and flags zero-width", () => {
  const set = L.sevenTvSet([
    { id: "a1", name: "KEKW", flags: 0, data: { id: "60ae", animated: false, flags: 0, host: { url: "//cdn.7tv.app/emote/60ae", files: [{ name: "1x.webp", width: 32, height: 32 }] } } },
    { id: "a2", name: "RainTime", flags: 1, data: { id: "60af", animated: true, flags: 256, host: { url: "//cdn.7tv.app/emote/60af", files: [] } } },
    { id: "a3", name: "Evil", data: { id: "60b0", host: { url: "https://evil.example/emote/60b0" } } },
    { id: "a4", name: "has space", data: { id: "60b1" } },
    { id: "a5", name: "KEKW", data: { id: "60b2" } },
    { name: "NoId", data: { id: "../../x" } },
    null
  ]);
  assert.deepEqual(set.map((e) => e.n), ["KEKW", "RainTime", "Evil"]);
  assert.equal(set[0].u, "https://cdn.7tv.app/emote/60ae");
  assert.equal(set[0].w, 32);
  assert.equal(set[0].z, false);
  assert.equal(set[1].z, true);
  assert.equal(set[1].a, true);
  assert.equal(set[2].u, "https://cdn.7tv.app/emote/60b0"); // foreign host replaced
});

test("compileTerms matches whole words, phrases and regexes, case-insensitively", () => {
  const t = L.compileTerms("gg\nmy clip, /^!giveaway\\b/\n/[invalid/\n");
  assert.equal(t.length, 3);
  assert.equal(L.matchTerms(t, "GG wp"), "gg");
  assert.equal(L.matchTerms(t, "eggs"), null);
  assert.equal(L.matchTerms(t, "watch My Clip now"), "my clip");
  assert.equal(L.matchTerms(t, "!giveaway enter"), "/^!giveaway\\b/");
  assert.equal(L.matchTerms(t, "no !giveaway"), null);
  assert.equal(L.matchTerms(L.compileTerms("c++"), "i like c++ a lot"), "c++");
  assert.equal(L.matchTerms(L.compileTerms("pokémon"), "Pokémon time"), "pokémon");
});

test("loginSet keeps valid usernames", () => {
  assert.deepEqual([...L.loginSet("Nightbot, @StreamElements\nnot valid!, x")], ["nightbot", "streamelements", "x"]);
});

test("msgKey pairs the on-screen text with the IRC text", () => {
  assert.equal(L.msgKey("  Hello   WORLD ​"), "hello world");
  assert.equal(L.msgKey("@someone hi there"), L.msgKey("hi there"));
  assert.equal(L.msgKey("x".repeat(500)).length, 120);
});

test("spamDetector fires once per emote when enough people spam it", () => {
  const d = L.spamDetector({ windowMs: 10000, minMessages: 4, minUsers: 3, cooldownMs: 60000 });
  let t = 1000;
  assert.equal(d.add(["KEKW"], "a", t), null);
  assert.equal(d.add(["KEKW"], "a", (t += 100)), null);
  assert.equal(d.add(["KEKW", "KEKW"], "b", (t += 100)), null); // same emote twice in one message counts once
  const hit = d.add(["KEKW"], "c", (t += 100));
  assert.deepEqual(hit, { name: "KEKW", count: 4, users: 3 });
  assert.equal(d.add(["KEKW"], "d", (t += 100)), null); // cooldown
  assert.equal(d.add(["OMEGALUL"], "a", 50000), null);
  // old messages fall out of the window
  const d2 = L.spamDetector({ windowMs: 1000, minMessages: 3, minUsers: 1 });
  d2.add(["x"], "a", 0);
  d2.add(["x"], "a", 500);
  assert.equal(d2.add(["x"], "a", 2000), null);
});

test("spamDetector ranks and refreshes active emote waves", () => {
  const d = L.spamDetector({ windowMs: 10000, minMessages: 2, minUsers: 2, cooldownMs: 60000 });
  d.add(["A"], "alice", 1000);
  d.add(["A", "B"], "bob", 1100);
  const hit = d.add(["B"], "cara", 1200);
  assert.ok(hit);
  const active = d.active(1200);
  assert.deepEqual(active.map((x) => x.name), ["B", "A"]);
  assert.equal(active[0].users, 2);
  assert.equal(active[0].count, 2);
  assert.deepEqual(d.active(12000), []);
});

test("spamDetector counts one occurrence per emote per message and normalizes logins", () => {
  const d = L.spamDetector({ windowMs: 10000, minMessages: 2, minUsers: 2, cooldownMs: 60000 });
  d.add(["KEKW", "KEKW"], "Alice", 1000);
  assert.equal(d.add(["KEKW"], "alice", 1100), null);
  assert.equal(d.active(1100).length, 0);
  const hit = d.add(["KEKW"], "Bob", 1200);
  assert.equal(hit.name, "KEKW");
  assert.equal(hit.users, 2);
});

test("topEmotes sorts by count, then most recent", () => {
  const top = L.topEmotes({ a: { n: 2, last: 1 }, b: { n: 5, last: 1 }, c: { n: 2, last: 9 }, d: { n: 0 } }, 3);
  assert.deepEqual(top.map((e) => e.name), ["b", "c", "a"]);
});

test("fmtDuration", () => {
  assert.equal(L.fmtDuration(1), "1s");
  assert.equal(L.fmtDuration(600), "10m");
  assert.equal(L.fmtDuration(7200), "2h");
  assert.equal(L.fmtDuration(1209600), "14d");
});

test("bttvEmote builds CDN URLs and marks overlay emotes", () => {
  const e = L.bttvEmote({ id: "5e76d338d6581c3724c0f0b2", code: "catJAM", imageType: "gif" });
  assert.equal(e.p, "bttv");
  assert.equal(e.a, true);
  assert.equal(e.s[0], "https://cdn.betterttv.net/emote/5e76d338d6581c3724c0f0b2/1x.webp");
  assert.equal(L.bttvEmote({ id: "5849c9a4f52be01a7ee5f79d", code: "IceCold" }).z, true);
  assert.equal(L.bttvEmote({ id: "../x", code: "bad" }), null);
  assert.equal(L.bttvEmote({ id: "5e76d338d6581c3724c0f0b2", code: "two words" }), null);
});

test("ffzSets reads sets, skips modifiers and falls back to existing sizes", () => {
  const data = { default_sets: [3], sets: {
    3: { emoticons: [{ id: 25927, name: "CatBag", urls: { 1: "//x", 2: "//x" }, width: 32, height: 32 }, { id: 9, name: "ffzW", modifier: true }] },
    4: { emoticons: [{ id: 1, name: "Other", urls: { 1: "//x" } }] }
  } };
  const g = L.ffzSets(data, data.default_sets);
  assert.deepEqual(g.map((e) => e.n), ["CatBag"]);
  assert.deepEqual(g[0].s, ["https://cdn.frankerfacez.com/emote/25927/1", "https://cdn.frankerfacez.com/emote/25927/2", "https://cdn.frankerfacez.com/emote/25927/2"]);
  assert.equal(L.ffzSets(data).length, 2);
});

test("mergeEmotes keeps the first emote for a name", () => {
  const m = L.mergeEmotes([{ n: "a", p: "7tv" }], [{ n: "a", p: "bttv" }, { n: "b", p: "bttv" }], null, [{ n: "c", p: "ffz" }]);
  assert.deepEqual(m.map((e) => e.n + ":" + e.p), ["a:7tv", "b:bttv", "c:ffz"]);
});

test("apply7tvChange adds, removes and renames emotes", () => {
  const entry = (id, name) => ({ id, name, data: { id, name, host: { url: "//cdn.7tv.app/emote/" + id } } });
  const list = L.sevenTvSet([entry("a1", "KEKW"), entry("b2", "OMEGALUL")]);
  const r = L.apply7tvChange(list, {
    id: "set1",
    pushed: [{ key: "emotes", index: 2, value: entry("c3", "catJAM") }],
    pulled: [{ key: "emotes", index: 1, old_value: entry("b2", "OMEGALUL") }],
    updated: [{ key: "emotes", old_value: entry("a1", "KEKW"), value: entry("a1", "KEKL") }]
  });
  assert.deepEqual(r.list.map((e) => e.n).sort(), ["KEKL", "catJAM"]);
  assert.deepEqual(r.added.sort(), ["KEKL", "catJAM"]);
  assert.deepEqual(r.removed.sort(), ["KEKW", "OMEGALUL"]);
  assert.deepEqual(L.apply7tvChange(list, { pushed: [{ key: "name", value: "x" }] }).added, []);
});

test("sevenEntitlement finds the Twitch login and the personal set", () => {
  const body = { id: "e1", kind: "entitlement", object: { id: "e1", kind: "EMOTE_SET", ref_id: "61f0aa", user: { id: "u1", connections: [{ platform: "YOUTUBE", username: "nope" }, { platform: "TWITCH", id: "123", username: "SomeOne" }] } } };
  assert.deepEqual(L.sevenEntitlement(body), { kind: "EMOTE_SET", ref: "61f0aa", login: "someone" });
  assert.equal(L.sevenEntitlement({ object: { kind: "EMOTE_SET", ref_id: "x", user: { connections: [] } } }), null);
  assert.equal(L.sevenEntitlement(null), null);
});

test("unmutePlaylist swaps muted segments and init maps for the originals", () => {
  const ts = "#EXTM3U\n#EXT-X-TWITCH-TOTAL-SECS:50\n#EXTINF:10.000,\n0.ts\n#EXTINF:10.000,\n1-muted.ts\n#EXTINF:10.000,\n2-unmuted.ts\n#EXTINF:10.000,\nhttps://x.cloudfront.net/a/chunked/7-muted.ts?t=1\n";
  const r = L.unmutePlaylist(ts);
  assert.equal(r.text, "#EXTM3U\n#EXT-X-TWITCH-TOTAL-SECS:50\n#EXTINF:10.000,\n0.ts\n#EXTINF:10.000,\n1.ts\n#EXTINF:10.000,\n2-unmuted.ts\n#EXTINF:10.000,\nhttps://x.cloudfront.net/a/chunked/7.ts?t=1\n");
  assert.deepEqual(r.swaps, [["1.ts", "1-muted.ts"], ["https://x.cloudfront.net/a/chunked/7.ts?t=1", "https://x.cloudfront.net/a/chunked/7-muted.ts?t=1"]]);

  const mp4 = "#EXTM3U\r\n#EXT-X-MAP:URI=\"init-0-muted.mp4\"\r\n#EXTINF:2,\r\n5-muted.mp4\r\n#EXTINF:2,\r\n6.mp4\r\n";
  const m = L.unmutePlaylist(mp4);
  assert.equal(m.text, "#EXTM3U\r\n#EXT-X-MAP:URI=\"init-0.mp4\"\r\n#EXTINF:2,\r\n5.mp4\r\n#EXTINF:2,\r\n6.mp4\r\n");
  assert.equal(m.swaps.length, 2);
});

test("unmutePlaylist leaves master playlists and clean playlists alone", () => {
  const master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhttps://x/chunked/index-muted-ABC.m3u8\n";
  assert.deepEqual(L.unmutePlaylist(master), { text: master, swaps: [] });
  assert.deepEqual(L.unmutePlaylist("#EXTM3U\n0.ts\n").swaps, []);
  assert.deepEqual(L.unmutePlaylist("not a playlist 1-muted.ts").swaps, []);
});

test("ircEvent reports emote-only mode from ROOMSTATE when it's included", () => {
  const full = L.ircEvent(L.parseIrc("@emote-only=1;room-id=5;slow=0 :tmi.twitch.tv ROOMSTATE #chan"));
  assert.deepEqual(full, { k: "room", ch: "chan", room: "5", emoteOnly: true });
  const off = L.ircEvent(L.parseIrc("@emote-only=0;room-id=5 :tmi.twitch.tv ROOMSTATE #chan"));
  assert.equal(off.emoteOnly, false);
  const other = L.ircEvent(L.parseIrc("@slow=10;room-id=5 :tmi.twitch.tv ROOMSTATE #chan"));
  assert.equal("emoteOnly" in other, false);
});

test("rankEmotes learns from use, this channel, picks and chat, and keeps prefix matches first", () => {
  const now = Date.UTC(2026, 9, 30);
  const day = 86400000;
  const cands = [
    { name: "KEKW", p: "7tv" }, { name: "KEKHeim", p: "bttv" }, { name: "Kappa", p: "twitch" },
    { name: "OMEGALUL", p: "7tv" }, { name: "pepeKEK", p: "7tv" }
  ];
  const names = (r) => r.map((x) => x.e.name);

  // nothing learned yet: prefix matches before substring matches, shorter first
  assert.deepEqual(names(L.rankEmotes(cands, "ke", { now })), ["KEKW", "KEKHeim", "pepeKEK"]);

  // you send KEKHeim a lot (recently) -> it moves up
  const stats = { KEKHeim: { n: 20, last: now - day } };
  assert.deepEqual(names(L.rankEmotes(cands, "ke", { now, stats })).slice(0, 2), ["KEKHeim", "KEKW"]);

  // old use fades but still counts
  const oldStats = { KEKHeim: { n: 3, last: now - 200 * day } };
  const fresh = L.rankEmotes(cands, "ke", { now, stats: { KEKHeim: { n: 3, last: now } } })[0].score;
  const faded = L.rankEmotes(cands, "ke", { now, stats: oldStats }).find((x) => x.e.name === "KEKHeim").score;
  assert.ok(faded < fresh);

  // what you use in this channel beats your overall habits
  let learn = L.learnRecord({}, { channel: "chan", used: Array(6).fill("KEKW") }, now);
  const here = L.rankEmotes(cands, "ke", { now, stats, learn, channel: "chan" });
  assert.equal(here[0].e.name, "KEKW");
  assert.equal(here[0].why, "used 6× here");

  // picking a suggestion for what you typed makes it first for that text (and close variants)
  learn = L.learnRecord(learn, { pick: { typed: "ke", name: "pepeKEK" } }, now);
  learn = L.learnRecord(learn, { pick: { typed: "ke", name: "pepeKEK" } }, now);
  assert.equal(L.rankEmotes(cands, "ke", { now, stats, learn, channel: "chan" })[0].e.name, "pepeKEK");
  assert.equal(L.rankEmotes(cands, "kek", { now, learn })[0].e.name, "pepeKEK");
  assert.equal(L.rankEmotes(cands, "ke", { now, learn })[0].why, "your pick");

  // chat's current favorite helps when you have no history
  const popular = new Map([["KEKHeim", { n: 40, last: now - 1000 }]]);
  assert.equal(L.rankEmotes(cands, "ke", { now, popular })[0].e.name, "KEKHeim");

  // emote-only: Twitch emotes first
  assert.equal(L.rankEmotes(cands, "", { now, stats, emoteOnly: true })[0].e.name, "Kappa");
});

test("learnRecord keeps its storage bounded", () => {
  let learn = {};
  for (let i = 0; i < 80; i++) learn = L.learnRecord(learn, { channel: "c" + i, used: ["A"] }, i);
  assert.equal(Object.keys(learn.ch).length, 60);
  assert.ok(!learn.ch.c0 && learn.ch.c79);
  for (let i = 0; i < 300; i++) learn = L.learnRecord(learn, { channel: "c79", used: ["E" + i] }, 1000 + i);
  assert.equal(Object.keys(learn.ch.c79).length, 250);
  for (let i = 0; i < 20; i++) learn = L.learnRecord(learn, { pick: { typed: "k", name: "N" + i } }, i);
  assert.equal(Object.keys(learn.picks.k).length, 8);
  assert.equal(L.learnRecord(null, {}).ch && true, true);
});

test("levelerStep pulls loud parts down fast, raises quiet parts slowly, and ignores silence", () => {
  const run = (st, db, secs, preset = "normal") => {
    for (let t = 0; t < secs; t += 0.05) st = L.levelerStep(st, db, 0.05, preset);
    return st;
  };
  let st = run(null, -20, 3);
  assert.ok(Math.abs(st.gain) < 0.5, "on-target audio stays untouched");

  st = run(st, -6, 0.5); // something 14 dB too loud
  assert.ok(st.gain < -10, `loud part cut quickly (${st.gain.toFixed(1)} dB)`);

  const afterLoud = run(st, -32, 1); // quiet again: held for a moment
  assert.ok(afterLoud.gain < st.gain + 2.5, "no instant jump back up");
  const later = run(afterLoud, -32, 10);
  assert.ok(Math.abs(later.gain - 12) < 0.5, `quiet part raised to target (${later.gain.toFixed(1)} dB)`);

  const silent = run(later, -90, 10);
  assert.ok(Math.abs(silent.gain - later.gain) < 0.01, "silence doesn't change the gain");

  const gentle = run(null, -40, 20, "gentle");
  assert.ok(gentle.gain <= 6 + 1e-9, "gentle never boosts more than 6 dB");
});

test("ttsText makes chat readable aloud", () => {
  assert.equal(L.ttsText("Bob", "chan", "check https://x.y/z KEKW KEKW KEKW nice"), "Bob in chan: check link KEKW nice");
  assert.equal(L.ttsText("Bob", "", "  "), "Bob: sent a message");
  const long = L.ttsText("A", "", Array.from({ length: 100 }, (_, i) => "w" + i).join(" "), 30);
  assert.ok(long.endsWith("…") && long.length < 45);
});

test("levelerStep leaves room for downstream boost and holds gain through pauses", () => {
  let unboosted = null;
  let boosted = null;
  for (let i = 0; i < 240; i++) {
    unboosted = L.levelerStep(unboosted, -32, 0.05, "normal", -17);
    boosted = L.levelerStep(boosted, -32, 0.05, "normal", -9);
  }
  assert.ok(unboosted.gain > 11);
  assert.ok(boosted.gain > 5 && boosted.gain <= 6);
  const pause = L.levelerStep(boosted, -80, 0.25, "normal");
  assert.equal(pause.gain, boosted.gain);
  assert.equal(pause.loud, boosted.loud);
});

test("addPin keeps one copy per message, newest first, and remembers you pinned it", () => {
  let r = L.addPin([], { ch: "Chan", login: "Bob", display: "Bob", text: "hello  world", by: "twitch" });
  assert.equal(r.added, true);
  assert.equal(r.pins[0].ch, "chan");
  assert.equal(r.pins[0].text, "hello world");
  // Twitch shows the same pin again -> nothing new
  const again = L.addPin(r.pins, { ch: "chan", login: "bob", text: "hello world", by: "twitch" });
  assert.equal(again.added, false);
  assert.equal(again.pins.length, 1);
  // you pin it too -> moves to the top as yours, same id
  r = L.addPin(L.addPin(r.pins, { ch: "x", login: "amy", text: "other", by: "you" }).pins, { ch: "chan", login: "bob", text: "hello world", by: "you" });
  assert.equal(r.pins.length, 2);
  assert.equal(r.pins[0].by, "you");
  assert.equal(r.pins[0].id, again.pins[0].id);
  assert.equal(L.addPin(r.pins, { text: "   " }).added, false);
  assert.equal(L.addPin(Array.from({ length: 5 }, (_, i) => ({ ch: "c", login: "u", text: "t" + i })), { text: "new" }, 5).pins.length, 5);
});

test("levelerStep ducks a sudden blast at once and can leave names out of speech", () => {
  let st = null;
  for (let t = 0; t < 10; t += 0.05) st = L.levelerStep(st, -32, 0.05, "normal"); // quiet stream, boosted
  assert.ok(st.gain > 11);
  const blast = L.levelerStep(st, -4, 0.05, "normal"); // jump scare: 28 dB louder in one step
  assert.ok(blast.gain <= -20 + 6 + 4 + 1e-9, `ducked immediately (${blast.gain.toFixed(1)} dB)`);
  assert.equal(L.ttsText("Bob", "", "hi", { names: false }), "hi");
  assert.equal(L.ttsText("Bob", "chan", "hi", { names: false }), "In chan: hi");
  assert.equal(L.ttsText("Bob", "", "hi", 50), "Bob: hi");
});

test("pins: Hype Chats from IRC, merging by Twitch's pin id, and ended pins", () => {
  const hype = L.ircEvent(L.parseIrc("@display-name=Galaxy;id=h1;login=galaxy;pinned-chat-paid-amount=170;pinned-chat-paid-is-system-message=0;room-id=1 :galaxy!galaxy@galaxy.tmi.twitch.tv PRIVMSG #chan :SCIENCE"));
  assert.equal(hype.paidPin, true);
  const sys = L.ircEvent(L.parseIrc("@id=h2;pinned-chat-paid-amount=7500;pinned-chat-paid-is-system-message=1 :x!x@x.tmi.twitch.tv PRIVMSG #chan :User sent Hype Chat"));
  assert.equal(sys.paidPin, undefined);

  // read from the screen first (no id), then from React (with id and pinner): one pin, filled in
  let r = L.addPin([], { ch: "chan", login: "viewer", display: "Viewer", text: "drop at 9", by: "twitch" });
  r = L.addPin(r.pins, { ch: "chan", login: "viewer", display: "Viewer", text: "drop at 9", by: "twitch", pinId: "p1", pinner: "Mod" });
  assert.equal(r.pins.length, 1);
  assert.equal(r.pins[0].pinId, "p1");
  assert.equal(r.pins[0].pinner, "Mod");
  // same id, slightly different text (emote spacing) -> still the same pin
  assert.equal(L.addPin(r.pins, { ch: "chan", login: "viewer", text: "drop  at 9 ", by: "twitch", pinId: "p1" }).pins.length, 1);

  const ended = L.endPin(r.pins, { ch: "chan", pinId: "p1" }, 5000);
  assert.equal(ended.ended, true);
  assert.equal(ended.pins[0].endedAt, 5000);
  assert.equal(L.endPin(ended.pins, { ch: "chan", pinId: "p1" }).ended, false);
  // pinned again later: "ended" is cleared
  assert.equal(L.addPin(ended.pins, { ch: "chan", login: "viewer", text: "drop at 9", by: "twitch", pinId: "p1" }).pins[0].endedAt, undefined);
});

test("keepWorking keeps a provider's emotes when its refresh fails", () => {
  const prev = { room: "1", seven: [{ n: "KEKW" }], sevenSet: "s1", sevenUser: "u1", bttv: [{ n: "catJAM" }], ffz: [], have: { seven: true, bttv: true, ffz: true }, t: 1 };
  // 7TV failed, BTTV worked
  const fresh = { room: "1", seven: [], sevenSet: "", sevenUser: "", bttv: [{ n: "pepeD" }], ffz: [], have: { seven: true, bttv: true, ffz: true }, failed: { seven: true }, t: 2 };
  const r = L.keepWorking(prev, fresh);
  assert.deepEqual(r.seven, [{ n: "KEKW" }]);
  assert.equal(r.sevenSet, "s1");
  assert.deepEqual(r.bttv, [{ n: "pepeD" }]);
  // the channel lookup itself failed: keep everything
  const all = L.keepWorking(prev, { room: "", seven: [], bttv: [], ffz: [], have: prev.have, failed: { room: true, seven: true, bttv: true, ffz: true } });
  assert.deepEqual(all.seven, prev.seven);
  assert.deepEqual(all.bttv, prev.bttv);
  // first load: nothing to keep
  assert.equal(L.keepWorking(null, fresh), fresh);
  // a real change (no failure) still goes through
  assert.deepEqual(L.keepWorking(prev, { ...fresh, seven: [{ n: "OMEGALUL" }], failed: {} }).seven, [{ n: "OMEGALUL" }]);
});

test("barEmotes shows your usable emotes for the channel, then favorites, then filler", () => {
  const now = 1e12;
  const stats = {
    Kappa: { n: 3, last: now, p: "twitch" },
    KEKW: { n: 50, last: now, p: "7tv" },
    elsewhere: { n: 99, last: now, p: "7tv" } // another channel's emote
  };
  const learn = L.learnRecord({}, { channel: "chan", used: ["Kappa", "Kappa", "Kappa", "Kappa", "Kappa", "Kappa", "Kappa"] }, now);
  const usable = (name, p) => (name === "elsewhere" ? null : { name, p });
  const opts = { stats, learn, now, usable, channel: "chan", favs: [{ name: "Fav", p: "bttv" }], filler: [{ name: "KEKW", p: "7tv" }, { name: "catJAM", p: "7tv" }] };
  const names = (o) => L.barEmotes({ ...opts, ...o }).map((e) => e.name);
  assert.deepEqual(names({}), ["Kappa", "KEKW", "Fav", "catJAM"]);
  assert.deepEqual(names({ channel: "other" })[0], "KEKW");
  assert.deepEqual(names({ limit: 2 }), ["Kappa", "KEKW"]);
  assert.deepEqual(names({ emoteOnly: true }), ["Kappa"]);
  assert.deepEqual(L.barEmotes({ usable }), []);
});

test("catchUpPlan offers only when behind with enough buffered video to use", () => {
  const plan = (latency, buffer) => L.catchUpPlan({ latency, buffer }, 8);
  assert.equal(plan(12, 9).offer, true);
  assert.equal(plan(12, 9).gain, 6.5);
  assert.equal(plan(12, 3).offer, false); // far behind, but nothing to speed through
  assert.equal(plan(5, 4.5).offer, false);
  assert.equal(plan(null, 10).offer, true); // Twitch didn't report the delay
  assert.equal(plan(6, 2.5).done, true);
  assert.equal(plan(3, 8).done, true);
  assert.equal(L.catchUpPlan(null, 8).offer, false);
});

test("draftImage finds only direct image links in a message being typed", () => {
  assert.equal(L.draftImage("look https://i.imgur.com/a.png lol").image, "https://i.imgur.com/a.png");
  assert.equal(L.draftImage("https://youtu.be/dQw4w9WgXcQ"), null);
  assert.equal(L.draftImage("https://127.0.0.1/a.png"), null);
  assert.equal(L.draftImage("https://i.imgur.com/a.pn"), null);
  assert.equal(L.draftImage(""), null);
});

test("ircEvent carries the whole message a reply answers", () => {
  const ev = L.ircEvent(L.parseIrc("@display-name=Bob;id=m2;reply-parent-display-name=Amy;reply-parent-msg-body=is\\sit\\sout\\:\\syes?;reply-parent-msg-id=m1;reply-parent-user-login=amy :bob!bob@bob.tmi.twitch.tv PRIVMSG #chan :@Amy yep"));
  assert.deepEqual([ev.reply, ev.replyId, ev.replyName, ev.replyText], ["amy", "m1", "Amy", "is it out; yes?"]);
  assert.equal("replyId" in L.ircEvent(L.parseIrc("@id=m3 :bob!bob@bob.tmi.twitch.tv PRIVMSG #chan :hi")), false);
});

test("mentions finds tagged names, not email addresses", () => {
  assert.deepEqual(L.mentions("@Bob, no way (@amy_1) me@example.com @bob"), ["bob", "amy_1"]);
  assert.deepEqual(L.mentions("no tags"), []);
});

test("rankReplied picks the message most likely being answered", () => {
  const at = 1e12;
  const msg = (secondsAgo, text, live = true) => ({ t: at - secondsAgo * 1000, text, live });
  const best = (msgs, text) => (L.rankReplied(msgs, { t: at, login: "bob", text, live: true })[0] || { m: {} }).m.text;
  // nothing else to go on: the latest one there was time to read
  assert.equal(best([msg(90, "old one"), msg(12, "recent one")], "@amy lol no"), "recent one");
  assert.equal(best([msg(15, "is this game good"), msg(0.5, "brb")], "@amy absolutely it is"), "is this game good");
  // shared words and an ongoing conversation beat a newer message
  assert.equal(best([msg(50, "elden ring is overrated"), msg(8, "what time is it")], "@amy elden ring is a masterpiece"), "elden ring is overrated");
  assert.equal(best([msg(40, "@bob you never play support"), msg(15, "nice clip")], "@amy lies"), "@bob you never play support");
  // too long ago to be about it; messages loaded with the channel have no real time, so order counts
  assert.equal(best([msg(3600, "an hour ago")], "@amy what"), undefined);
  assert.equal(best([msg(0, "first", false), msg(0, "second", false)], "@amy ok"), "second");
});

test("who's here: a listed chat gives a real yes or no", () => {
  const r = L.newRoster();
  const feed = (line, now) => L.rosterApply(r, L.parseIrc(line), "justinfan123", now);
  feed(":justinfan123.tmi.twitch.tv 353 justinfan123 = #chan :alice bob justinfan123", 0);
  feed(":justinfan123.tmi.twitch.tv 353 justinfan123 = #chan :justinfan9", 0);
  feed(":carol!carol@carol.tmi.twitch.tv JOIN #chan", 0);
  feed(":bob!bob@bob.tmi.twitch.tv PART #chan", 0);
  assert.equal(L.rosterWhole(r, 0), true);
  assert.deepEqual([...r.members], ["alice", "justinfan9", "carol"]);
  assert.equal(L.rosterFind(r, "alice", 0).s, "here");
  assert.equal(L.rosterFind(r, "bob", 0).s, "away");
  feed(":dave!dave@dave.tmi.twitch.tv PRIVMSG #chan :hi", 5); // wrote before Twitch announced the join
  assert.deepEqual(L.rosterFind(r, "dave", 6), { s: "chatted", t: 5 });
});

test("who's here: a chat Twitch won't list never says someone is away", () => {
  const r = L.newRoster();
  const feed = (line, now) => L.rosterApply(r, L.parseIrc(line), "justinfan123", now);
  feed(":justinfan123.tmi.twitch.tv 353 justinfan123 = #big :justinfan123", 0);
  assert.equal(L.rosterFind(r, "alice", 0).s, "unknown");
  feed(":alice!alice@alice.tmi.twitch.tv PRIVMSG #big :hi", 10);
  assert.deepEqual(L.rosterFind(r, "alice", 20), { s: "chatted", t: 10 });
  feed("@room-id=1;source-room-id=2 :eve!eve@eve.tmi.twitch.tv PRIVMSG #big :from another channel", 10);
  assert.equal(L.rosterFind(r, "eve", 20).s, "unknown");
});

test("who's here: a list that stopped updating isn't trusted", () => {
  const r = L.newRoster();
  L.rosterApply(r, L.parseIrc(":x 353 me = #chan :alice"), "me", 0);
  for (let i = 0; i < 5; i++) L.rosterApply(r, L.parseIrc(`:new${i}!n@n PRIVMSG #chan :hi`), "me", 0);
  assert.equal(L.rosterWhole(r, 1000), true); // could just be lag
  assert.equal(L.rosterWhole(r, 61000), false);
  assert.equal(L.rosterFind(r, "zoe", 61000).s, "unknown");
});

test("sevenTvV4Set reads the newer 7TV API, sizing emotes from their shape", () => {
  const r = L.sevenTvV4Set([
    { alias: "GAMBA", flags: { zeroWidth: false }, emote: { id: "01F6NMMEER00015NVG2J8ZH77N", defaultName: "GAMBA", flags: { animated: true }, aspectRatio: 1.2109375 } },
    { alias: "", flags: { zeroWidth: true }, emote: { id: "01F6NMMEER00015NVG2J8ZH77M", defaultName: "Rain", flags: { animated: false }, aspectRatio: 1 } },
    { alias: "has space", emote: { id: "01F6NMMEER00015NVG2J8ZH77P", aspectRatio: 1 } },
    { alias: "gone", emote: null },
    null
  ]);
  assert.deepEqual(r.map((e) => [e.n, e.w, e.h, !!e.a, !!e.z]), [["GAMBA", 39, 32, true, false], ["Rain", 32, 32, false, true]]);
  assert.deepEqual(L.sevenTvV4Set(undefined), []);
});

test("a connection that keeps dropping waits longer each time; one that lasted starts over", () => {
  let fails = 0;
  const waits = [];
  for (let i = 0; i < 8; i++) { const r = L.retryDelay(fails, 500); fails = r.fails; waits.push(r.wait / 1000); }
  assert.deepEqual(waits, [2, 4, 8, 16, 32, 64, 120, 120]);
  assert.deepEqual(L.retryDelay(fails, 90000), { fails: 1, wait: 2000 });
});

test("sync keeps what wasn't sent yet and takes what changed elsewhere", () => {
  const base = { a: 1, b: 1, c: 1, d: 1 };
  // a: changed there · b: changed here · c: removed there · d: removed here · e: added here · f: added there
  assert.deepEqual(L.syncMerge({ a: 1, b: 2, c: 1, e: 5 }, { a: 9, b: 1, d: 1, f: 6 }, base), { a: 9, b: 2, e: 5, f: 6 });
});

test("only the longest texts stay out of sync when it's too big", () => {
  const r = L.syncFit({ sound: true, hlWords: "hi", filterUsers: "x".repeat(5000), filterWords: "é".repeat(4500) });
  assert.deepEqual(r, { settings: { sound: true, hlWords: "hi", filterUsers: "x".repeat(5000) }, left: ["filterWords"] });
  assert.deepEqual(L.syncFit({ sound: true }).left, []);
});
