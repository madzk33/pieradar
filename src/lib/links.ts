/** Path of a stock's own page. Accepts a pie-holding ticker or a market-data symbol. */
export const stockHref = (tickerOrSymbol: string) => `/stock/${encodeURIComponent(tickerOrSymbol)}`;
