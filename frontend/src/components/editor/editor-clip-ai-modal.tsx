import { useEffect, useMemo, useRef, useState } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Dialog, Modal, ModalOverlay } from "@/components/application/modals/modal";
import { BuyCreditsModal } from "@/components/vod-ai/vod-ai-buy-credits-modal";
import { VodAiPanel } from "@/components/vod-ai/vod-ai-panel";
import vodAiI18n from "@/i18n/vod-ai-i18n";
import { useTenantSettings } from "@/providers/tenant-settings-provider";
import { cancelCreditOrder, fetchAiCredits } from "@/services/ai-credits.service";
import type { AiCreditsResponse, AiRunOptions, CreditOrder } from "@/types/ai-credits";
import type { EditorSubClip } from "@/types/editor";
import type { InsightVodDocument } from "@/types/insight-vod";
import type { VodJobRecord } from "@/types/vod-job";
import { clipAiSelectionFromClip, type ClipAiSelection } from "@/utils/editor-clip-ai-config";
import { aiBackgroundFromEncodeJob } from "@/utils/vod-ai-activity";
import { tenantAvailableDubbingLanguages, tenantDubbingEnabled } from "@/utils/tenant-dubbing-defaults";
import { tenantAvailableLanguages, tenantNewsButtonEnabled } from "@/utils/tenant-subtitle-defaults";

const EMPTY_RATES = { stt: 0, article: 0, subtitles: 0, dubbing: 0 };

function optionsFromTenant(
  tenant: ReturnType<typeof useTenantSettings>["tenant"],
  creditsPerMinute: AiRunOptions["creditsPerMinute"],
  durationSec: number,
): AiRunOptions {
  const news = tenantNewsButtonEnabled(tenant);
  const subtitles = tenant?.subtitlesEnabled !== false;
  const dubbing = tenantDubbingEnabled(tenant);
  const langs = tenantAvailableLanguages(tenant);
  const dubLangs = tenantAvailableDubbingLanguages(tenant);
  return {
    durationSec,
    creditsPerMinute,
    enabled: { stt: news, article: news, subtitles, dubbing },
    languages: {
      stt: ["auto", ...langs],
      article: langs,
      subtitles: langs,
      dubbing: dubLangs,
    },
  };
}

interface EditorClipAiModalProps {
  clip: EditorSubClip;
  encodeJob?: VodJobRecord | null;
  onClose: () => void;
  onSave: (clipId: string, selection: ClipAiSelection) => void;
}

function EditorClipAiModalBody({ clip, encodeJob, onClose, onSave }: EditorClipAiModalProps) {
  const { t } = useTranslation("vodAi");
  const { tenant } = useTenantSettings();
  const [creditsData, setCreditsData] = useState<AiCreditsResponse | null>(null);
  const [buy, setBuy] = useState<{ needed: number; serviceName: string } | null>(null);
  const initial = useMemo(() => clipAiSelectionFromClip(clip), [clip]);
  const draftRef = useRef<ClipAiSelection>(initial);
  const clipIdRef = useRef(clip.id);
  if (clipIdRef.current !== clip.id) {
    clipIdRef.current = clip.id;
    draftRef.current = clipAiSelectionFromClip(clip);
  }

  useEffect(() => {
    void fetchAiCredits()
      .then(setCreditsData)
      .catch(() => setCreditsData(null));
  }, []);

  const credits = creditsData?.credits ?? null;
  const balance = credits?.limiterActive ? Number(credits.totalRemaining ?? 0) : 0;
  const durationSec = Math.max(0, Number(clip.endTime) - Number(clip.startTime));
  const emptyVod: InsightVodDocument = { _id: clip.id, guid: "", content: [], news: [], transcript: [] };

  const onCancelOrder = async (order: CreditOrder) => {
    try {
      await cancelCreditOrder(order.id);
      toast.success(t("panel.orderCancelled"));
      setCreditsData(await fetchAiCredits());
    } catch {
      toast.error(t("errors.generic"));
    }
  };

  const save = () => {
    onSave(clip.id, draftRef.current);
    toast.success(t("panel.saved"));
    onClose();
  };

  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable>
      <Modal className="max-w-[1240px]">
        <Dialog aria-label={t("panel.title")} className="mx-4 flex w-full justify-center outline-hidden sm:mx-auto">
          <div className="max-h-[88dvh] w-full overflow-y-auto rounded-xl bg-white px-4 py-4 shadow-xl sm:px-6">
            <VodAiPanel
              mode="configure"
              selectionKey={clip.id}
              initialSelection={initial}
              onSelectionChange={(selection) => {
                draftRef.current = selection;
              }}
              vod={emptyVod}
              runs={[]}
              options={optionsFromTenant(tenant, creditsData?.catalog.creditsPerMinute ?? EMPTY_RATES, durationSec)}
              credits={credits}
              orders={creditsData?.orders ?? []}
              onRun={async () => false}
              onOpenEditor={() => undefined}
              onBuyCredits={(needed, serviceName) => setBuy({ needed, serviceName })}
              onCancelOrder={(order) => void onCancelOrder(order)}
              onClose={onClose}
              background={aiBackgroundFromEncodeJob(encodeJob)}
            />
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                onClick={save}
                className="inline-flex h-10 items-center rounded-lg bg-[#1d8fc4] px-5 font-semibold text-white hover:bg-[#1f5ce0]"
              >
                {t("panel.save")}
              </button>
            </div>
            <BuyCreditsModal
              isOpen={buy !== null}
              onClose={() => setBuy(null)}
              catalog={creditsData?.catalog ?? null}
              balance={balance}
              neededCredits={buy?.needed || undefined}
              neededFor={buy?.serviceName}
              onOrderCreated={() => void fetchAiCredits().then(setCreditsData).catch(() => undefined)}
            />
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

export function EditorClipAiModal(props: EditorClipAiModalProps) {
  return (
    <I18nextProvider i18n={vodAiI18n}>
      <EditorClipAiModalBody {...props} />
    </I18nextProvider>
  );
}
