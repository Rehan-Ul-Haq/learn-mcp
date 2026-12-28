import { type ReactElement, type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";

// The page around the widgets: one per tool that shows a screen. A screen with
// several widgets gives the page a title of its own; a screen that is a single
// widget leaves it out, and the widget's title is the page's (level={1}).
export function Screen({ title, sub, busy = false, children }: { title?: string; sub?: string; busy?: boolean; children: ReactNode }) {
  return (
    <main className="widget" aria-busy={busy}>
      {title && <h1>{title}</h1>}
      {sub && <p className="sub">{sub}</p>}
      {children}
    </main>
  );
}

export function mount(screen: ReactElement): void {
  createRoot(document.getElementById("root")!).render(<StrictMode>{screen}</StrictMode>);
}
