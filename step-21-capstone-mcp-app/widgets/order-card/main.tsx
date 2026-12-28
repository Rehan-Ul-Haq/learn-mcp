import { orderOutput } from "../../src/widgets/contracts";
import { parseResult, resultText } from "../shared/result";
import { mount, Screen } from "../shared/Screen";
import { Empty, ErrorBox, Waiting } from "../shared/StateViews";
import { useWidget } from "../shared/useWidget";
import { OrderCard } from "./OrderCard";
import "../shared/styles.css";

// The order card, shown by every tool that answers with one order: looking at it,
// raising it, approving, sending, receiving and cancelling it.

function Page() {
  const widget = useWidget("Stockroom purchase order");
  const { app, result } = widget;
  if (!result) return <Waiting widget={widget} />;
  const parsed = parseResult(orderOutput, result);
  // A new result (approved after it was shown, say) starts the card afresh.
  if (parsed.ok) return <OrderCard key={JSON.stringify(parsed.data)} app={app} order={parsed.data} />;
  // Approving and cancelling first ask in the chat. That isn't a failure, and
  // the token in that answer is for the model, so it isn't shown.
  if (resultText(result).startsWith("Confirmation needed")) return <Screen><Empty>Waiting for your answer in the chat. Nothing has changed yet.</Empty></Screen>;
  return <Screen><ErrorBox title="No order to show">{parsed.message}</ErrorBox></Screen>;
}

mount(<Page />);
