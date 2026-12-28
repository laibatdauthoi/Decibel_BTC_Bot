export type overview_share_data_v1 = Readonly<{
  sessionId: string;
  status: string;
  action: string;
  progress: string;
  /** Drawn as a ring before the progress; none without a target. */
  progressRatio?: number | null;
  elapsed: string;
  capital: string;
  pnl: string;
  maxLoss: string;
  target: string;
  volume: string;
  observedAt: number;
  costPerMillion?: number | null;
}>;

/** A card without session fields: the headline figure is drawn large above the rows. */
export type headline_share_data_v1 = Readonly<{
  sessionId: string;
  observedAt: number;
  tag: string;
  headline: readonly [string, string];
  /** The colours of the account window: dark card, light title bar. */
  dark?: boolean;
}>;
export type share_card_data_v1 = overview_share_data_v1 | headline_share_data_v1;

export function calculateOverviewCostPerMillionV1(
  pnlUsd: number | null,
  volumeUsd: number | null,
): number | null {
  if (
    pnlUsd === null ||
    volumeUsd === null ||
    !Number.isFinite(pnlUsd) ||
    !Number.isFinite(volumeUsd) ||
    volumeUsd <= 0
  )
    return null;
  const cost = (-pnlUsd / volumeUsd) * 1_000_000;
  return Number.isFinite(cost) ? (cost === 0 ? 0 : cost) : null;
}

export function getOverviewShareRowsV1(
  data: overview_share_data_v1,
): readonly (readonly [string, string])[] {
  return [
    ['Bot Status', data.status],
    ['Current Action', data.action],
    ['Progress', data.progress],
    ['Elapsed Time', data.elapsed],
    ['Capital', data.capital],
    ['Session PnL', data.pnl],
    ['Max Loss', data.maxLoss],
    ['Target Volume', data.target],
    ['Executed Volume', data.volume],
    ['COST / 1M VOL', formatShareCostPerMillionV1(data.costPerMillion ?? null)],
  ];
}

/** All-time card, or null while a figure is unverified. */
export function getAllTimeShareCardV1(
  history:
    | Readonly<{
        totalSessionsExecuted: number | null;
        lifetimeVolumeUsd?: number | null;
        allTimeNetPnlUsd?: number | null;
      }>
    | null
    | undefined,
  observedAt: number,
): Readonly<{
  data: headline_share_data_v1;
  rows: readonly (readonly [string, string])[];
}> | null {
  const sessions = history?.totalSessionsExecuted ?? null;
  const volume = history?.lifetimeVolumeUsd ?? null;
  const pnl = history?.allTimeNetPnlUsd ?? null;
  if (sessions === null || sessions <= 0 || volume === null || volume <= 0 || pnl === null)
    return null;
  if (![sessions, volume, pnl].every(Number.isFinite)) return null;
  const usd = (value: number) =>
    value.toLocaleString(undefined, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  return {
    data: {
      sessionId: 'all_time',
      observedAt,
      tag: 'ALL TIME',
      headline: ['Total Executed Volume', usd(volume)],
    },
    rows: [
      ['All-Time PnL', (pnl > 0 ? '+' : '') + usd(pnl)],
      [
        'COST / 1M VOL',
        formatShareCostPerMillionV1(calculateOverviewCostPerMillionV1(pnl, volume)),
      ],
      ['Sessions', sessions.toLocaleString()],
      ['Avg Volume / Session', usd(volume / sessions)],
    ],
  };
}

/**
 * Display value of a cost per 1M volume, signed like PnL: a loss is negative (red, "-"),
 * a profit is positive (green, "+").
 */
export function getCostPerMillionDisplayValueV1(cost: number | null): number | null {
  if (cost === null || !Number.isFinite(cost)) return null;
  return cost === 0 ? 0 : -cost;
}

export function formatShareCostPerMillionV1(value: number | null): string {
  const display = getCostPerMillionDisplayValueV1(value);
  return display === null
    ? 'UNVERIFIED'
    : (display > 0 ? '+' : '') +
        display.toLocaleString(undefined, {
          style: 'currency',
          currency: 'USD',
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
}

const SIGNED_SHARE_LABELS_V1 = new Set(['SESSION PNL', 'ALL-TIME PNL', 'NET PNL', 'COST / 1M VOL']);

/** PnL-like rows are red when negative and green when positive, like the dashboard. */
export function getShareValueColorV1(label: string, value: string, dark = false): string {
  const name = label.toUpperCase();
  if (SIGNED_SHARE_LABELS_V1.has(name) || name.startsWith('REALIZED PNL')) {
    if (value.startsWith('-')) return dark ? '#ff5f82' : '#dc2753';
    if (value.startsWith('+')) return dark ? '#3fbf8f' : '#16835f';
  }
  return dark ? '#f5f1e7' : '#0a0b0c';
}

/** The progress ring of the Overview. */
function drawRing(Context: CanvasRenderingContext2D, x: number, y: number, ratio: number): void {
  const top = -Math.PI / 2;
  const part = Math.min(1, Math.max(0, ratio));
  for (const [color, end] of [
    ['#d7d3c8', 1],
    ['#16835f', part],
  ] as const) {
    Context.beginPath();
    Context.arc(x, y, 11, top, top + 2 * Math.PI * end);
    Context.lineWidth = 3.5;
    Context.strokeStyle = color;
    Context.stroke();
  }
}

/** One PNG renderer for Overview, Activity, preview, clipboard and explicit downloads. */
export async function createSessionSharePngV1(
  data: share_card_data_v1,
  rows: readonly (readonly [string, string])[] = 'headline' in data
    ? []
    : getOverviewShareRowsV1(data),
): Promise<Blob> {
  // A weight no page element uses yet is not loaded, and the canvas would fall back to Arial.
  await Promise.all(['400', '500'].map((weight) => document.fonts.load(`${weight} 28px Fredoka`)));
  await document.fonts.ready;
  const Logo = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      Logo.onload = () => resolve();
      Logo.onerror = () => reject(new Error('SHARE_CARD_LOGO_UNAVAILABLE'));
      Logo.src = '/branding/mm-logo.png';
    });
    await Logo.decode();
  } catch {
    throw new Error('SHARE_CARD_LOGO_UNAVAILABLE');
  }
  if (Logo.naturalWidth <= 0 || Logo.naturalHeight <= 0)
    throw new Error('SHARE_CARD_LOGO_UNAVAILABLE');
  const Canvas = document.createElement('canvas');
  Canvas.width = 1200;
  Canvas.height = 900;
  const Context = Canvas.getContext('2d');
  if (!Context) throw new Error('SHARE_CARD_CANVAS_UNAVAILABLE');
  const dark = 'dark' in data && data.dark === true;
  const mutedColor = dark ? '#b9b6ad' : '#77766f';
  Context.fillStyle = dark ? '#090a0b' : '#eeeade';
  Context.fillRect(0, 0, 1200, 900);
  Context.fillStyle = dark ? '#f5f1e7' : '#090a0b';
  Context.fillRect(0, 0, 1200, 120);
  Context.fillStyle = dark ? '#090a0b' : '#f5f1e7';
  Context.font = '500 40px Fredoka, sans-serif';
  const logoHeight = 96;
  const logoWidth = (Logo.naturalWidth / Logo.naturalHeight) * logoHeight;
  Context.drawImage(Logo, 48, (120 - logoHeight) / 2, logoWidth, logoHeight);
  Context.fillText('DECIBEL / MM V1', 48 + logoWidth + 14, 76);
  const headline = 'headline' in data ? data.headline : null;
  if ('tag' in data) {
    Context.font = '500 30px Fredoka, sans-serif';
    Context.textAlign = 'right';
    Context.fillText(data.tag, Canvas.width - 48, 71);
    Context.textAlign = 'left';
  }
  /** Sets the font, smaller when the text is wider than its place. */
  const fitFont = (text: string, size: number, maxWidth: number): void => {
    Context.font = `500 ${size}px Fredoka, sans-serif`;
    const { width } = Context.measureText(text);
    if (width > maxWidth)
      Context.font = `500 ${Math.floor((size * maxWidth) / width)}px Fredoka, sans-serif`;
  };
  Context.font = '500 92px Fredoka, sans-serif';
  const headlineRight =
    headline === null ? 0 : 48 + Math.min(Context.measureText(headline[1]).width, 700);
  // Long labels of the account cards push the values to the right.
  Context.font = '400 28px Fredoka, sans-serif';
  const valueLeft = dark
    ? Math.min(
        560,
        Math.max(
          475,
          ...rows.map(([label]) => 48 + Context.measureText(label.toUpperCase()).width + 32),
        ),
      )
    : 475;
  const valueMaxWidth = Canvas.width * 0.75 - 24 - valueLeft;
  const ratio = 'progressRatio' in data ? (data.progressRatio ?? null) : null;
  const getIndent = (label: string): number => (ratio !== null && label === 'Progress' ? 38 : 0);
  const valueSize = dark ? 34 : 27;
  Context.font = `500 ${valueSize}px Fredoka, sans-serif`;
  const valueRight = Math.max(
    valueLeft,
    headlineRight,
    ...rows.map(
      ([label, value]) =>
        valueLeft + Math.min(getIndent(label) + Context.measureText(value).width, valueMaxWidth),
    ),
  );
  const bodyLogoLeft = Math.max(Canvas.width * 0.55, valueRight + 32);
  const bodyLogoRight = Canvas.width - 48;
  const bodyLogoTop = 120;
  const bodyLogoBottom = Canvas.height - 140;
  const logoScale = Math.min(
    ((bodyLogoRight - bodyLogoLeft) * 0.7) / Logo.naturalWidth,
    ((bodyLogoBottom - bodyLogoTop) * 0.52) / Logo.naturalHeight,
  );
  const bodyLogoWidth = Logo.naturalWidth * logoScale * 1.5;
  const bodyLogoHeight = Logo.naturalHeight * logoScale * 1.5;
  Context.save();
  Context.globalAlpha = 0.75;
  Context.drawImage(
    Logo,
    bodyLogoLeft + (bodyLogoRight - bodyLogoLeft - bodyLogoWidth) / 2,
    bodyLogoTop + (bodyLogoBottom - bodyLogoTop - bodyLogoHeight) / 2,
    bodyLogoWidth,
    bodyLogoHeight,
  );
  Context.restore();
  if (headline !== null) {
    Context.fillStyle = mutedColor;
    Context.font = `400 ${dark ? 30 : 26}px Fredoka, sans-serif`;
    Context.fillText(headline[0].toUpperCase(), 48, 210);
    Context.fillStyle = dark ? '#ffd84d' : '#0a0b0c';
    fitFont(headline[1], 92, 700);
    Context.fillText(headline[1], 48, 312, 700);
  }
  for (const [index, [label, value]] of rows.entries()) {
    const y =
      headline === null
        ? 180 + index * (rows.length > 9 ? 60 : 66)
        : (dark ? 412 : 430) + index * (dark ? (rows.length > 5 ? 65 : 74) : 78);
    Context.fillStyle = mutedColor;
    Context.font = `400 ${dark ? 28 : 23}px Fredoka, sans-serif`;
    Context.fillText(label.toUpperCase(), 48, y, valueLeft - 75);
    const indent = getIndent(label);
    if (ratio !== null && indent > 0) drawRing(Context, valueLeft + 13, y - 9, ratio);
    Context.fillStyle = getShareValueColorV1(label, value, dark);
    fitFont(value, valueSize, valueMaxWidth - indent);
    Context.fillText(value, valueLeft + indent, y, valueMaxWidth - indent);
  }
  Context.fillStyle = mutedColor;
  const snapshot = new Date(data.observedAt).toISOString();
  if (dark) {
    Context.font = '400 32px Fredoka, sans-serif';
    Context.fillText(`Snapshot: ${snapshot.slice(0, 16).replace('T', ' ')} UTC`, 48, 838);
  } else {
    Context.font = '400 25px Fredoka, sans-serif';
    Context.fillText(
      'Net trading cost uses canonical PnL after trading fees; funding and gas excluded.',
      48,
      800,
    );
    Context.fillText('Snapshot: ' + snapshot, 48, 842);
  }
  const blob = await new Promise<Blob>((resolve, reject) =>
    Canvas.toBlob(
      (value) => (value ? resolve(value) : reject(new Error('SHARE_CARD_ENCODING_FAILED'))),
      'image/png',
    ),
  );
  return blob;
}

type save_picker_v1 = (
  options: Readonly<{
    id: string;
    startIn: string;
    suggestedName: string;
    types: readonly Readonly<{ description: string; accept: Record<string, string[]> }>[];
  }>,
) => Promise<FileSystemFileHandle>;

/** Asks where to save the card; browsers without that dialog use their download folder. */
export async function downloadSessionSharePngV1(blob: Blob, sessionId: string): Promise<void> {
  const name = `decibel_session_${sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}.png`;
  const picker = (window as { showSaveFilePicker?: save_picker_v1 }).showSaveFilePicker;
  if (picker !== undefined) {
    try {
      const File = await picker.call(window, {
        id: 'decibel-card',
        startIn: 'downloads',
        suggestedName: name,
        types: [{ description: 'PNG image', accept: { 'image/png': ['.png'] } }],
      });
      const Writer = await File.createWritable();
      await Writer.write(blob);
      await Writer.close();
      return;
    } catch (error) {
      // Closing the dialog cancels; anything else falls back to a normal download.
      if (error instanceof DOMException && error.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(blob);
  const Link = document.createElement('a');
  Link.href = url;
  Link.download = name;
  Link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function downloadOverviewShareCardV1(
  data: overview_share_data_v1,
  rows: readonly (readonly [string, string])[] = getOverviewShareRowsV1(data),
): Promise<void> {
  await downloadSessionSharePngV1(await createSessionSharePngV1(data, rows), data.sessionId);
}
