/**
 * Búsqueda web de Google vía Serper (`/search`): 1 crédito por consulta. Sirve para dar con la
 * página de LinkedIn de un negocio o de quien lo dirige; no lee LinkedIn.
 */
const SERPER_SEARCH_URL = 'https://google.serper.dev/search';
const TIMEOUT_MS = 10_000;

const env = (name: string) => import.meta.env?.[name as keyof ImportMetaEnv] ?? process.env[name];

export type SerperWebResult = { title: string; link: string; snippet: string };

export const SERPER_WEB_CREDITS = 1;

/**
 * `null`: ningún intento se atendió (429, 5xx, rechazo o sin conexión), así que no se cobró.
 * `undefined`: no hay clave, o no se sabe si se atendió. Se reintenta una vez ante 429 o 5xx.
 * `payRetry` anota el crédito del reintento; si no hay cupo, no se reintenta.
 */
export async function searchSerperWeb(query: string, country: string, payRetry?: () => Promise<boolean>): Promise<SerperWebResult[] | null | undefined> {
  const apiKey = String(env('SERPER_API_KEY') || '').trim();
  if (!apiKey) return undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (attempt && payRetry && !(await payRetry())) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(SERPER_SEARCH_URL, {
        method: 'POST',
        headers: { 'X-API-KEY': apiKey, 'content-type': 'application/json' },
        body: JSON.stringify({ q: query, gl: country, hl: 'en', num: 10 }),
        signal: controller.signal,
      });
      if (response.status === 429 || response.status >= 500) {
        await new Promise(resolve => setTimeout(resolve, 1200));
        continue;
      }
      if (!response.ok) return null;
      const body = await response.json() as { organic?: Array<{ title?: string; link?: string; snippet?: string }> };
      return (body.organic ?? []).map(item => ({
        title: String(item.title ?? ''), link: String(item.link ?? ''), snippet: String(item.snippet ?? ''),
      }));
    } catch (error) {
      const code = (error as { cause?: { code?: string } }).cause?.code ?? '';
      return ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'].includes(code) ? null : undefined;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
