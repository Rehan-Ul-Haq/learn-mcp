import type { ReactNode } from "react";
import type { Widget } from "./useWidget";

// The states every widget can be in before it has data to draw. Each one says
// what is happening in words, so nothing depends on a colour or a spinner.

export function Loading({ children = "Waiting for the data…" }: { children?: ReactNode }) {
  return (
    <p className="state" role="status" aria-live="polite">
      {children}
    </p>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="state">{children}</p>;
}

export function ErrorBox({ title = "Something went wrong", children }: { title?: string; children: ReactNode }) {
  return (
    <div className="error" role="alert">
      <strong>{title}.</strong> <span className="pre-line">{children}</span>
    </div>
  );
}

// The state before a result arrives: connecting, cancelled, or no host at all.
export function Waiting({ widget }: { widget: Widget }) {
  if (widget.connectError) {
    return (
      <ErrorBox title="Not connected to the chat">
        This screen shows inside an AI app that supports MCP Apps. ({widget.connectError.message})
      </ErrorBox>
    );
  }
  if (widget.cancelled) return <Empty>The request was cancelled.</Empty>;
  return <Loading />;
}
