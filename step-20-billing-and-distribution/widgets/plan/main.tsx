import { useState } from "react";
import { planOutput } from "../../src/widgets/contracts";
import { KpiCard } from "../library";
import { formatCount, formatMonth } from "../shared/format";
import { parseResult } from "../shared/result";
import { mount, Screen } from "../shared/Screen";
import { ErrorBox, Waiting } from "../shared/StateViews";
import { useWidget } from "../shared/useWidget";
import "../shared/styles.css";

// Plan and usage (step 20). Shown with get_my_plan.
//
// It shows what the server counted and links to the plans page. There is no
// price to pay, no card field and no "buy" button here, and nothing in this
// page decides what the company may do: the server checks that on every call
// (book lesson 20.15).
function PlanAndUsage() {
  const widget = useWidget("Stockroom plan and usage");
  const { app, result } = widget;
  // Set when the host won't open the page itself.
  const [showAddress, setShowAddress] = useState(false);

  if (!result) return <Screen><Waiting widget={widget} /></Screen>;
  const parsed = parseResult(planOutput, result);
  if (!parsed.ok) return <Screen><ErrorBox title="Plan and usage">{parsed.message}</ErrorBox></Screen>;
  const { plan, month, resets_on, usage, notice, can_change, plans_url } = parsed.data;

  // The host opens the page in the browser, outside the chat, after asking.
  const open = async () => {
    const answer = await app?.openLink({ url: plans_url }).catch(() => undefined);
    if (!answer || answer.isError) setShowAddress(true);
  };

  return (
    <Screen>
      <KpiCard
        level={1}
        title={`${plan} plan`}
        note={`Used by your company in ${formatMonth(month)}. The counts start again on ${resets_on}.`}
        figures={usage.map(({ what, used, limit, left }) => ({
          label: `${what.charAt(0).toUpperCase()}${what.slice(1)}`,
          value: used,
          format: "count",
          detail: left === 0 ? `of ${formatCount(limit)}: none left` : `of ${formatCount(limit)}, ${formatCount(left)} left`,
        }))}
      />
      {notice && <ErrorBox title="About your plan">{notice}</ErrorBox>}
      {can_change ? (
        <div className="row controls">
          <button type="button" onClick={open}>
            See plans in the browser
          </button>
        </div>
      ) : (
        <p className="sub">A company admin can change the plan.</p>
      )}
      {showAddress && <p className="state">Open this page in your browser: {plans_url}</p>}
    </Screen>
  );
}

mount(<PlanAndUsage />);
