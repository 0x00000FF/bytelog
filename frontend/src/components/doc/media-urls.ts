/** Where the server serves a link preview's (or an embed poster's) thumbnail. */
export const linkImageUrl = (id: string) => `/api/link-previews/${encodeURIComponent(id)}/image`;
