import { useEffect, useMemo, useState } from "react";
import { Plus } from "@untitledui/icons";
import {
  Button as AriaButton,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover as AriaPopover,
} from "react-aria-components";
import type {
  EditorAdMarker,
  EditorClipMetadataPatch,
  EditorClipSyndication,
  EditorCropWindow,
  EditorSelectionMode,
  EditorSubClip,
  EditorVerticalCropBreakpoint,
  EditorVerticalCropPanSettings,
} from "@/types/editor";
import type { VodJobRecord } from "@/types/vod-job";
import { pickLatestVodEncodeJobForEditorClip } from "@/types/vod-job";
import { cx } from "@/utils/cx";
import { EditorAdsList } from "./editor-ads-list";
import { EditorClipMetadataModal } from "./editor-clip-metadata-modal";
import { EditorClipsList } from "./editor-clips-list";
import { EditorSyndicationModal } from "./editor-syndication-modal";
import { EditorVerticalCropBreakpointsModal } from "./editor-vertical-crop-breakpoints-modal";

interface EditorRightPanelProps {
  selectionMode: EditorSelectionMode;
  clips: EditorSubClip[];
  clipUrl: string;
  channelId: string;
  selectedClipId: string | null;
  onSelectClip: (id: string | null) => void;
  playingClipId: string | null;
  isPlaying: boolean;
  onPlaySubclip: (clip: EditorSubClip) => void;
  onPause: () => void;
  onRemoveClip: (id: string) => void;
  onUpdateClipMetadata: (
    clipId: string,
    patch: EditorClipMetadataPatch,
  ) => void;
  onUpdateClipSyndication?: (clipId: string, syndication: EditorClipSyndication | undefined) => void;
  onSeek: (timeSeconds: number) => void;
  thumbnailsEnabled: boolean;
  clipsEmptyHint: string;
  /** Max seconds in the parent window (for clamping clip in/out in the list). */
  parentWindowDurationSec: number;
  onClipTimesCommit: (
    clipId: string,
    startTime: number,
    endTime: number,
  ) => { startTime: number; endTime: number } | null;
  onAdTimesCommit?: (
    adId: string,
    startTime: number,
    endTime: number,
  ) => { startTime: number; endTime: number } | null;
  onAddVerticalClip: () => void;
  onAddHorizontalClip: () => void;
  onAddAdSlot?: () => void;
  addAdSlotDisabled?: boolean;
  /** When false, hide all ads UI (ads list + "Add Ad Slot" + with-ads encode). Defaults to true. */
  adsEnabled?: boolean;
  vodJobs: VodJobRecord[];
  clipVodEncodeErrors: Record<string, string>;
  onClipStartVodEncode: (clipId: string, includeAds: boolean) => void | Promise<void>;
  onClipCancelVodEncode: (clipId: string) => void | Promise<void>;
  /** VOD timeline ad markers (EPG / time picker only). */
  ads?: EditorAdMarker[];
  selectedAdId?: string | null;
  onSelectAd?: (id: string | null) => void;
  onRemoveAd?: (id: string) => void;
  onAdOrderChange?: (id: string, newIndex: number) => void;
  onSaveVerticalCropFromModal?: (
    clipId: string,
    patch: {
      verticalCropMode: boolean;
      cropWindow: EditorCropWindow | null;
      verticalCropBreakpoints: EditorVerticalCropBreakpoint[] | undefined;
      verticalCropPanSettings?: EditorVerticalCropPanSettings | undefined;
    },
  ) => void;
  onOpenClipSubtitleGenerate?: (clipId: string) => void;
  onOpenClipSubtitleBurn?: (clipId: string) => void;
  subtitlesControlsEnabled?: boolean;
  /** Tenant flag: when false, hide the burn-in subtitles button in clip rows. */
  burnInControlsEnabled?: boolean;
  onOpenClipDubbing?: (clipId: string) => void;
  /** Opens the AI Content dialog for a clip. Shown only when provided. */
  onOpenClipAi?: (clip: EditorSubClip) => void;
  dubbingControlsEnabled?: boolean;
  /** Tenant flag: when false, hide the vertical crop button in clip rows. */
  verticalCropControlsEnabled?: boolean;
  /** Tenant flag: when false, hide the widgets (text / image) button in clip rows. */
  widgetsControlsEnabled?: boolean;
  availableLanguages?: string[];
  /** Tenant slug from URL; required for syndication API. */
  syndicationTenantId?: string;
  /** When true with tenant id, show per-clip syndication for YouTube. */
  syndicationYoutubeEnabled?: boolean;
  /** When true, new clips start with YouTube syndication enabled. */
  syndicationYoutubeDefaultEnabled?: boolean;
  /** When true with tenant id, show per-clip syndication for X / Twitter. */
  syndicationTwitterEnabled?: boolean;
  /** When true, new clips start with X syndication enabled. */
  syndicationTwitterDefaultEnabled?: boolean;
  /** When true with tenant id, show per-clip syndication for Facebook. */
  syndicationFacebookEnabled?: boolean;
  /** When true, new clips start with Facebook syndication enabled. */
  syndicationFacebookDefaultEnabled?: boolean;
  /** When true with tenant id, show per-clip syndication for Instagram. */
  syndicationInstagramEnabled?: boolean;
  /** When true, new clips start with Instagram syndication enabled. */
  syndicationInstagramDefaultEnabled?: boolean;
  /** When true with tenant id, show per-clip syndication for TikTok. */
  syndicationTiktokEnabled?: boolean;
  /** When true, new clips start with TikTok syndication enabled. */
  syndicationTiktokDefaultEnabled?: boolean;
  onAddTextWidget?: (clipId: string) => void;
  onAddImageWidgetFromFile?: (clipId: string, file: File) => Promise<void>;
  /** Realtime mode: show per-clip transcript action + modal. */
  realtimeTranscriptUi?: boolean;
  /** When true, show per-clip transcript/news control. */
  transcriptNewsUiEnabled?: boolean;
  onUpdateClipNewsLocales?: (clipId: string, newsLocales: Record<string, boolean>) => void;
  onSetClipTranscriptNewsGenerate?: (clipId: string, enabled: boolean) => void;
  /** Refetch VOD jobs after transcript speaker PATCH (realtime modal). */
  onVodJobsRefresh?: () => Promise<void>;
  /**
   * When true (default), the panel fills the available height and the clips
   * list scrolls inside it (live2vod editor). When false, the panel sizes to
   * its content so it stays compact initially (VOD clipping tool iframe), and
   * the clips list scroll area is capped by `clipsListMaxHeightClassName`.
   */
  fillAvailableHeight?: boolean;
  /**
   * Height Tailwind classes for the clips scroll area when
   * `fillAvailableHeight` is false (e.g. "min-h-[45vh] max-h-[65vh]"). Gives an
   * intermediate minimum so the timeline sits lower without being pushed
   * off-screen. Defaults to "min-h-[45vh] max-h-[65vh]".
   */
  clipsListHeightClassName?: string;
}

/**
 * Right sidebar: sub-clips list, per-clip metadata, ads, create actions.
 */
export function EditorRightPanel({
  selectionMode,
  clips,
  clipUrl,
  channelId,
  selectedClipId,
  onSelectClip,
  playingClipId,
  isPlaying,
  onPlaySubclip,
  onPause,
  onRemoveClip,
  onUpdateClipMetadata,
  onUpdateClipSyndication,
  onSeek,
  thumbnailsEnabled,
  clipsEmptyHint,
  parentWindowDurationSec,
  onClipTimesCommit,
  onAdTimesCommit,
  onAddVerticalClip,
  onAddHorizontalClip,
  onAddAdSlot,
  addAdSlotDisabled = false,
  adsEnabled = true,
  vodJobs,
  clipVodEncodeErrors,
  onClipStartVodEncode,
  onClipCancelVodEncode,
  ads = [],
  selectedAdId = null,
  onSelectAd,
  onRemoveAd,
  onAdOrderChange,
  onSaveVerticalCropFromModal,
  onOpenClipSubtitleGenerate,
  onOpenClipSubtitleBurn,
  subtitlesControlsEnabled = false,
  burnInControlsEnabled = false,
  onOpenClipDubbing,
  onOpenClipAi,
  dubbingControlsEnabled = false,
  verticalCropControlsEnabled = false,
  widgetsControlsEnabled = false,
  availableLanguages = ["en", "es", "he"],
  syndicationTenantId = "",
  syndicationYoutubeEnabled = false,
  syndicationYoutubeDefaultEnabled = false,
  syndicationTwitterEnabled = false,
  syndicationTwitterDefaultEnabled = false,
  syndicationFacebookEnabled = false,
  syndicationFacebookDefaultEnabled = false,
  syndicationInstagramEnabled = false,
  syndicationInstagramDefaultEnabled = false,
  syndicationTiktokEnabled = false,
  syndicationTiktokDefaultEnabled = false,
  onAddTextWidget,
  onAddImageWidgetFromFile,
  realtimeTranscriptUi = false,
  transcriptNewsUiEnabled = true,
  onUpdateClipNewsLocales,
  onSetClipTranscriptNewsGenerate,
  onVodJobsRefresh,
  fillAvailableHeight = true,
  clipsListHeightClassName = "min-h-[45vh] max-h-[65vh]",
}: EditorRightPanelProps) {
  const [clipMetadataId, setClipMetadataId] = useState<string | null>(null);
  const [syndicationClipId, setSyndicationClipId] = useState<string | null>(null);
  const [verticalCropModalClipId, setVerticalCropModalClipId] = useState<string | null>(null);

  const clipForMetadata = useMemo(
    () => (clipMetadataId ? clips.find((c) => c.id === clipMetadataId) ?? null : null),
    [clips, clipMetadataId],
  );

  const clipForSyndication = useMemo(
    () => (syndicationClipId ? clips.find((c) => c.id === syndicationClipId) ?? null : null),
    [clips, syndicationClipId],
  );

  // Syndication upload results live on the latest job's editorSpec (written by the backend runners
  // after encode completes, pushed here via the WS job_update). Surface them read-only to the modal
  // so the result feedback reflects the real outcome without mutating the editable clip drafts.
  const syndicationResults = useMemo<EditorClipSyndication | null>(() => {
    if (!syndicationClipId) return null;
    const job = pickLatestVodEncodeJobForEditorClip(vodJobs, syndicationClipId);
    const specClips = job?.editorSpec?.clips;
    if (!Array.isArray(specClips) || specClips.length === 0) return null;
    const jobClip =
      specClips.find((c) => c.editorClientClipId === syndicationClipId) ??
      (specClips.length === 1 ? specClips[0] : undefined);
    return jobClip?.syndication ?? null;
  }, [syndicationClipId, vodJobs]);

  const clipForVerticalCropModal = useMemo(
    () =>
      verticalCropModalClipId ? clips.find((c) => c.id === verticalCropModalClipId) ?? null : null,
    [clips, verticalCropModalClipId],
  );

  const clipMetadataReadOnly = useMemo(() => {
    if (!clipMetadataId) return false;
    let best: VodJobRecord | undefined;
    for (const j of vodJobs) {
      if (j.editorClipId !== clipMetadataId) continue;
      if (j.jobKind === "realtime_transcribe") continue;
      if (!best || j.createdAt > best.createdAt) best = j;
    }
    if (!best) return false;
    return (
      best.status === "queued" ||
      best.status === "processing" ||
      best.status === "uploading" ||
      best.status === "cancelling"
    );
  }, [clipMetadataId, vodJobs]);

  const syndicationReadOnly = useMemo(() => {
    if (!syndicationClipId) return false;
    let best: VodJobRecord | undefined;
    for (const j of vodJobs) {
      if (j.editorClipId !== syndicationClipId) continue;
      if (j.jobKind === "realtime_transcribe") continue;
      if (!best || j.createdAt > best.createdAt) best = j;
    }
    if (!best) return false;
    return (
      best.status === "queued" ||
      best.status === "processing" ||
      best.status === "uploading" ||
      best.status === "cancelling"
    );
  }, [syndicationClipId, vodJobs]);

  useEffect(() => {
    if (clipMetadataId && !clips.some((c) => c.id === clipMetadataId)) {
      setClipMetadataId(null);
    }
  }, [clips, clipMetadataId]);

  useEffect(() => {
    if (syndicationClipId && !clips.some((c) => c.id === syndicationClipId)) {
      setSyndicationClipId(null);
    }
  }, [clips, syndicationClipId]);

  useEffect(() => {
    if (verticalCropModalClipId && !clips.some((c) => c.id === verticalCropModalClipId)) {
      setVerticalCropModalClipId(null);
    }
  }, [clips, verticalCropModalClipId]);

  const verticalCropModalReadOnly = useMemo(() => {
    if (!verticalCropModalClipId) return false;
    let best: VodJobRecord | undefined;
    for (const j of vodJobs) {
      if (j.editorClipId !== verticalCropModalClipId) continue;
      if (j.jobKind === "realtime_transcribe") continue;
      if (!best || j.createdAt > best.createdAt) best = j;
    }
    if (!best) return false;
    return (
      best.status === "queued" ||
      best.status === "processing" ||
      best.status === "uploading" ||
      best.status === "cancelling"
    );
  }, [verticalCropModalClipId, vodJobs]);

  return (
    <div
      className={cx(
        "flex min-h-0 w-full flex-col gap-4 bg-primary",
        fillAvailableHeight && "h-full",
      )}
    >
      <section
        className={cx(
          "flex min-h-0 flex-col gap-2 overflow-hidden",
          fillAvailableHeight && "flex-1",
        )}
      >
        <div
          className={cx(
            "overflow-y-auto overflow-x-hidden",
            fillAvailableHeight ? "min-h-0 flex-1" : clipsListHeightClassName,
          )}
        >
          <div className="flex flex-col gap-4">
            <EditorClipsList
              clips={clips}
              clipUrl={clipUrl}
              channelId={channelId}
              selectedClipId={selectedClipId}
              onSelectClip={onSelectClip}
              playingClipId={playingClipId}
              isPlaying={isPlaying}
              onPlaySubclip={onPlaySubclip}
              onPause={onPause}
              onRemove={onRemoveClip}
              onEditMetadata={(c) => setClipMetadataId(c.id)}
              onOpenClipAi={onOpenClipAi}
              onSeek={onSeek}
              thumbnailsEnabled={thumbnailsEnabled}
              emptyHint={clipsEmptyHint}
              parentWindowDurationSec={parentWindowDurationSec}
              onClipTimesCommit={onClipTimesCommit}
              compact
              onOpenVerticalCropModal={(clipId) => {
                onSelectClip(clipId);
                setVerticalCropModalClipId(clipId);
              }}
              onOpenClipSubtitleGenerate={onOpenClipSubtitleGenerate}
              onOpenClipSubtitleBurn={onOpenClipSubtitleBurn}
              subtitlesControlsEnabled={subtitlesControlsEnabled}
              burnInControlsEnabled={burnInControlsEnabled}
              onOpenClipDubbing={onOpenClipDubbing}
              dubbingControlsEnabled={dubbingControlsEnabled}
              verticalCropControlsEnabled={verticalCropControlsEnabled}
              widgetsControlsEnabled={widgetsControlsEnabled}
              availableLanguages={availableLanguages}
              onOpenSyndication={
                (syndicationYoutubeEnabled ||
                  syndicationTwitterEnabled ||
                  syndicationFacebookEnabled ||
                  syndicationInstagramEnabled ||
                  syndicationTiktokEnabled) &&
                syndicationTenantId.trim()
                  ? (c) => setSyndicationClipId(c.id)
                  : undefined
              }
              onUpdateClipTitle={(clipId, title) => onUpdateClipMetadata(clipId, { title })}
              onAddTextWidget={onAddTextWidget}
              onAddImageWidgetFromFile={onAddImageWidgetFromFile}
              realtimeTranscriptUi={realtimeTranscriptUi}
              transcriptNewsUiEnabled={transcriptNewsUiEnabled}
              onUpdateClipNewsLocales={onUpdateClipNewsLocales}
              onSetClipTranscriptNewsGenerate={onSetClipTranscriptNewsGenerate}
              vodJobs={vodJobs}
              clipVodEncodeErrors={clipVodEncodeErrors}
              onClipStartVodEncode={onClipStartVodEncode}
              onClipCancelVodEncode={onClipCancelVodEncode}
              adsEnabled={adsEnabled}
              onVodJobsRefresh={onVodJobsRefresh}
            />
            {adsEnabled &&
            selectionMode !== "realtime" &&
            onSelectAd &&
            onRemoveAd &&
            onAdOrderChange &&
            onAdTimesCommit ? (
              <div className="border-t border-secondary pt-3">
                <EditorAdsList
                  ads={ads}
                  clipUrl={clipUrl}
                  channelId={channelId}
                  parentWindowDurationSec={parentWindowDurationSec}
                  selectedAdId={selectedAdId}
                  onSelectAd={onSelectAd}
                  onRemoveAd={onRemoveAd}
                  onAdOrderChange={onAdOrderChange}
                  onAdTimesCommit={onAdTimesCommit}
                  onSeek={onSeek}
                  thumbnailsEnabled={thumbnailsEnabled}
                />
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-center gap-2 border-t border-secondary pt-3">
          <MenuTrigger>
            <AriaButton
              aria-label="Add clip or ad slot"
              className={({ isPressed, isFocusVisible }) =>
                cx(
                  "flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-2 border-brand bg-brand-solid text-white shadow-md transition-colors hover:bg-brand-solid-hover",
                  (isPressed || isFocusVisible) && "outline-2 outline-offset-2 outline-focus-ring",
                )
              }
            >
              <Plus className="size-5" strokeWidth={2} aria-hidden />
            </AriaButton>
            <AriaPopover
              placement="top"
              offset={8}
              className={({ isEntering, isExiting }) =>
                cx(
                  "will-change-transform",
                  isEntering &&
                    "duration-200 ease-out animate-in fade-in placement-top:slide-in-from-bottom-2 placement-bottom:slide-in-from-top-2",
                  isExiting &&
                    "duration-150 ease-in animate-out fade-out placement-top:slide-out-to-bottom-2 placement-bottom:slide-out-to-top-2",
                )
              }
            >
              <Menu
                className="min-w-56 rounded-lg border border-secondary_alt bg-primary p-1 shadow-lg outline-none"
                onAction={(key) => {
                  if (key === "add-vertical") onAddVerticalClip();
                  if (key === "add-horizontal") onAddHorizontalClip();
                  if (key === "add-ad") onAddAdSlot?.();
                }}
              >
                <MenuItem
                  id="add-vertical"
                  className="cursor-pointer rounded-md px-3 py-2 text-left text-sm text-primary outline-none data-[focused]:bg-secondary"
                >
                  Add Vertical Clip
                </MenuItem>
                <MenuItem
                  id="add-horizontal"
                  className="cursor-pointer rounded-md px-3 py-2 text-left text-sm text-primary outline-none data-[focused]:bg-secondary"
                >
                  Add Horizontal Clip
                </MenuItem>
                {adsEnabled ? (
                  <MenuItem
                    id="add-ad"
                    isDisabled={addAdSlotDisabled || !onAddAdSlot}
                    className="cursor-pointer rounded-md px-3 py-2 text-left text-sm text-primary outline-none data-[focused]:bg-secondary"
                  >
                    Add Ad Slot
                  </MenuItem>
                ) : null}
              </Menu>
            </AriaPopover>
          </MenuTrigger>
        </div>
      </section>

      <EditorClipMetadataModal
        isOpen={clipForMetadata !== null}
        onOpenChange={(open) => {
          if (!open) setClipMetadataId(null);
        }}
        clip={clipForMetadata}
        clipUrl={clipUrl}
        channelId={channelId}
        onSave={onUpdateClipMetadata}
        onSeek={onSeek}
        readOnly={clipMetadataReadOnly}
      />

      <EditorSyndicationModal
        isOpen={clipForSyndication !== null}
        onOpenChange={(open) => {
          if (!open) setSyndicationClipId(null);
        }}
        tenantId={syndicationTenantId.trim()}
        clip={clipForSyndication}
        syndicationResults={syndicationResults}
        clipUrl={clipUrl}
        channelId={channelId}
        readOnly={syndicationReadOnly}
        onEditClipDetails={syndicationClipId ? () => setClipMetadataId(syndicationClipId) : undefined}
        syndicationYoutubeEnabled={syndicationYoutubeEnabled}
        syndicationYoutubeDefaultEnabled={syndicationYoutubeDefaultEnabled}
        syndicationTwitterEnabled={syndicationTwitterEnabled}
        syndicationTwitterDefaultEnabled={syndicationTwitterDefaultEnabled}
        syndicationFacebookEnabled={syndicationFacebookEnabled}
        syndicationFacebookDefaultEnabled={syndicationFacebookDefaultEnabled}
        syndicationInstagramEnabled={syndicationInstagramEnabled}
        syndicationInstagramDefaultEnabled={syndicationInstagramDefaultEnabled}
        syndicationTiktokEnabled={syndicationTiktokEnabled}
        syndicationTiktokDefaultEnabled={syndicationTiktokDefaultEnabled}
        onSave={onUpdateClipSyndication}
      />

      {onSaveVerticalCropFromModal ? (
        <EditorVerticalCropBreakpointsModal
          isOpen={clipForVerticalCropModal !== null}
          onOpenChange={(open) => {
            if (!open) setVerticalCropModalClipId(null);
          }}
          clip={clipForVerticalCropModal}
          readOnly={verticalCropModalReadOnly}
          onSave={onSaveVerticalCropFromModal}
        />
      ) : null}
    </div>
  );
}
