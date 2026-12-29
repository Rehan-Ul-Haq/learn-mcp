// Two invented companies, for demos and tests, and a small one for the client's
// trial. No real person, supplier or price. Days are counted back from the day the seed runs, so "late" is always
// late and the demo never goes out of date.
//
// They overlap on purpose: both have CBL-015, BAT-AA and TAPE-01, a supplier
// called Saddar Wholesale, and order numbers that can be the same. If one
// company's answer ever came from the other's rows, the names and quantities
// would give it away (tests/tenancy/cross-tenant.test.ts looks for that).

export interface Sample {
  company: string; // what to call it when you create it
  settings: { currency: string; time_zone: string; approval_limit: number };
  suppliers: { name: string; email: string; phone: string; lead_time_days: number; payment_terms: string; notes?: string }[];
  products: {
    code: string;
    name: string;
    category: string;
    unit: string;
    reorder_point: number;
    target_level: number;
    opening: number; // counted 60 days ago
    prices: [supplier: string, unitCost: number, minOrder: number, supplierCode?: string][]; // the first is preferred
  }[];
  // After the opening count. Quantities are positive; the kind gives the sign.
  movements: [code: string, kind: "sold" | "used" | "returned", quantity: number, daysAgo: number, reason?: string][];
  orders: SampleOrder[];
}

export interface SampleOrder {
  suffix: string; // the last part of its number
  supplier: string;
  raised: number; // days ago, like every number of days here
  notes?: string;
  lines: [code: string, quantity: number, unitCost?: number][]; // a cost only where it differs from today's
  approval?: "within_limit" | "manager"; // left out: it still waits
  sent?: number;
  expected?: number; // days ago too, so -4 is in four days
  deliveries?: { ref: string; daysAgo: number; items: [code: string, quantity: number][] }[];
  received?: boolean; // everything has arrived
  cancelled?: { daysAgo: number; reason: string };
}

const hardware: Sample = {
  company: "Indus Hardware",
  settings: { currency: "PKR", time_zone: "Asia/Karachi", approval_limit: 50_000 },
  suppliers: [
    { name: "Lahore Steel Traders", email: "orders@lahoresteel.example", phone: "042-5550101", lead_time_days: 5, payment_terms: "30 days" },
    { name: "Karachi Fasteners Co", email: "sales@karachifasteners.example", phone: "021-5550102", lead_time_days: 3, payment_terms: "Cash on delivery", notes: "Closed on Fridays." },
    { name: "Punjab Tools and Paint", email: "desk@punjabtools.example", phone: "042-5550103", lead_time_days: 7, payment_terms: "15 days" },
    { name: "Saddar Wholesale", email: "hardware@saddarwholesale.example", phone: "021-5550104", lead_time_days: 2, payment_terms: "7 days", notes: "Order before 11:00 for next-day delivery." },
  ],
  products: [
    { code: "HNG-075", name: "Door hinge 75 mm", category: "Door fittings", unit: "piece", reorder_point: 40, target_level: 150, opening: 120, prices: [["Lahore Steel Traders", 85, 20, "LST-H75"], ["Saddar Wholesale", 98, 1]] },
    { code: "HNG-100", name: "Door hinge 100 mm", category: "Door fittings", unit: "piece", reorder_point: 40, target_level: 120, opening: 90, prices: [["Lahore Steel Traders", 120, 20, "LST-H100"]] },
    { code: "LCK-MRT", name: "Mortise lock set", category: "Door fittings", unit: "set", reorder_point: 10, target_level: 30, opening: 24, prices: [["Lahore Steel Traders", 2450, 5, "LST-ML1"], ["Punjab Tools and Paint", 2600, 1]] },
    { code: "HDL-SS", name: "Door handle, stainless steel", category: "Door fittings", unit: "pair", reorder_point: 12, target_level: 40, opening: 35, prices: [["Lahore Steel Traders", 1350, 4]] },
    { code: "SCR-440", name: "Wood screw 4 x 40 mm", category: "Fasteners", unit: "box", reorder_point: 25, target_level: 80, opening: 60, prices: [["Karachi Fasteners Co", 320, 10, "KF-WS440"], ["Saddar Wholesale", 350, 5]] },
    { code: "SCR-650", name: "Wood screw 6 x 50 mm", category: "Fasteners", unit: "box", reorder_point: 25, target_level: 80, opening: 70, prices: [["Karachi Fasteners Co", 410, 10, "KF-WS650"]] },
    { code: "BLT-M8", name: "Hex bolt M8 x 50", category: "Fasteners", unit: "box", reorder_point: 15, target_level: 50, opening: 45, prices: [["Karachi Fasteners Co", 680, 5, "KF-HB850"]] },
    { code: "NAL-050", name: "Wire nail 50 mm", category: "Fasteners", unit: "kg", reorder_point: 30, target_level: 100, opening: 80, prices: [["Karachi Fasteners Co", 290, 25]] },
    { code: "ANC-M10", name: "Anchor bolt M10", category: "Fasteners", unit: "piece", reorder_point: 50, target_level: 200, opening: 150, prices: [["Karachi Fasteners Co", 45, 50]] },
    { code: "HMR-CLW", name: "Claw hammer 16 oz", category: "Hand tools", unit: "piece", reorder_point: 6, target_level: 20, opening: 18, prices: [["Punjab Tools and Paint", 950, 2]] },
    { code: "TPM-005", name: "Measuring tape 5 m", category: "Hand tools", unit: "piece", reorder_point: 10, target_level: 36, opening: 30, prices: [["Punjab Tools and Paint", 420, 12]] },
    { code: "SAW-HND", name: "Hand saw 18 inch", category: "Hand tools", unit: "piece", reorder_point: 5, target_level: 15, opening: 12, prices: [["Punjab Tools and Paint", 1150, 3]] },
    { code: "PNT-WHT", name: "Emulsion paint, white, 4 litre", category: "Paint", unit: "can", reorder_point: 12, target_level: 40, opening: 30, prices: [["Punjab Tools and Paint", 2850, 4]] },
    { code: "BRS-050", name: "Paint brush 50 mm", category: "Paint", unit: "piece", reorder_point: 20, target_level: 60, opening: 55, prices: [["Punjab Tools and Paint", 180, 12]] },
    { code: "CBL-015", name: "Electric wire 1.5 mm, 90 m coil", category: "Electrical", unit: "coil", reorder_point: 8, target_level: 25, opening: 20, prices: [["Saddar Wholesale", 7800, 1]] },
    { code: "BAT-AA", name: "AA battery, pack of 4", category: "Electrical", unit: "pack", reorder_point: 20, target_level: 60, opening: 50, prices: [["Saddar Wholesale", 260, 10]] },
    { code: "TAPE-01", name: "Insulation tape, black", category: "Electrical", unit: "roll", reorder_point: 30, target_level: 100, opening: 90, prices: [["Saddar Wholesale", 65, 20]] },
    { code: "GLV-WRK", name: "Work gloves, leather", category: "Safety", unit: "pair", reorder_point: 15, target_level: 45, opening: 40, prices: [["Saddar Wholesale", 390, 5]] },
  ],
  movements: [
    ["HNG-075", "sold", 24, 52], ["HNG-075", "sold", 30, 38], ["HNG-075", "sold", 36, 20], ["HNG-075", "sold", 18, 6],
    ["HNG-100", "sold", 20, 45], ["HNG-100", "sold", 12, 16],
    ["LCK-MRT", "sold", 6, 41], ["LCK-MRT", "sold", 7, 22], ["LCK-MRT", "sold", 4, 5],
    ["HDL-SS", "sold", 8, 33], ["HDL-SS", "sold", 6, 11],
    ["SCR-440", "sold", 18, 47], ["SCR-440", "sold", 22, 28], ["SCR-440", "sold", 25, 9], ["SCR-440", "used", 1, 8, "Shelving in our own stockroom"],
    ["SCR-650", "sold", 15, 36], ["SCR-650", "sold", 12, 13],
    ["BLT-M8", "sold", 14, 31], ["BLT-M8", "sold", 20, 12],
    ["NAL-050", "sold", 25, 40], ["NAL-050", "sold", 28, 18], ["NAL-050", "sold", 27, 3],
    ["ANC-M10", "sold", 40, 27], ["ANC-M10", "sold", 24, 10],
    ["HMR-CLW", "sold", 5, 35], ["HMR-CLW", "sold", 4, 14],
    ["TPM-005", "sold", 9, 29], ["TPM-005", "sold", 13, 7], ["TPM-005", "returned", 1, 4, "Lock on the tape was stuck"],
    ["SAW-HND", "sold", 3, 24],
    ["PNT-WHT", "sold", 10, 34], ["PNT-WHT", "sold", 12, 15], ["PNT-WHT", "used", 2, 14, "Repainted the shop front"],
    ["BRS-050", "sold", 12, 30], ["BRS-050", "sold", 10, 9],
    ["CBL-015", "sold", 6, 32], ["CBL-015", "sold", 9, 8],
    ["BAT-AA", "sold", 14, 26], ["BAT-AA", "sold", 10, 7],
    ["TAPE-01", "sold", 30, 21], ["TAPE-01", "sold", 18, 5],
    ["GLV-WRK", "sold", 12, 23], ["GLV-WRK", "sold", 9, 4],
  ],
  orders: [
    {
      suffix: "DEM01", supplier: "Karachi Fasteners Co", raised: 34, approval: "within_limit", sent: 34, expected: 31, received: true,
      lines: [["SCR-440", 30, 300], ["BLT-M8", 10, 650]], // cheaper then than now
      deliveries: [{ ref: "KF-2207", daysAgo: 31, items: [["SCR-440", 30], ["BLT-M8", 10]] }],
    },
    {
      suffix: "DEM02", supplier: "Lahore Steel Traders", raised: 13, approval: "manager", sent: 12, expected: 7, // late, and only partly here
      lines: [["HNG-075", 100], ["LCK-MRT", 20], ["HDL-SS", 12]],
      deliveries: [{ ref: "LST-0918", daysAgo: 6, items: [["HNG-075", 40], ["HDL-SS", 12]] }],
    },
    { suffix: "DEM03", supplier: "Saddar Wholesale", raised: 5, lines: [["CBL-015", 20], ["TAPE-01", 60]], notes: "The builder on Canal Road wants 10 coils by the end of the month." },
    { suffix: "DEM04", supplier: "Punjab Tools and Paint", raised: 3, approval: "manager", lines: [["PNT-WHT", 32], ["BRS-050", 24]] },
    { suffix: "DEM05", supplier: "Karachi Fasteners Co", raised: 2, approval: "within_limit", sent: 1, expected: -2, lines: [["NAL-050", 100], ["SCR-650", 20]] },
    { suffix: "DEM06", supplier: "Saddar Wholesale", raised: 18, lines: [["GLV-WRK", 200]], cancelled: { daysAgo: 17, reason: "The quantity was a typing mistake: 20 was meant" } },
  ],
};

const electronics: Sample = {
  company: "Margalla Electronics",
  settings: { currency: "PKR", time_zone: "Asia/Karachi", approval_limit: 100_000 },
  suppliers: [
    { name: "Hall Road Components", email: "orders@hallroad.example", phone: "042-5550201", lead_time_days: 4, payment_terms: "14 days" },
    { name: "Islamabad Power Supplies", email: "sales@isbpower.example", phone: "051-5550202", lead_time_days: 6, payment_terms: "30 days", notes: "Returns within 7 days, in the original box." },
    { name: "Shenzhen Direct Imports", email: "export@szdirect.example", phone: "+86-755-5550203", lead_time_days: 21, payment_terms: "Half in advance" },
    { name: "Saddar Wholesale", email: "electronics@saddarwholesale.example", phone: "051-5550204", lead_time_days: 1, payment_terms: "Cash on delivery" },
  ],
  products: [
    { code: "CBL-015", name: "USB-C cable 1.5 m", category: "Cables", unit: "piece", reorder_point: 60, target_level: 250, opening: 200, prices: [["Shenzhen Direct Imports", 310, 100, "SZ-UC15"], ["Saddar Wholesale", 420, 10]] },
    { code: "CBL-HDM", name: "HDMI cable 2 m", category: "Cables", unit: "piece", reorder_point: 40, target_level: 150, opening: 110, prices: [["Shenzhen Direct Imports", 480, 50, "SZ-HD20"]] },
    { code: "CBL-NET", name: "Network cable Cat 6, 3 m", category: "Cables", unit: "piece", reorder_point: 30, target_level: 120, opening: 95, prices: [["Hall Road Components", 350, 10]] },
    { code: "BAT-AA", name: "Rechargeable AA cell", category: "Power", unit: "piece", reorder_point: 80, target_level: 300, opening: 240, prices: [["Islamabad Power Supplies", 190, 40]] },
    { code: "PSU-012", name: "Power adapter 12 V 2 A", category: "Power", unit: "piece", reorder_point: 25, target_level: 90, opening: 70, prices: [["Islamabad Power Supplies", 780, 10, "IPS-122"], ["Hall Road Components", 850, 1]] },
    { code: "PSU-019", name: "Laptop charger 19 V 65 W", category: "Power", unit: "piece", reorder_point: 15, target_level: 50, opening: 42, prices: [["Islamabad Power Supplies", 2650, 5, "IPS-1965"]] },
    { code: "UPS-650", name: "UPS 650 VA", category: "Power", unit: "piece", reorder_point: 5, target_level: 15, opening: 12, prices: [["Islamabad Power Supplies", 14500, 1]] },
    { code: "RES-KIT", name: "Resistor kit, 600 pieces", category: "Components", unit: "kit", reorder_point: 10, target_level: 40, opening: 30, prices: [["Hall Road Components", 890, 5]] },
    { code: "CAP-KIT", name: "Capacitor kit, 200 pieces", category: "Components", unit: "kit", reorder_point: 10, target_level: 40, opening: 28, prices: [["Hall Road Components", 760, 5]] },
    { code: "BRD-UNO", name: "Microcontroller board", category: "Components", unit: "piece", reorder_point: 12, target_level: 40, opening: 32, prices: [["Shenzhen Direct Imports", 1850, 10, "SZ-MB3"], ["Hall Road Components", 2300, 1]] },
    { code: "SOL-060", name: "Soldering iron 60 W", category: "Tools", unit: "piece", reorder_point: 8, target_level: 25, opening: 20, prices: [["Hall Road Components", 1650, 2]] },
    { code: "SLD-WIR", name: "Solder wire 100 g", category: "Tools", unit: "roll", reorder_point: 20, target_level: 70, opening: 60, prices: [["Hall Road Components", 540, 10]] },
    { code: "TAPE-01", name: "Heat-resistant tape 10 mm", category: "Tools", unit: "roll", reorder_point: 15, target_level: 50, opening: 45, prices: [["Hall Road Components", 230, 5]] },
    { code: "MSE-WLS", name: "Wireless mouse", category: "Accessories", unit: "piece", reorder_point: 25, target_level: 100, opening: 85, prices: [["Shenzhen Direct Imports", 890, 20, "SZ-WM1"]] },
    { code: "KBD-USB", name: "USB keyboard", category: "Accessories", unit: "piece", reorder_point: 15, target_level: 60, opening: 48, prices: [["Shenzhen Direct Imports", 1250, 20, "SZ-KB1"]] },
    { code: "SPK-BT", name: "Bluetooth speaker", category: "Accessories", unit: "piece", reorder_point: 10, target_level: 35, opening: 26, prices: [["Shenzhen Direct Imports", 2900, 10]] },
  ],
  movements: [
    ["CBL-015", "sold", 60, 44], ["CBL-015", "sold", 55, 25], ["CBL-015", "sold", 48, 8],
    ["CBL-HDM", "sold", 28, 39], ["CBL-HDM", "sold", 24, 17],
    ["CBL-NET", "sold", 20, 30], ["CBL-NET", "sold", 18, 12],
    ["BAT-AA", "sold", 80, 42], ["BAT-AA", "sold", 90, 19], ["BAT-AA", "used", 8, 18, "Tester meters"],
    ["PSU-012", "sold", 16, 37], ["PSU-012", "sold", 21, 14], ["PSU-012", "returned", 2, 10, "Wrong plug"],
    ["PSU-019", "sold", 11, 33], ["PSU-019", "sold", 17, 9],
    ["UPS-650", "sold", 4, 28], ["UPS-650", "sold", 5, 11], ["UPS-650", "sold", 3, 2],
    ["RES-KIT", "sold", 7, 26], ["RES-KIT", "used", 1, 20, "Repairs bench"],
    ["CAP-KIT", "sold", 9, 24], ["CAP-KIT", "sold", 11, 6],
    ["BRD-UNO", "sold", 10, 32], ["BRD-UNO", "sold", 13, 13],
    ["SOL-060", "sold", 5, 27],
    ["SLD-WIR", "sold", 17, 29], ["SLD-WIR", "sold", 14, 10],
    ["TAPE-01", "sold", 12, 22],
    ["MSE-WLS", "sold", 22, 35], ["MSE-WLS", "sold", 26, 16],
    ["KBD-USB", "sold", 13, 31], ["KBD-USB", "sold", 12, 7],
    ["SPK-BT", "sold", 9, 21], ["SPK-BT", "sold", 8, 5],
  ],
  orders: [
    {
      suffix: "DEM01", supplier: "Hall Road Components", raised: 34, approval: "within_limit", sent: 33, expected: 29, received: true,
      lines: [["SLD-WIR", 20, 510], ["TAPE-01", 10]],
      deliveries: [{ ref: "HR-771", daysAgo: 29, items: [["SLD-WIR", 20]] }, { ref: "HR-780", daysAgo: 27, items: [["TAPE-01", 10]] }],
    },
    { suffix: "DEM02", supplier: "Shenzhen Direct Imports", raised: 26, approval: "manager", sent: 25, expected: 4, lines: [["CBL-015", 200], ["BRD-UNO", 30], ["SPK-BT", 20]] },
    { suffix: "DEM03", supplier: "Islamabad Power Supplies", raised: 2, lines: [["UPS-650", 12], ["PSU-019", 25]], notes: "Exam season: students buy chargers in January." },
    { suffix: "DEM04", supplier: "Hall Road Components", raised: 1, approval: "within_limit", lines: [["CAP-KIT", 30]] },
    { suffix: "DEM05", supplier: "Islamabad Power Supplies", raised: 4, approval: "within_limit", sent: 4, expected: -2, lines: [["BAT-AA", 200]] },
  ],
};

// For the client's trial (verification/client-trial.md): the kinds of goods he
// talked about, with invented numbers. Load it on the morning of the trial,
// because one delivery is due that day and must not be late yet.
const trial: Sample = {
  company: "Trial Hardware Shop",
  settings: { currency: "PKR", time_zone: "Asia/Karachi", approval_limit: 30_000 },
  suppliers: [
    { name: "Gujranwala Door Fittings", email: "orders@gujranwalafittings.example", phone: "055-5550301", lead_time_days: 7, payment_terms: "30 days" },
    { name: "Rawalpindi Tools", email: "sales@pinditools.example", phone: "051-5550302", lead_time_days: 1, payment_terms: "Cash on delivery" },
    { name: "Potohar Paint and Nails", email: "desk@potoharpaint.example", phone: "051-5550303", lead_time_days: 3, payment_terms: "15 days" },
  ],
  products: [
    { code: "TB-6", name: "Tower bolt 6 inch", category: "Door fittings", unit: "piece", reorder_point: 50, target_level: 120, opening: 120, prices: [["Gujranwala Door Fittings", 95, 48]] },
    { code: "HNG-4", name: "Door hinge 4 inch", category: "Door fittings", unit: "piece", reorder_point: 24, target_level: 96, opening: 90, prices: [["Gujranwala Door Fittings", 110, 24]] },
    { code: "LCK-D", name: "Door lock set", category: "Door fittings", unit: "set", reorder_point: 5, target_level: 20, opening: 20, prices: [["Gujranwala Door Fittings", 2300, 4]] },
    { code: "HDL-D", name: "Door handle", category: "Door fittings", unit: "pair", reorder_point: 10, target_level: 24, opening: 24, prices: [["Gujranwala Door Fittings", 1400, 6]] },
    { code: "DSC-4", name: "Grinder disc 4 inch", category: "Tools", unit: "piece", reorder_point: 25, target_level: 100, opening: 100, prices: [["Rawalpindi Tools", 85, 25]] },
    { code: "HMR-16", name: "Claw hammer 16 oz", category: "Tools", unit: "piece", reorder_point: 4, target_level: 12, opening: 12, prices: [["Rawalpindi Tools", 900, 2]] },
    { code: "NAL-2", name: "Wire nail 2 inch", category: "Fasteners", unit: "kg", reorder_point: 20, target_level: 80, opening: 80, prices: [["Potohar Paint and Nails", 300, 25]] },
    { code: "SCR-15", name: "Wood screw 1.5 inch", category: "Fasteners", unit: "box", reorder_point: 10, target_level: 40, opening: 40, prices: [["Potohar Paint and Nails", 340, 10]] },
    { code: "PNT-W", name: "White paint, 4 litre", category: "Paint", unit: "can", reorder_point: 6, target_level: 24, opening: 24, prices: [["Potohar Paint and Nails", 2800, 4]] },
    { code: "WIR-15", name: "Electric wire 1.5 mm, 90 m", category: "Electrical", unit: "coil", reorder_point: 3, target_level: 10, opening: 9, prices: [["Rawalpindi Tools", 7600, 1]] },
  ],
  movements: [
    ["TB-6", "sold", 48, 25], ["TB-6", "sold", 24, 6],
    ["HNG-4", "sold", 48, 30], ["HNG-4", "sold", 28, 9],
    ["LCK-D", "sold", 9, 28], ["LCK-D", "sold", 8, 7],
    ["HDL-D", "sold", 12, 26], ["HDL-D", "sold", 8, 13],
    ["DSC-4", "sold", 60, 20], ["DSC-4", "sold", 40, 4],
    ["HMR-16", "sold", 3, 15], ["NAL-2", "sold", 35, 12], ["SCR-15", "sold", 14, 10], ["PNT-W", "sold", 10, 8], ["WIR-15", "sold", 3, 18],
  ],
  orders: [
    { suffix: "DEM01", supplier: "Gujranwala Door Fittings", raised: 11, approval: "within_limit", sent: 11, expected: 4, lines: [["HDL-D", 20]] }, // late, nothing here yet
    { suffix: "DEM02", supplier: "Rawalpindi Tools", raised: 1, approval: "within_limit", sent: 1, expected: 0, lines: [["DSC-4", 100]] }, // due today, so not late
  ],
};

export const SAMPLES = { hardware, electronics, trial } as const;
export type SampleName = keyof typeof SAMPLES;
