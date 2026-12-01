type BatchRecord = Record<string, unknown>;

const titleKeys = ['playlist_title', 'playlistTitle', 'playlist_Title', 'PlaylistTitle', 'Playlist_Title'];
const keyKeys = ['playlist_key', 'playlistKey', 'playlist_Key', 'PlaylistKey', 'Playlist_Key'];

function readPlaylistField(record: BatchRecord, keys: string[]): string {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** Accept a YouTube playlist ID or a YouTube URL containing a playlist ID.
 * Always construct a canonical HTTPS URL; never navigate to arbitrary input.
 */
export function youtubePlaylistUrl(value: string): string | null {
  let id = value.trim();
  if (/^https?:\/\//i.test(id)) {
    try {
      const url = new URL(id);
      if (!['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be'].includes(url.hostname) ||
          url.username || url.password || url.port) return null;
      id = url.searchParams.get('list') ?? '';
    } catch {
      return null;
    }
  }
  // Playlist keys are not channel handles or individual video IDs.
  if (!/^[A-Za-z0-9_-]{12,128}$/.test(id)) return null;
  return 'https://www.youtube.com/playlist?list=' + encodeURIComponent(id);
}

/** Read only the playlist metadata on the student's existing assigned batch. */
export function readBatchPlaylist(record: BatchRecord): { title: string; key: string; url: string | null } {
  const title = readPlaylistField(record, titleKeys);
  const key = readPlaylistField(record, keyKeys);
  return { title, key, url: youtubePlaylistUrl(key) };
}
