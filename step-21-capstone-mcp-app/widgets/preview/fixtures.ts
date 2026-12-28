// Made-up inventory data for the gallery, so each library widget can be looked
// at without a server, a database or a chat.

// A supplier name holding page code: a widget must show it as text, and nothing may run.
const HOSTILE = '<img src=x onerror="alert(1)">Bad Name Traders';

export const STOCK = [
  { code: "HNG-075", product: "Door hinge 75mm", supplier: "Lahore Hardware House", on_hand: 12, value: 3_600 },
  { code: "BLT-M8", product: "Hex bolt M8 x 40mm", supplier: HOSTILE, on_hand: 0, value: 0 },
  { code: "CBL-25", product: "Copper cable 2.5mm, 90m coil", supplier: "Ravi Electric", on_hand: 7, value: 101_500 },
];
export const RECEIVED_BY_MONTH = [
  { month: "2026-09", value: 184_000 },
  { month: "2026-10", value: 96_500 },
  { month: "2026-11", value: 241_300 },
];
export const BY_SUPPLIER = [
  { supplier: "Ravi Electric", value: 241_000, share: 46 },
  { supplier: "Lahore Hardware House", value: 180_300, share: 35 },
  { supplier: "Khan Tools", value: 100_500, share: 19 },
];
