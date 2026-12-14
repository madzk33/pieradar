/**
 * Results of the closed 2012–2024 test (US, S&P 500 members at the time,
 * after trading costs except for the index), shown next to every plan.
 * Copied from .data/longtest/momentum-2026-12-14T11-11-18-458Z.json and
 * result-2026-12-14T07-59-41-747Z.json. Update only from a saved run.
 */
export const LONG_TEST = {
  from: "January 2012",
  to: "May 2024",
  rows: [
    { id: "momentum", name: "Momentum (50 stocks)", perYear: 0.152, worstFall: -0.246, status: "optional" },
    { id: "sp500", name: "S&P 500 index", perYear: 0.141, worstFall: -0.239, status: "index" },
    { id: "upside", name: "High-Upside", perYear: 0.103, worstFall: -0.226, status: "retired" },
    { id: "sip", name: "Smart SIP", perYear: 0.093, worstFall: -0.239, status: "retired" },
    { id: "dip", name: "Smart Dip", perYear: 0.05, worstFall: -0.275, status: "retired" },
  ],
  /** Momentum's yearly lead over the S&P 500 and its 90% range. */
  momentumLead: { average: 0.01, low: -0.03, high: 0.049 },
} as const;
