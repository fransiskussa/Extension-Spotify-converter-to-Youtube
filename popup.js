const clientId = "9d184edbd6ac424abd27653ff17c16d1"; 
const clientSecret = "b4e06f7b906f4710b8f4a3653986bd80";

let spotifyTracks = [];
let spotifyPlaylistName = "";
let ytToken = null;
let searchCache = {}; // 🔑 cache hasil search YouTube

function log(msg) {
  const logEl = document.getElementById("log");
  const p = document.createElement("div");
  p.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  logEl.appendChild(p);
  logEl.scrollTop = logEl.scrollHeight;
}

// === Spotify API ===
async function getSpotifyToken() {
  const resp = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Authorization": "Basic " + btoa(clientId + ":" + clientSecret)
    },
    body: "grant_type=client_credentials"
  });
  const data = await resp.json();
  return data.access_token;
}

async function getSpotifyTracks(playlistId, token) {
  let url = `https://api.spotify.com/v1/playlists/${playlistId}?market=US`;
  const resp = await fetch(url, { headers: { "Authorization": "Bearer " + token } });
  const playlistData = await resp.json();

  spotifyPlaylistName = playlistData.name || "Converted from Spotify";

  const tracks = [];
  let nextUrl = playlistData.tracks.href;

  while (nextUrl) {
    const resp = await fetch(nextUrl, { headers: { "Authorization": "Bearer " + token } });
    const data = await resp.json();

    if (!data.items) {
      throw new Error(data.error?.message || "Gagal ambil data Spotify");
    }

    data.items.forEach(item => {
      if (item.track) {
        tracks.push({
          title: item.track.name,
          artist: item.track.artists.map(a => a.name).join(", ")
        });
      }
    });

    nextUrl = data.next;
  }

  return tracks;
}

// === YouTube API ===
async function getYouTubeToken() {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive: true }, token => {
      if (chrome.runtime.lastError || !token) reject(chrome.runtime.lastError);
      else resolve(token);
    });
  });
}

async function createYTPlaylist(title, token) {
  const resp = await fetch("https://www.googleapis.com/youtube/v3/playlists?part=snippet,status", {
    method: "POST",
    headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { title }, status: { privacyStatus: "private" } })
  });
  return await resp.json();
}

// 🔹 Batch search YouTube dengan cache
async function searchYouTubeBatch(queries, token) {
  const results = {};
  const uncached = queries.filter(q => !searchCache[q]);

  if (uncached.length === 0) {
    queries.forEach(q => results[q] = searchCache[q]);
    return results;
  }

  const batchSize = 10;
  for (let i = 0; i < uncached.length; i += batchSize) {
    const batch = uncached.slice(i, i + batchSize);
    const query = batch.map(q => `"${q}"`).join(" OR ");

    try {
      const resp = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&maxResults=10&q=${encodeURIComponent(query)}`, {
        headers: { "Authorization": "Bearer " + token }
      });
      const data = await resp.json();

      if (data.error) {
        if (data.error.code === 403 && data.error.errors[0].reason === "quotaExceeded") {
          batch.forEach(q => { results[q] = null; });
          log("⚠️ Quota YouTube limit, beberapa lagu dilewati");
          continue;
        } else {
          throw new Error(data.error.message);
        }
      }

      if (data.items) {
        batch.forEach((q, idx) => {
          const found = data.items[idx];
          if (found) {
            const vid = found.id.videoId;
            searchCache[q] = vid;
            results[q] = vid;
          } else {
            results[q] = null;
          }
        });
      }
    } catch (err) {
      batch.forEach(q => { results[q] = null; });
      log(`❌ Error search batch: ${err.message}`);
    }

    await new Promise(r => setTimeout(r, 200));
  }

  return results;
}

async function addVideoToPlaylist(playlistId, videoId, token) {
  await fetch("https://www.googleapis.com/youtube/v3/playlistItems?part=snippet", {
    method: "POST",
    headers: { "Authorization": "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ snippet: { playlistId, resourceId: { kind: "youtube#video", videoId } } })
  });
}

// === UI events ===
document.getElementById("btnFetch").addEventListener("click", async () => {
  const url = document.getElementById("spotifyUrl").value.trim();
  const match = url.match(/playlist\/([a-zA-Z0-9]+)(\?.*)?/);
  if (!match) { log("❌ URL playlist tidak valid"); return; }

  const playlistId = match[1];
  log("🎵 Ambil lagu dari Spotify...");
  const token = await getSpotifyToken();
  spotifyTracks = await getSpotifyTracks(playlistId, token);
  log(`✅ Dapat ${spotifyTracks.length} lagu dari playlist "${spotifyPlaylistName}"`);
});

document.getElementById("btnConvert").addEventListener("click", async () => {
  if (spotifyTracks.length === 0) { log("❌ Belum ada lagu, fetch dulu dari Spotify"); return; }

  ytToken = await getYouTubeToken();
  const ytTitle = document.getElementById("ytTitle").value || spotifyPlaylistName || "Converted from Spotify";
  log(`📀 Membuat playlist YouTube dengan judul "${ytTitle}"...`);

  const ytPlaylist = await createYTPlaylist(ytTitle, ytToken);
  const ytPlaylistId = ytPlaylist.id;
  log(`✅ Playlist dibuat: ${ytTitle}`);

  const addedVideos = new Set();

  for (let i = 0; i < spotifyTracks.length; i++) {
    const track = spotifyTracks[i];
    const queryLyrics = `${track.title} ${track.artist} lyrics`;

    // search dengan "lyrics"
    let searchResult = await searchYouTubeBatch([queryLyrics], ytToken);
    let videoId = searchResult[queryLyrics];

    // fallback tanpa "lyrics" jika tidak ketemu atau duplikat
    if (!videoId || addedVideos.has(videoId)) {
      const queryPlain = `${track.title} ${track.artist}`;
      searchResult = await searchYouTubeBatch([queryPlain], ytToken);
      videoId = searchResult[queryPlain];
    }

    if (videoId && !addedVideos.has(videoId)) {
      await addVideoToPlaylist(ytPlaylistId, videoId, ytToken);
      addedVideos.add(videoId);
      log(`🎶 Added: ${track.title} - ${track.artist}`);
    } else if (!videoId) {
      log(`⚠️ Tidak ketemu / quota limit: ${track.title}`);
    } else {
      log(`⚠️ Duplikat, dilewati: ${track.title}`);
    }

    await new Promise(r => setTimeout(r, 200)); // delay kecil
  }

  log("🎉 Selesai!");
});
