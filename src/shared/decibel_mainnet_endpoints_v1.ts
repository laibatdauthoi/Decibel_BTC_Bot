/**
 * The two SDK endpoints the launcher needs. Loading the SDK only for them took over 1 s (more
 * on a cold start), and the bot process loads it again. A test keeps them equal to the SDK.
 */
export const DECIBEL_MAINNET_ENDPOINTS_V1 = Object.freeze({
  fullnodeUrl: 'https://api.mainnet.aptoslabs.com/v1',
  tradingHttpUrl: 'https://api.mainnet.aptoslabs.com/decibel',
});
