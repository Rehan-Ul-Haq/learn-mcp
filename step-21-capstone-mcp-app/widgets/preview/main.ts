import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { version } from "../../package.json";
// The BUILT widgets (npm run build:widgets, which widgets:preview runs first):
// the very files the server sends to Claude and ChatGPT.
import dashboard from "../dist/dashboard/index.html?raw";
import orderCard from "../dist/order-card/index.html?raw";
import reorderForm from "../dist/reorder-form/index.html?raw";
import stockTable from "../dist/stock-table/index.html?raw";
import { answer, SCENARIOS } from "./scenarios";

// The preview host (npm run widgets:preview, then open /preview/).
//
// It loads a widget in an iframe and talks to it exactly as Claude or ChatGPT
// would, through ext-apps' AppBridge: it sends the tool's input and result,
// answers the widget's own tool calls from scenarios.ts, and logs whatever the
// widget sends back. So every state of every widget can be checked in an
// ordinary browser tab, with its developer tools, before trying it in a chat.
//
// Like a real host, it puts the built page into the frame itself (srcdoc) and
// sandboxes it with scripts allowed but no origin of its own, so the page can
// load nothing from anywhere. A page that isn't self-contained shows up blank
// here, just as it would in the chat.

const HTML = { "stock-table": stockTable, "reorder-form": reorderForm, "order-card": orderCard, dashboard } as const;

const scenarioSelect = document.querySelector<HTMLSelectElement>("#scenario")!;
const themeSelect = document.querySelector<HTMLSelectElement>("#theme")!;
const stage = document.querySelector<HTMLElement>("#stage")!;
const log = document.querySelector<HTMLElement>("#log")!;

SCENARIOS.forEach((scenario, i) => scenarioSelect.add(new Option(scenario.label, String(i))));

function note(line: string) {
  log.textContent = `${line}\n${log.textContent ?? ""}`;
}

let current: { bridge: AppBridge; frame: HTMLIFrameElement } | null = null;

async function show() {
  const scenario = SCENARIOS[Number(scenarioSelect.value)];
  const theme = themeSelect.value === "dark" ? "dark" : "light";
  await current?.bridge.close().catch(() => undefined);
  stage.replaceChildren();
  stage.className = theme;
  log.textContent = "";

  const frame = document.createElement("iframe");
  frame.title = scenario.label;
  // The same kind of sandbox a host uses: scripts run, but the page has no
  // origin of its own, so it can't reach this site, cookies or the network.
  frame.sandbox.add("allow-scripts");
  frame.srcdoc = HTML[scenario.widget];
  stage.append(frame);

  const bridge = new AppBridge(
    null,
    { name: "Stockroom preview host", version },
    { serverTools: {}, message: { text: {} }, updateModelContext: { text: {} } },
    { hostContext: { theme } },
  );
  bridge.oninitialized = () => {
    note(`connected; sent the tool input and result`);
    void bridge.sendToolInput({ arguments: scenario.input });
    void bridge.sendToolResult(scenario.result);
  };
  bridge.oncalltool = async ({ name, arguments: args = {} }) => {
    note(`callServerTool ${name} ${JSON.stringify(args)}`);
    await new Promise((resolve) => setTimeout(resolve, 400)); // a little network delay, to see busy states
    const result = answer(scenario, name, args);
    if (result === null) throw new Error("The connection was lost.");
    return result;
  };
  bridge.onupdatemodelcontext = async (params) => {
    note(`updateModelContext ${JSON.stringify(params.content ?? params.structuredContent)}`);
    return {};
  };
  bridge.onmessage = async (params) => {
    note(`sendMessage ${JSON.stringify(params.content)}`);
    return {};
  };
  bridge.onsizechange = ({ height }) => {
    if (height) frame.style.height = `${height}px`;
  };
  await bridge.connect(new PostMessageTransport(frame.contentWindow!, frame.contentWindow!));
  current = { bridge, frame };
}

// /preview/?scenario=2&theme=dark opens on that one.
const wanted = new URLSearchParams(location.search);
scenarioSelect.value = SCENARIOS[Number(wanted.get("scenario"))] ? String(Number(wanted.get("scenario"))) : "0";
if (wanted.get("theme") === "dark") themeSelect.value = "dark";

scenarioSelect.addEventListener("change", () => void show());
themeSelect.addEventListener("change", () => void show());
void show();
