import { auth } from '../firebase';

export async function getAuthorizedHeaders(
  includeJsonContentType: boolean = true
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  try {
    const currentUser = auth.currentUser;
    if (currentUser) {
      const idToken = await currentUser.getIdToken();
      if (idToken) {
        headers.Authorization = `Bearer ${idToken}`;
      }
    }
  } catch {
    // Fall back to HttpOnly session cookie when Firebase ID token is unavailable
  }
  return headers;
}
