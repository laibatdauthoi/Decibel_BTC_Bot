import { describe, expect, it } from 'vitest';

import {
  parseDecibelSelectedLeverageV1,
  parseDecibelAccountFeeRatesV1,
} from '../src/venue/decibel_authenticated_http_reader_v1.js';
import {
  getDecibelRiskEquityUsdV1,
  hasDecibelSecondaryCollateralV1,
} from '../src/execution/decibel_production_live_state_source_v1.js';

describe('authenticated HTTP response parsers', () => {
  it('recovers exact BTC leverage while FLAT from a deleted position row', () => {
    const sub = '0x123',
      market = '0x456';
    const row = {
      market,
      user: sub,
      size: 0,
      user_leverage: 40,
      is_isolated: false,
      is_deleted: true,
      tp_order_id: null,
      sl_order_id: null,
    };
    expect(parseDecibelSelectedLeverageV1([row], sub, market, 1000)).toMatchObject({
      userLeverage: 40,
      positionBase: 0,
      isIsolated: false,
    });
    expect(() =>
      parseDecibelSelectedLeverageV1([{ ...row, user: '0x789' }], sub, market, 1000),
    ).toThrow();
    expect(() =>
      parseDecibelSelectedLeverageV1([{ ...row, market: '0x789' }], sub, market, 1000),
    ).toThrow();
    expect(() => parseDecibelSelectedLeverageV1([row, row], sub, market, 1000)).toThrow();
  });
  it('reads product-specific fee rates with account identity, tier, discount and freshness', () => {
    const raw = {
      account: '0x123',
      perp: {
        user_maker_rate: 0.00015,
        user_taker_rate: 0.00045,
        fee_tier: 0,
        active_referral_discount: 0,
      },
      spot: { user_taker_rate: 0.0007 },
    };
    const fees = parseDecibelAccountFeeRatesV1(raw, '0x123', 1000);
    expect(fees).toMatchObject({
      takerFeeBps: 4.5,
      tier: 0,
      referralDiscount: 0,
      source: 'DECIBEL_AUTHENTICATED_REST_USER_FEE_RATES',
    });
    expect(fees.makerFeeBps).toBeCloseTo(1.5);
    expect(() =>
      parseDecibelAccountFeeRatesV1({ ...raw, account: '0x789' }, '0x123', 1000),
    ).toThrow();
    expect(() =>
      parseDecibelAccountFeeRatesV1({ ...raw, perp: undefined }, '0x123', 1000),
    ).toThrow();
  });
});

describe('Secondary collateral', () => {
  const secondary = [
    { asset_type: '0xabc', amount: 47.7, value_in_usdc: 46.27, haircut_bps: 1000 },
  ];

  it('sizes risk from the haircutted equity when collateral is not only USDC', () => {
    expect(hasDecibelSecondaryCollateralV1({ secondary_collateral: secondary })).toBe(true);
    expect(hasDecibelSecondaryCollateralV1({ secondary_collateral: null })).toBe(false);
    expect(hasDecibelSecondaryCollateralV1({ secondary_collateral: [] })).toBe(false);
    expect(hasDecibelSecondaryCollateralV1({})).toBe(false);
    expect(
      getDecibelRiskEquityUsdV1({
        perp_equity_balance: 38.18,
        perp_equity_haircutted: 33.04,
        secondary_collateral: secondary,
      }),
    ).toBe(33.04);
    // Never above the raw equity, and unchanged for a USDC-only account.
    expect(
      getDecibelRiskEquityUsdV1({
        perp_equity_balance: 20,
        perp_equity_haircutted: 25,
        secondary_collateral: null,
      }),
    ).toBe(20);
    expect(getDecibelRiskEquityUsdV1({ perp_equity_balance: 20, secondary_collateral: null })).toBe(
      20,
    );
    // Secondary collateral without a haircutted equity fails closed.
    expect(
      getDecibelRiskEquityUsdV1({ perp_equity_balance: 38.18, secondary_collateral: secondary }),
    ).toBeNaN();
  });
});
