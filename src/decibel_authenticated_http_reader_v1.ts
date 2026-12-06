import { z } from 'zod';

export const DECIBEL_AUTHENTICATED_HTTP_READER_V1 = 'DECIBEL_AUTHENTICATED_HTTP_READER_V1' as const;
export const DECIBEL_AUTHENTICATED_HTTP_TRANSPORT_ID_V1 =
  'DECIBEL_AUTHENTICATED_HTTP_UNDICI_ISOLATED_AGENT_V1' as const;

const PositionSchema = z
  .object({
    market: z.string(),
    market_address: z.string().optional(),
    market_id: z.string().optional(),
    user: z.string(),
    size: z.number(),
    estimated_liquidation_price: z.number().finite().nonnegative().optional(),
    user_leverage: z.number().finite().positive().optional(),
    entry_price: z.number().finite().nonnegative().optional(),
    is_isolated: z.boolean().optional(),
    tp_order_id: z.string().nullable(),
    sl_order_id: z.string().nullable(),
    sl_trigger_price: z.number().finite().positive().nullable().optional(),
    sl_limit_price: z.number().finite().positive().nullable().optional(),
  })
  .passthrough();

function normalizeIdentity(value: string): string {
  if (!/^0x[0-9a-f]{1,64}$/i.test(value)) throw new Error('AUTHENTICATED_RISK_IDENTITY_INVALID');
  return value.toLowerCase().slice(2).padStart(64, '0');
}
export function parseDecibelSelectedLeverageV1(
  raw: unknown,
  subaccount: string,
  market: string,
  observedAt: number,
) {
  const rows = z.array(PositionSchema).parse(raw);
  const matches = rows.filter((row) => normalizeIdentity(row.market) === normalizeIdentity(market));
  if (
    rows.some((row) => normalizeIdentity(row.user) !== normalizeIdentity(subaccount)) ||
    matches.length !== 1 ||
    matches[0]!.user_leverage === undefined ||
    matches[0]!.is_isolated === undefined
  )
    throw new Error('AUTHENTICATED_SELECTED_LEVERAGE_IDENTITY_OR_COVERAGE_INVALID');
  const row = matches[0]!;
  return Object.freeze({
    source: 'AUTHENTICATED_BTC_POSITION_SETTINGS' as const,
    observedAt,
    userLeverage: row.user_leverage!,
    positionBase: row.size,
    isIsolated: row.is_isolated!,
    market,
    subaccount,
  });
}
export function parseDecibelAccountFeeRatesV1(
  raw: unknown,
  subaccount: string,
  observedAt: number,
) {
  const value = z
    .object({
      account: z.string(),
      perp: z.object({
        user_maker_rate: z.number().finite(),
        user_taker_rate: z.number().finite().nonnegative(),
        fee_tier: z.number().int().nonnegative(),
        active_referral_discount: z.number().min(0).max(1),
      }),
    })
    .parse(raw);
  if (normalizeIdentity(value.account) !== normalizeIdentity(subaccount))
    throw new Error('AUTHENTICATED_FEE_ACCOUNT_MISMATCH');
  return Object.freeze({
    source: 'DECIBEL_AUTHENTICATED_REST_USER_FEE_RATES' as const,
    observedAt,
    makerFeeBps: value.perp.user_maker_rate * 10000,
    takerFeeBps: value.perp.user_taker_rate * 10000,
    tier: value.perp.fee_tier,
    referralDiscount: value.perp.active_referral_discount,
    subaccount,
  });
}
export type decibel_selected_leverage_v1 = ReturnType<typeof parseDecibelSelectedLeverageV1>;
export type decibel_account_fee_rates_v1 = ReturnType<typeof parseDecibelAccountFeeRatesV1>;

export type decibel_authenticated_http_account_overview_v1 = Readonly<{
  perp_equity_balance: number;
  perp_equity_haircutted?: number;
  secondary_collateral?: unknown;
  total_margin: number;
  cross_available_to_trade: number;
  unrealized_pnl?: number;
  maintenance_margin?: number;
  cross_margin_ratio?: number;
  margin_deficit?: number;
}>;
export type decibel_authenticated_http_position_v1 = Readonly<{
  market: string;
  market_address?: string;
  market_id?: string;
  user: string;
  size: number;
  estimated_liquidation_price?: number;
  user_leverage?: number;
  entry_price?: number;
  is_isolated?: boolean;
  tp_order_id: string | null;
  sl_order_id: string | null;
  sl_trigger_price?: number | null;
  sl_limit_price?: number | null;
}>;
export type decibel_authenticated_http_open_order_v1 = Readonly<{
  market: string;
  market_address?: string;
  market_id?: string;
  order_id: string;
  client_order_id: string | null;
  orig_size: number | null;
  remaining_size: number | null;
  price: number | null;
  is_buy: boolean;
  is_tpsl: boolean;
  is_reduce_only?: boolean;
}>;
