import { vi } from "vitest";

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

// Stands in for the registry until `vi.unstubAllGlobals()`: `answer` gives its
// answer to each URL. The requests it got are in `requests`, in order.
export const fakeRegistry = (answer: (url: URL) => Response | Promise<Response>) => {
  const requests: { path: string; query: URLSearchParams; headers: Headers }[] = [];
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    const url = new URL(input);
    requests.push({
      path: url.pathname,
      query: url.searchParams,
      headers: new Headers(init?.headers),
    });
    // As `fetch` does, gives up when its signal aborts.
    return Promise.race([
      Promise.resolve(answer(url)),
      new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
    ]);
  });
  return requests;
};

// Fake timers don't drive AbortSignal.timeout: shorten it instead.
export const shortenTimeouts = () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  return vi.spyOn(AbortSignal, "timeout").mockImplementation(() => timeout(10));
};
