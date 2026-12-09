/** Public URL of a stored image (see MediaController); null when none. */
export const mediaUrl = (key: string | null | undefined, thumb = false) => (key ? `/api/v1/media/${thumb ? key.replace('.webp', '-t.webp') : key}` : null);
