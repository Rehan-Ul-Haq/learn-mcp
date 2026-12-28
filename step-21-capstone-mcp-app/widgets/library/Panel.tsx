import type { ReactNode } from "react";
import { Empty } from "../shared/StateViews";

// What every widget in the library accepts, whatever it draws.
export interface WidgetProps {
  title: string;
  // One line under the title: the period, a limit, how a figure was worked out.
  note?: string;
  // What to say when there is nothing to show. Never a blank space.
  empty?: string;
  // True while newer data is on its way; what is shown stays readable.
  busy?: boolean;
  // Buttons that change what the widget shows, under its title.
  controls?: ReactNode;
  // 1 when the widget is the whole screen, 2 (the default) beside others.
  level?: 1 | 2;
}

// The frame around every widget: its title, note and controls, then its content
// or the empty message. Not a widget itself; the five widgets use it so that
// they can't drift apart.
export function Panel(props: WidgetProps & { id: string; isEmpty: boolean; children: ReactNode }) {
  const { id, title, note, empty = "Nothing to show.", busy = false, controls, level = 2, isEmpty, children } = props;
  const Heading = level === 1 ? "h1" : "h2";
  return (
    <section className="panel" aria-labelledby={id} aria-busy={busy}>
      <Heading id={id}>{title}</Heading>
      {note && <p className="sub">{note}</p>}
      {controls && <div className="row controls">{controls}</div>}
      {isEmpty ? <Empty>{empty}</Empty> : children}
    </section>
  );
}
