// Which page the orders table is on, and what its buttons do. Kept out of the
// component so it can be tested without a browser (test/widget-logic.test.ts).
//
// The first page shown comes from the model's own call, and the model may have
// paged ahead by itself. The table then knows it isn't on the first page, but
// not which one it is on, so it must not call it page 1.

// The cursor each page shown so far was asked for with (undefined: the first page).
export type Cursors = (string | undefined)[];

export interface PageState {
  label: string;
  status: string;
  // True only when nothing comes before this page.
  first: boolean;
  back: { label: string; to: Cursors | null }; // null: the button is off
  next: Cursors | null;
}

export function pageState(cursors: Cursors, nextCursor: string | null): PageState {
  const fromStart = cursors[0] === undefined;
  const first = fromStart && cursors.length <= 1;
  return {
    label: fromStart ? `Page ${Math.max(cursors.length, 1)}` : "A later page",
    status: nextCursor ? "More orders match." : first ? "That's all of them." : "That's the last page.",
    first,
    back:
      cursors.length > 1
        ? { label: "Previous page", to: cursors.slice(0, -1) }
        : fromStart
          ? { label: "Previous page", to: null }
          : { label: "First page", to: [undefined] },
    next: nextCursor ? [...cursors, nextCursor] : null,
  };
}
