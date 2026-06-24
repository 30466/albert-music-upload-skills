#!/usr/bin/env node

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';

const API_BASE = 'https://abm48.com';
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.flac', '.aac', '.ogg', '.wma', '.opus']);
const TOKEN_FILE = path.join(os.homedir(), '.abm48_token.json');

function usage() {
  console.error(`Usage:
  node abm_upload.mjs scan <dir>                     Scan directory for audio files
  node abm_upload.mjs search <title>                  Search site for song by title
  node abm_upload.mjs meta                            Fetch covers/languages/statuses
  node abm_upload.mjs upload '<json>' <audio> [cover] Upload a song
  node abm_upload.mjs date <folderName>               Parse date with 06:00 boundary
  node abm_upload.mjs token-save                      Save tokens via interactive paste
  node abm_upload.mjs token-status                    Check token validity, auto-refresh
  node abm_upload.mjs whoami                          Show current logged-in user
`);
}

// ======================== TOKEN MANAGEMENT ========================

function decodeJwt(token) {
  try {
    const payload = token.split('.')[1];
    const json = Buffer.from(payload, 'base64url').toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function tokenFilePath() {
  return TOKEN_FILE;
}

function readTokenFile() {
  try {
    const raw = fs.readFileSync(TOKEN_FILE, 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeTokenFile(data) {
  fs.writeFileSync(TOKEN_FILE, JSON.stringify(data, null, 2), 'utf8');
}

function saveTokens(accessToken, refreshToken) {
  writeTokenFile({
    access_token: accessToken,
    refresh_token: refreshToken,
    updated_at: Date.now(),
  });
}

function clearTokens() {
  try { fs.unlinkSync(TOKEN_FILE); } catch {}
}

function isTokenExpired(token) {
  const decoded = decodeJwt(token);
  if (!decoded || !decoded.exp) return true;
  return decoded.exp * 1000 < Date.now();
}

async function refreshAccessToken(refreshToken) {
  const res = await fetch(`${API_BASE}/api/refresh`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${refreshToken}`,
      'Accept': 'application/json',
    },
  });
  if (!res.ok) throw new Error(`Refresh failed: HTTP ${res.status}`);
  const data = await res.json();
  return data;
}

async function loadToken() {
  const stored = readTokenFile();
  if (!stored) throw new Error('No token found. Run token-save first or use Playwright to init.');

  let accessToken = stored.access_token;
  const refreshToken = stored.refresh_token;

  if (isTokenExpired(accessToken)) {
    if (!refreshToken) throw new Error('access_token expired and no refresh_token available.');
    const refreshed = await refreshAccessToken(refreshToken);
    accessToken = refreshed.access_token;
    const newRefreshToken = refreshed.refresh_token || refreshToken;
    saveTokens(accessToken, newRefreshToken);
  }

  return accessToken;
}

// ======================== SCAN ========================

async function scanDir(rootDir) {
  const results = [];
  async function walk(dir) {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (AUDIO_EXTS.has(ext)) {
          const relPath = path.relative(rootDir, fullPath);
          const parts = relPath.split(path.sep);
          let singer = null;
          let timestamp = null;
          for (let i = 0; i < parts.length - 1; i++) {
            const part = parts[i];
            if (/^\d{4}-\d{2}-\d{2}/.test(part)) {
              timestamp = part;
              if (i > 0) singer = parts[i - 1];
              break;
            }
          }
          results.push({
            filePath: fullPath,
            fileName: entry.name,
            title: path.basename(entry.name, ext),
            singer,
            timestamp,
            group: singer || '__root__',
            relPath,
          });
        }
      }
    }
  }
  await walk(rootDir);
  return results;
}

// ======================== API HELPERS ========================

async function apiGet(token, urlPath) {
  const headers = { Accept: 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${urlPath}`, { headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${urlPath}\n${text.slice(0, 500)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function apiPostForm(token, urlPath, formData) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(`${API_BASE}${urlPath}`, { method: 'POST', headers, body: formData });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${urlPath}\n${text.slice(0, 1000)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ======================== COMMANDS ========================

async function cmdSearch(title) {
  const token = await loadToken();
  const q = encodeURIComponent(title);

  let searchResult = { songs: [] };
  try {
    searchResult = await apiGet(token, `/api/search?q=${q}`);
  } catch (e) {
    logErr(`search API warning: ${e.message}`);
  }

  let filterResult = { songs: [] };
  try {
    filterResult = await apiGet(token, `/api/songs/filter?type=keyword&value=${q}&limit=30`);
  } catch (e) {
    logErr(`filter API warning: ${e.message}`);
  }

  const songs = [];
  const seenIds = new Set();

  for (const s of filterResult.songs || []) {
    if (!seenIds.has(s.id)) { seenIds.add(s.id); songs.push(s); }
  }
  for (const s of searchResult.songs || []) {
    if (!seenIds.has(s.id)) { seenIds.add(s.id); songs.push(s); }
  }

  const lowerTitle = title.toLowerCase().trim();
  const exact = songs.filter(s => s.title.toLowerCase().trim() === lowerTitle);
  exact.sort((a, b) => (b.cover_date || '').localeCompare(a.cover_date || ''));

  console.log(JSON.stringify({ matched: exact, all: songs }, null, 2));
}

async function cmdMeta() {
  const token = await loadToken();
  const [covers, languages, statuses, songTypes] = await Promise.all([
    apiGet(token, '/api/covers').catch(() => []),
    apiGet(token, '/api/languages').catch(() => []),
    apiGet(token, '/api/statuses').catch(() => []),
    apiGet(token, '/api/song-types').catch(() => ['原创', '翻唱']),
  ]);
  console.log(JSON.stringify({ covers, languages, statuses, songTypes }, null, 2));
}

async function cmdWhoami() {
  const token = await loadToken();
  const profile = await apiGet(token, '/api/me/profile');
  console.log(profile.username);
}

async function cmdUpload(jsonStr, audioPath, coverPath) {
  const token = await loadToken();
  const data = JSON.parse(jsonStr);

  // Auto-fill uploader_username if not provided
  if (!data.uploader_username) {
    try {
      const profile = await apiGet(token, '/api/me/profile');
      data.uploader_username = profile.username;
    } catch (e) {
      throw new Error('Cannot determine uploader username: ' + e.message);
    }
  }

  const formData = new FormData();

  const audioBuffer = fs.readFileSync(audioPath);
  const audioBlob = new Blob([audioBuffer], { type: 'audio/mpeg' });
  formData.append('audioFile', audioBlob, path.basename(audioPath));

  if (coverPath && coverPath !== 'null' && coverPath !== '') {
    const coverBuffer = fs.readFileSync(coverPath);
    const ext = path.extname(coverPath).toLowerCase();
    const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
    const coverBlob = new Blob([coverBuffer], { type: mimeMap[ext] || 'image/jpeg' });
    formData.append('coverFile', coverBlob, path.basename(coverPath));
  }

  const fields = ['title', 'cover_artists', 'original_artists', 'language', 'status', 'cover_date', 'song_type', 'cover_art_url', 'uploader_username'];
  for (const f of fields) {
    if (data[f] !== undefined && data[f] !== null && data[f] !== '') {
      formData.append(f, String(data[f]));
    }
  }

  const result = await apiPostForm(token, '/api/upload/song', formData);
  console.log(JSON.stringify(result, null, 2));
}

function cmdDate(folderName) {
  const m = folderName.match(/^(\d{4})-(\d{2})-(\d{2})~(\d{2})\.(\d{2})\.(\d{2})$/);
  if (!m) {
    const m2 = folderName.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m2) {
      console.error('Cannot parse date from:', folderName);
      process.exit(1);
    }
    const [, y, mo, d] = m2;
    console.log(`${y}${mo}${d}`);
    return;
  }
  const [, y, mo, d, h] = m;
  const hour = parseInt(h, 10);
  let date = new Date(parseInt(y, 10), parseInt(mo, 10) - 1, parseInt(d, 10));
  if (hour < 6) {
    date = new Date(date.getTime() - 86400000);
  }
  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  console.log(`${yy}${mm}${dd}`);
}

async function cmdTokenSave() {
  if (process.argv[3] && process.argv[4]) {
    // From args (internal use, tokens piped from Playwright)
    saveTokens(process.argv[3], process.argv[4]);
    console.log('Token saved to', TOKEN_FILE);
    return;
  }

  // Interactive paste mode
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const accessToken = await new Promise(resolve => {
    rl.question('Paste your access_token: ', resolve);
  });
  const refreshToken = await new Promise(resolve => {
    rl.question('Paste your refresh_token (optional, press Enter to skip): ', resolve);
  });
  rl.close();
  saveTokens(accessToken.trim(), refreshToken.trim());
  console.log('Token saved to', TOKEN_FILE);
}

async function cmdTokenStatus() {
  const stored = readTokenFile();
  if (!stored) {
    console.log('No token file found at', TOKEN_FILE);
    process.exit(1);
  }

  const accessDecoded = decodeJwt(stored.access_token);
  const refreshDecoded = stored.refresh_token ? decodeJwt(stored.refresh_token) : null;

  const accessExp = accessDecoded?.exp ? new Date(accessDecoded.exp * 1000).toLocaleString() : 'unknown';
  const accessExpired = isTokenExpired(stored.access_token);

  console.log('Token file:', TOKEN_FILE);
  console.log('access_token expiry:', accessExp, accessExpired ? '(EXPIRED)' : '(valid)');

  if (refreshDecoded) {
    const refreshExp = new Date(refreshDecoded.exp * 1000).toLocaleString();
    const refreshExpired = isTokenExpired(stored.refresh_token);
    console.log('refresh_token expiry:', refreshExp, refreshExpired ? '(EXPIRED)' : '(valid)');
  } else {
    console.log('refresh_token: not stored');
  }

  if (accessExpired && stored.refresh_token) {
    console.log('Attempting auto-refresh...');
    try {
      const refreshed = await refreshAccessToken(stored.refresh_token);
      saveTokens(refreshed.access_token, refreshed.refresh_token || stored.refresh_token);
      console.log('Token refreshed successfully.');
    } catch (e) {
      console.error('Refresh failed:', e.message);
      console.log('Please re-login.');
    }
  }
}

// ======================== MAIN ========================

function logErr(msg) {
  console.error(`[abm_upload] ${msg}`);
}

async function main() {
  const cmd = process.argv[2];
  if (!cmd) { usage(); process.exit(1); }

  switch (cmd) {
    case 'scan': {
      const dir = process.argv[3] || '.';
      const files = await scanDir(dir);
      const groups = {};
      for (const f of files) {
        const key = f.singer || '__root__';
        if (!groups[key]) groups[key] = {};
        const subKey = f.timestamp || '__direct__';
        if (!groups[key][subKey]) groups[key][subKey] = [];
        groups[key][subKey].push(f);
      }
      console.log(JSON.stringify({ files, groups }, null, 2));
      break;
    }
    case 'search': {
      const title = process.argv[3];
      if (!title) { usage(); process.exit(1); }
      await cmdSearch(title);
      break;
    }
    case 'meta': {
      await cmdMeta();
      break;
    }
    case 'upload': {
      const jsonStr = process.argv[3];
      const audioPath = process.argv[4];
      const coverPath = process.argv[5];
      if (!jsonStr || !audioPath) { usage(); process.exit(1); }
      await cmdUpload(jsonStr, audioPath, coverPath);
      break;
    }
    case 'date': {
      const folderName = process.argv[3];
      if (!folderName) { usage(); process.exit(1); }
      cmdDate(folderName);
      break;
    }
    case 'token-save': {
      await cmdTokenSave();
      break;
    }
    case 'token-status': {
      await cmdTokenStatus();
      break;
    }
    case 'whoami': {
      await cmdWhoami();
      break;
    }
    default:
      usage();
      process.exit(1);
  }
}

main().catch(err => {
  console.error(err.message || String(err));
  process.exit(1);
});
