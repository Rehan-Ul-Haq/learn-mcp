import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import { version } from "../../package.json";
// The BUILT widgets (npm run build:widgets, which widgets:preview runs first):
// the very files the server sends to Claude and ChatGPT.
import dashboard from "../dist/dashboard/index.html?raw";
import orderForm from "../dist/order-form/index.html?raw";
import ordersTable from "../dist/orders-table/index.html?raw";
import plan from "../dist/plan/index.html?raw";
import salesChart from "../dist/sales-chart/index.html?raw";
import taskStatus from "../dist/task-status/index.html?raw";
import { createdOrder, dashboardFor, ORDERS_PAGE_1, ORDERS_PAGE_2, reportStatus, SCENARIOS, type Scenario, SUMMARIES, toolError } from "./fixtures";

// The preview host (npm run widgets:preview, then open /preview/).
//
// It loads a widget in an iframe and talks to it exactly as Claude or ChatGPT
// would, through ext-apps' AppBridge: it sends the tool's input and result,
// answers the widget's own tool calls from the fixtures, and logs whatever the
// widget sends back. So every state of every widget can be checked in an
// ordinary browser tab, with its developer tools, before trying it in a chat.
//
// Like a real host, it puts the built page into the frame itself (srcdoc) and
// sandboxes it with scripts allowed but no origin of its own, so the page can
// load nothing from anywhere. A page that isn't self-contained shows up blank
// here, just as it would in the chat.

const HTML = { "orders-table": ordersTable, "sales-chart": salesChart, "order-form": orderForm, "task-status": taskStatus, dashboard, plan } as const;

// How many times the TaskStatus widget has asked get_report_status, so the
// fake report moves on a page each time. Reset for each scenario shown.
let statusCalls = 0;

const scenarioSelect = document.querySelector<HTMLSelectElement>("#scenario")!;
const themeSelect = document.querySelector<HTMLSelectElement>("#theme")!;
const stage = document.querySelector<HTMLElement>("#stage")!;
const log = document.querySelector<HTMLElement>("#log")!;

SCENARIOS.forEach((scenario, i) => scenarioSelect.add(new Option(scenario.label, String(i))));

function note(line: string) {
  log.textContent = `${line}\n${log.textContent ?? ""}`;
}

// The fake server: what the widget's own tool calls (through the host) get back.
function answer(scenario: Scenario, name: string, args: Record<string, unknown>) {
  if (scenario.failCalls) {
    return name === "create_order"
      ? toolError('Your company has no product named "Sella Rice 5kg". Use exact product names. Nothing was saved.')
      : toolError("The sales database didn't answer. Try again in a moment.");
  }
  const ok = (structuredContent: object) => ({
    content: [{ type: "text" as const, text: `${name} result` }],
    structuredContent: structuredContent as Record<string, unknown>,
  });
  if (name === "list_orders") return ok(args.cursor === "page-2" ? ORDERS_PAGE_2 : ORDERS_PAGE_1);
  if (name === "get_sales_summary") return ok(SUMMARIES[String(args.group_by)] ?? SUMMARIES.month);
  if (name === "show_dashboard") return ok(dashboardFor(args));
  if (name === "create_order") return ok(createdOrder(args));
  if (name === "get_report_status") return ok(reportStatus(statusCalls++));
  return toolError(`The preview has no answer for ${name}.`);
}

let current: { bridge: AppBridge; frame: HTMLIFrameElement } | null = null;

async function show() {
  const scenario = SCENARIOS[Number(scenarioSelect.value)];
  const theme = themeSelect.value === "dark" ? "dark" : "light";
  await current?.bridge.close().catch(() => undefined);
  stage.replaceChildren();
  stage.className = theme;
  log.textContent = "";
  statusCalls = 0;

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
    { serverTools: {}, openLinks: {}, updateModelContext: { text: {} } },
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
    return answer(scenario, name, args);
  };
  bridge.onupdatemodelcontext = async (params) => {
    note(`updateModelContext ${JSON.stringify(params.content ?? params.structuredContent)}`);
    return {};
  };
  bridge.onopenlink = async ({ url }) => {
    note(`openLink ${url}`);
    return { isError: scenario.failCalls === true };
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
