#!/usr/bin/env node

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const API_BASE = 'https://abm48.com';
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.wav', '.flac', '.aac', '.ogg', '.wma', '.opus']);

function usage() {
  console.error(`Usage:
  node abm_upload.mjs scan <dir>                     Scan directory for audio files
  node abm_upload.mjs search <token> <title>          Search site for song by title
  node abm_upload.mjs meta <token>                    Fetch covers/languages/statuses
  node abm_upload.mjs upload <token> '<json>' <audio> [cover]
                                                     Upload a song
  node abm_upload.mjs date <folderName>               Parse date with 06:00 boundary
`);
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
  if (token && token !== '-') headers['Authorization'] = `Bearer ${token}`;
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
  if (token && token !== '-') headers['Authorization'] = `Bearer ${token}`;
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

async function cmdSearch(token, title) {
  const q = encodeURIComponent(title);

  // Primary: /api/search
  let searchResult = { songs: [] };
  try {
    searchResult = await apiGet(token, `/api/search?q=${q}`);
  } catch (e) {
    logErr(`search API warning: ${e.message}`);
  }

  // Detailed: /api/songs/filter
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

  // Exact case-insensitive title match
  const lowerTitle = title.toLowerCase().trim();
  const exact = songs.filter(s => s.title.toLowerCase().trim() === lowerTitle);
  // Sort by date desc
  exact.sort((a, b) => (b.cover_date || '').localeCompare(a.cover_date || ''));

  console.log(JSON.stringify({ matched: exact, all: songs }, null, 2));
}

async function cmdMeta(token) {
  const [covers, languages, statuses, songTypes] = await Promise.all([
    apiGet(token, '/api/covers').catch(() => []),
    apiGet(token, '/api/languages').catch(() => []),
    apiGet(token, '/api/statuses').catch(() => []),
    apiGet(token, '/api/song-types').catch(() => ['原创', '翻唱']),
  ]);
  console.log(JSON.stringify({ covers, languages, statuses, songTypes }, null, 2));
}

async function cmdUpload(token, jsonStr, audioPath, coverPath) {
  const data = JSON.parse(jsonStr);

  const formData = new FormData();

  // Audio file
  const audioBuffer = fs.readFileSync(audioPath);
  const audioBlob = new Blob([audioBuffer], { type: 'audio/mpeg' });
  formData.append('audioFile', audioBlob, path.basename(audioPath));

  // Cover file (optional)
  if (coverPath && coverPath !== 'null' && coverPath !== '') {
    const coverBuffer = fs.readFileSync(coverPath);
    const ext = path.extname(coverPath).toLowerCase();
    const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
    const coverBlob = new Blob([coverBuffer], { type: mimeMap[ext] || 'image/jpeg' });
    formData.append('coverFile', coverBlob, path.basename(coverPath));
  }

  // Form fields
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
      const token = process.argv[3];
      const title = process.argv[4];
      if (!token || !title) { usage(); process.exit(1); }
      await cmdSearch(token, title);
      break;
    }
    case 'meta': {
      const token = process.argv[3];
      if (!token) { usage(); process.exit(1); }
      await cmdMeta(token);
      break;
    }
    case 'upload': {
      const token = process.argv[3];
      const jsonStr = process.argv[4];
      const audioPath = process.argv[5];
      const coverPath = process.argv[6];
      if (!token || !jsonStr || !audioPath) { usage(); process.exit(1); }
      await cmdUpload(token, jsonStr, audioPath, coverPath);
      break;
    }
    case 'date': {
      const folderName = process.argv[3];
      if (!folderName) { usage(); process.exit(1); }
      cmdDate(folderName);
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
