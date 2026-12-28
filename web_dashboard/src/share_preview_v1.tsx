import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { SessionModal } from './session_modal_v1';
import {
  createSessionSharePngV1,
  downloadSessionSharePngV1,
  getOverviewShareRowsV1,
  type share_card_data_v1,
} from './overview_share_v1';

export type share_copy_status_v1 = 'COPYING' | 'COPIED' | 'COPY_FAILED' | 'UNSUPPORTED';

/** Called synchronously by a click handler. Promise-valued ClipboardItem retains user activation. */
export function copySessionPngV1(png: Promise<Blob>): Promise<share_copy_status_v1> {
  if (
    !globalThis.isSecureContext ||
    typeof ClipboardItem === 'undefined' ||
    !navigator.clipboard?.write
  )
    return Promise.resolve('UNSUPPORTED');
  try {
    return navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).then(
      () => 'COPIED' as const,
      () => 'COPY_FAILED' as const,
    );
  } catch {
    return Promise.resolve('COPY_FAILED');
  }
}

let NextPreviewId = 0;
export type share_preview_request_v1 = Readonly<{
  id: number;
  data: share_card_data_v1;
  png: Promise<Blob>;
  rows: readonly (readonly [string, string])[];
}>;
export function startSessionShareV1(
  data: share_card_data_v1,
  rows: readonly (readonly [string, string])[] = 'headline' in data
    ? []
    : getOverviewShareRowsV1(data),
): share_preview_request_v1 {
  const png = createSessionSharePngV1(data, rows);
  void png.catch(() => undefined);
  return { id: ++NextPreviewId, data, png, rows };
}

export type share_card_v1 = Readonly<{
  data: share_card_data_v1;
  rows: readonly (readonly [string, string])[];
}>;
/** One side of the switch in the preview; `unavailable` says why a side has no card. */
export type share_option_v1 = Readonly<{
  label: string;
  card: share_card_v1 | null;
  unavailable: string;
}>;

export async function decodeSessionPngV1(blob: Blob): Promise<{ blob: Blob; url: string }> {
  if (blob.type !== 'image/png' || blob.size < 8) throw new Error('PNG_INVALID');
  const signature = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  if (![137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => signature[index] === value))
    throw new Error('PNG_INVALID');
  const url = URL.createObjectURL(blob);
  try {
    const Preview = new Image();
    Preview.src = url;
    await Preview.decode();
    if (Preview.naturalWidth <= 0 || Preview.naturalHeight <= 0)
      throw new Error('PNG_DECODE_FAILED');
    return { blob, url };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

export const ShareIcon = () => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <circle cx="18" cy="5" r="3" />
    <circle cx="6" cy="12" r="3" />
    <circle cx="18" cy="19" r="3" />
    <path d="m8.59 13.51 6.82 3.98M15.41 6.51l-6.82 3.98" />
  </svg>
);

export const SharePreview = (
  props: Readonly<{
    request: share_preview_request_v1;
    close: () => void;
    switcher?: ReactNode;
  }>,
) => {
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  const [status, setStatus] = useState<share_copy_status_v1 | 'IDLE'>('IDLE');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const BlobRef = useRef<{ request: share_preview_request_v1; blob: Blob } | null>(null);
  const CopyVersion = useRef(0);
  const CopyBusy = useRef(false);
  const CopyResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelCopyReset = (): void => {
    if (CopyResetTimer.current !== null) {
      clearTimeout(CopyResetTimer.current);
      CopyResetTimer.current = null;
    }
  };
  useEffect(() => {
    let active = true;
    let ownedUrl: string | null = null;
    setImage(null);
    setFailed(false);
    setStatus('IDLE');
    CopyBusy.current = false;
    const png =
      BlobRef.current?.request === props.request
        ? Promise.resolve(BlobRef.current.blob)
        : attempt === 0
          ? props.request.png
          : createSessionSharePngV1(props.request.data, props.request.rows);
    void png
      .then(async (blob) => {
        if (!active) return;
        BlobRef.current = { request: props.request, blob };
        const decoded = await decodeSessionPngV1(blob);
        if (!active) {
          URL.revokeObjectURL(decoded.url);
          return;
        }
        ownedUrl = decoded.url;
        setImage(decoded);
      })
      .catch((error: unknown) => {
        if (active) {
          if (error instanceof Error && error.message === 'PNG_INVALID') BlobRef.current = null;
          setFailed(true);
        }
      });
    return () => {
      active = false;
      CopyVersion.current++;
      cancelCopyReset();
      if (ownedUrl) URL.revokeObjectURL(ownedUrl);
    };
  }, [props.request, attempt]);
  const copyImage = () => {
    if (!image || failed || CopyBusy.current) return;
    cancelCopyReset();
    CopyBusy.current = true;
    const version = ++CopyVersion.current;
    setStatus('COPYING');
    void copySessionPngV1(Promise.resolve(image.blob)).then((result) => {
      if (CopyVersion.current !== version) return;
      CopyBusy.current = false;
      setStatus(result);
      if (result === 'COPIED') {
        CopyResetTimer.current = setTimeout(() => {
          CopyResetTimer.current = null;
          if (CopyVersion.current === version) setStatus('IDLE');
        }, 3000);
      }
    });
  };
  return (
    <SessionModal title="SHARE PREVIEW" close={props.close} className="session-share-preview">
      <div className="activity-modal-scroll">
        {props.switcher}
        <div className="share-preview-image" aria-busy={!image && !failed}>
          {failed ? (
            <div role="status">
              <p>Preview unavailable. Check image loading and retry.</p>
              <button type="button" onClick={() => setAttempt((value) => value + 1)}>
                RETRY
              </button>
            </div>
          ) : image ? (
            <img
              src={image.url}
              alt={`Session card: ${props.request.data.sessionId}`}
              onError={() => {
                setFailed(true);
                setImage(null);
              }}
            />
          ) : (
            <p role="status">LOADING</p>
          )}
        </div>
        <div className="share-preview-actions">
          <button
            type="button"
            className={status === 'COPIED' && image && !failed ? 'share-copy-success' : undefined}
            disabled={!image || failed || status === 'COPYING'}
            onClick={copyImage}
            aria-live="polite"
          >
            {status === 'COPYING' ? (
              'COPYING...'
            ) : status === 'COPIED' && image && !failed ? (
              <>
                <svg
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  aria-hidden="true"
                >
                  <path d="m4 12 5 5 11-11" />
                </svg>{' '}
                COPIED
              </>
            ) : (
              'COPY IMAGE'
            )}
          </button>
          {(status === 'COPY_FAILED' || status === 'UNSUPPORTED') && (
            <span role="status">
              {status === 'COPY_FAILED'
                ? 'COPY FAILED'
                : 'Clipboard unavailable in this browser/context'}
            </span>
          )}
          <button
            type="button"
            disabled={!image || failed}
            onClick={() => {
              if (image) void downloadSessionSharePngV1(image.blob, props.request.data.sessionId);
            }}
          >
            DOWNLOAD PNG
          </button>
        </div>
      </div>
    </SessionModal>
  );
};

export const ShareSwitch = (
  props: Readonly<{
    options: readonly Readonly<{ label: string; unavailable: string; ready: boolean }>[];
    selected: number;
    onSelect: (index: number) => void;
  }>,
) => (
  <div className="share-preview-switch" role="group" aria-label="Card type">
    {props.options.map((option, index) => (
      <button
        key={option.label}
        type="button"
        aria-pressed={index === props.selected}
        disabled={!option.ready}
        title={option.ready ? undefined : option.unavailable}
        onClick={() => props.onSelect(index)}
      >
        {option.label}
      </button>
    ))}
  </div>
);

type open_share_v1 = Readonly<{
  selected: number;
  options: readonly Readonly<{
    label: string;
    unavailable: string;
    request: share_preview_request_v1 | null;
  }>[];
}>;

export function useSessionSharePreviewV1() {
  const [opened, setOpened] = useState<open_share_v1 | null>(null);
  /** Opens on the first option that has a card. Every card is drawn once, when opened. */
  const openShareOptions = (options: readonly share_option_v1[]): void => {
    const selected = options.findIndex((option) => option.card !== null);
    if (selected < 0) return;
    setOpened({
      selected,
      options: options.map(({ label, unavailable, card }) => ({
        label,
        unavailable,
        request: card === null ? null : startSessionShareV1(card.data, card.rows),
      })),
    });
  };
  const request = opened?.options[opened.selected]?.request ?? null;
  return {
    openShareOptions,
    openShare: (card: share_card_v1) =>
      openShareOptions([{ label: 'SESSION', card, unavailable: '' }]),
    preview:
      opened && request
        ? createPortal(
            <SharePreview
              request={request}
              close={() => setOpened(null)}
              switcher={
                opened.options.length > 1 ? (
                  <ShareSwitch
                    options={opened.options.map((option) => ({
                      ...option,
                      ready: option.request !== null,
                    }))}
                    selected={opened.selected}
                    onSelect={(selected) => setOpened({ ...opened, selected })}
                  />
                ) : undefined
              }
            />,
            document.body,
          )
        : null,
  };
}
