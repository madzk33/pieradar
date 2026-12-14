/** The live momentum portfolio: one entry per twice-yearly review, written by scripts/momentum-review.mts. */
import json from "./momentum-model.json";

export interface MomentumPick {
  id: string;
  name: string;
  sector: string;
  t212Ticker: string | null;
  rank: number;
  /** Share of the momentum part on the review's date. */
  weight: number;
}

export interface MomentumReview {
  /** Prices and filings up to this day were used. */
  asOf: string;
  /** When the list was written down. The live record starts after this. */
  recordedAt: string;
  ranked: number;
  picks: MomentumPick[];
  /** Holdings from the previous review that fell out of the top 100. */
  dropped: string[];
}

export interface MomentumModel {
  reviews: MomentumReview[];
}

export const MOMENTUM_MODEL = json as MomentumModel;
