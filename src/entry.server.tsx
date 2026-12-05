import type { AppLoadContext, EntryContext } from "react-router";
import { ServerRouter } from "react-router";
import { isbot } from "isbot";
import { renderToReadableStream } from "react-dom/server";

export default async function handleRequest(request: Request, status: number, headers: Headers, context: EntryContext, _loadContext: AppLoadContext) {
  void _loadContext;
  let rendered = false;
  const body = await renderToReadableStream(<ServerRouter context={context} url={request.url} />, {
    signal: request.signal,
    onError(error: unknown) {
      status = 500;
      if (rendered) console.error(error);
    },
  });
  rendered = true;
  if (isbot(request.headers.get("user-agent") || "") || context.isSpaMode) await body.allReady;
  headers.set("Content-Type", "text/html");
  return new Response(body, { status, headers });
}
