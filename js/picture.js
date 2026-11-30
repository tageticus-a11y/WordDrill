// Today's picture (pure helpers): one image made by an AI from today's cards, to help remember them.
// It lives in Dropbox as picture/today.<ext> (binary, outside the card files and the op engine), is shown on
// Today and is erased when a card is remembered. Only one picture exists at a time.

export const PICTURE_DIR = 'picture/';
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
export const MAX_PICTURE = 15 * 1024 * 1024;   // bytes; bigger files are refused

export const isPicturePath = path => String(path).startsWith(PICTURE_DIR);
/** The Dropbox path for a picture of this type (png when unknown) */
export const picturePath = type => PICTURE_DIR + 'today.' + (EXT[String(type).toLowerCase()] || 'png');
/** Can this be today's picture? → null, or why not */
export function pictureProblem(file) {
  if (!file || !/^image\//.test(file.type || '')) return 'That isn’t a picture.';
  if (file.size > MAX_PICTURE) return 'The picture is too big (over 15 MB).';
  return null;
}
/** The first image among DataTransfer / ClipboardData items or files */
export function firstImage(files) {
  for (const f of Array.from(files || [])) if (f && /^image\//.test(f.type || '')) return f;
  return null;
}
