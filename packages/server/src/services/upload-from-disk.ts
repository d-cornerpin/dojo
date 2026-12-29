// An upload whose body streams from disk. fetch keeps a second copy of the whole body in memory unless it is
// told to refuse redirects, so they are followed here, by fetch's own rules, and the body is read from disk again.
import { getGlobalDispatcher, util, type Dispatcher } from 'undici';

const MAX_REDIRECTS = 20;   // fetch's own number

export async function uploadFromDisk(address: string, headers: Record<string, string>, body: Blob | FormData, signal: AbortSignal): Promise<Response> {
  let url = new URL(address);
  let init: RequestInit = { method: 'POST', headers, body, signal, redirect: 'error' };
  for (let followed = 0; ; followed++) {
    let status = 0;
    let location: string | undefined;
    // fetch's refusal does not say where the redirect leads: read it as the answer's headers arrive.
    const dispatch: Dispatcher['dispatch'] = (options, handler) => {
      const onHeaders = handler.onHeaders!.bind(handler);
      handler.onHeaders = (code, raw, ...rest) => {
        status = code;
        location = util.parseHeaders(raw).location?.toString();
        return onHeaders(code, raw, ...rest);
      };
      return getGlobalDispatcher().dispatch(options, handler);
    };
    try {
      return await fetch(url, { ...init, dispatcher: { dispatch } } as unknown as RequestInit);
    } catch (err) {
      if (!location) throw err;
    }
    if (followed === MAX_REDIRECTS) throw new Error(`the address redirected more than ${MAX_REDIRECTS} times`);
    const next = new URL(location, url);
    if (!/^https?:$/.test(next.protocol)) throw new Error(`the address redirected to ${next.protocol}, not to a web address`);
    if (status < 307) init = { ...init, method: 'GET', body: undefined };
    if (next.origin !== url.origin) {   // the key never leaves the host it is for
      const kept = new Headers(init.headers);
      kept.delete('authorization');
      init = { ...init, headers: kept };
    }
    url = next;
  }
}
