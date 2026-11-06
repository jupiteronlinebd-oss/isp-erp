import type { AppLoadContext } from "react-router";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  reactRouterContext: any,
  _loadContext: AppLoadContext,
) {
  let status = responseStatusCode;

  const stream = await renderToReadableStream(
    <ServerRouter context={reactRouterContext} url={request.url} />,
    {
      signal: request.signal,
      onError(error: unknown) {
        status = 500;
        console.error("JupiterBD SSR render error:", error);
      },
    },
  );

  if (isbot(request.headers.get("user-agent") || "")) {
    await stream.allReady;
  }

  responseHeaders.set("Content-Type", "text/html; charset=utf-8");

  return new Response(stream, {
    headers: responseHeaders,
    status,
  });
}
