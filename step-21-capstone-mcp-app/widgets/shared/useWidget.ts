import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useEffect, useState } from "react";
import { version } from "../../package.json";
import { resultText, type ToolResult } from "./result";

export interface Widget {
  // Connected to the host; null while connecting (or if it failed).
  app: App | null;
  // The arguments the model called the tool with (filters, grouping...).
  input: Record<string, unknown> | null;
  // The tool's result. null until the host sends it.
  result: ToolResult | null;
  // The host cancelled the tool call (the user stopped it, say).
  cancelled: boolean;
  // Couldn't connect to the host, for example when the page is opened on its own.
  connectError: Error | null;
}

// Connects one widget to the host, with the standard MCP Apps API only:
// nothing Claude-specific or ChatGPT-specific.
export function useWidget(name: string): Widget {
  const [input, setInput] = useState<Record<string, unknown> | null>(null);
  const [result, setResult] = useState<ToolResult | null>(null);
  const [cancelled, setCancelled] = useState(false);

  const { app, error } = useApp({
    appInfo: { name, version },
    capabilities: {},
    // The frame's height follows the page's, so nothing is cut off or padded.
    autoResize: true,
    // Handlers go on before connecting, or the first result could be missed.
    onAppCreated: (created) => {
      created.ontoolinput = ({ arguments: args }) => setInput(args ?? {});
      created.ontoolresult = (toolResult) => {
        setResult(toolResult);
        setCancelled(false);
      };
      created.ontoolcancelled = () => setCancelled(true);
    },
  });

  // The host's theme (light or dark) and its colours, fonts and radii, as CSS
  // variables. styles.css falls back to our own values for any it doesn't send.
  useHostStyles(app, app?.getHostContext());
  useSafeArea(app);

  return { app, input, result, cancelled, connectError: error };
}

// Keeps the widget clear of whatever the host draws over its frame (a notch,
// the message box on a phone): the host sends safeAreaInsets in pixels, and
// styles.css pads .widget by them. Listens with addEventListener, so it
// doesn't replace useHostStyles' own listener.
function useSafeArea(app: App | null): void {
  useEffect(() => {
    if (!app) return;
    const apply = () => {
      const insets = app.getHostContext()?.safeAreaInsets;
      const root = document.documentElement.style;
      for (const side of ["top", "right", "bottom", "left"] as const) {
        root.setProperty(`--safe-${side}`, `${insets?.[side] ?? 0}px`);
      }
    };
    apply();
    app.addEventListener("hostcontextchanged", apply);
    return () => app.removeEventListener("hostcontextchanged", apply);
  }, [app]);
}

// Calls one of this server's tools from the widget. The host sends the call to
// the server as the signed-in user, so the server checks it like any other:
// the company comes from the user's token, never from the page.
export async function callTool(app: App, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  try {
    return await app.callServerTool({ name, arguments: args });
  } catch (error) {
    // The host refused or the connection dropped: show it like a tool error.
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text", text: `Couldn't reach the server: ${message}` }], _meta: { [NO_ANSWER]: true } };
  }
}

// True when no answer came back, so nobody can say whether the server did the
// work. A tool's own refusal is an answer: nothing was changed.
const NO_ANSWER = "stockroom/no-answer";
export const gotNoAnswer = (result: ToolResult): boolean => result._meta?.[NO_ANSWER] === true;

// Says something in the chat as the user, because they pressed a button that
// says so. False when the app doesn't allow it.
export async function say(app: App, text: string): Promise<boolean> {
  try {
    return (await app.sendMessage({ role: "user", content: [{ type: "text", text }] })).isError !== true;
  } catch {
    return false;
  }
}

// Tells the model what the screen shows now, after the user changed it: the
// model can't see the page, only what it is told (book lesson 20.8). It is
// context for its next answer, not a message in the chat, and each update
// replaces the last. A host that doesn't support it just ignores it.
export async function tellModel(app: App, shown: ToolResult): Promise<void> {
  if (shown.isError) return;
  const text = `The user changed the screen. It now shows:\n\n${resultText(shown)}`;
  await app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => undefined);
}
