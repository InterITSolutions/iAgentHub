export type MediaKind = 'image' | 'video' | 'audio';

const KINDS: Record<string, MediaKind> = {
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', bmp: 'image', ico: 'image', svg: 'image',
  mp4: 'video', m4v: 'video', webm: 'video', mov: 'video', ogv: 'video',
  mp3: 'audio', wav: 'audio', ogg: 'audio', m4a: 'audio', flac: 'audio',
};

export function mediaKind(p: string | null | undefined): MediaKind | null {
  const m = /\.([a-z0-9]+)$/i.exec(p ?? '');
  return (m && KINDS[m[1].toLowerCase()]) || null;
}

/** Extensions for finding media paths in terminal text. */
export const MEDIA_EXT = Object.keys(KINDS).join('|');
