import { useEffect, useState } from "react";
import { I18nextProvider, useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Dialog, Modal, ModalOverlay } from "@/components/application/modals/modal";
import { BuyCreditsModal } from "@/components/vod-ai/vod-ai-buy-credits-modal";
import { VodAiPanel } from "@/components/vod-ai/vod-ai-panel";
import { VodAiWorkspace } from "@/components/vod-ai/vod-ai-workspace";
import vodAiI18n from "@/i18n/vod-ai-i18n";
import { useTenantSettings } from "@/providers/tenant-settings-provider";
import { cancelCreditOrder, fetchAiCredits } from "@/services/ai-credits.service";
import type { AiCreditsResponse, AiRunOptions, AiRunServiceKey, CreditOrder } from "@/types/ai-credits";
import type { InsightVodDocument } from "@/types/insight-vod";
import { tenantAvailableDubbingLanguages, tenantDubbingEnabled } from "@/utils/tenant-dubbing-defaults";
import { tenantAvailableLanguages, tenantNewsButtonEnabled } from "@/utils/tenant-subtitle-defaults";

const EMPTY_RATES = { stt: 0, article: 0, subtitles: 0, dubbing: 0 };

function optionsFromTenant(
  tenant: ReturnType<typeof useTenantSettings>["tenant"],
  creditsPerMinute: AiRunOptions["creditsPerMinute"],
): AiRunOptions {
  const news = tenantNewsButtonEnabled(tenant);
  const subtitles = tenant?.subtitlesEnabled !== false;
  const dubbing = tenantDubbingEnabled(tenant);
  const langs = tenantAvailableLanguages(tenant);
  const dubLangs = tenantAvailableDubbingLanguages(tenant);
  return {
    durationSec: 0,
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

/** Same AI Content panel as /vod/:vod_guid, before this clip has a published guid. */
function ClipAiBeforeEncode({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("vodAi");
  const { tenant } = useTenantSettings();
  const [creditsData, setCreditsData] = useState<AiCreditsResponse | null>(null);
  const [buy, setBuy] = useState<{ needed: number; serviceName: string } | null>(null);

  useEffect(() => {
    void fetchAiCredits()
      .then(setCreditsData)
      .catch(() => setCreditsData(null));
  }, []);

  const credits = creditsData?.credits ?? null;
  const balance = credits?.limiterActive ? Number(credits.totalRemaining ?? 0) : 0;
  const emptyVod: InsightVodDocument = { _id: "clip", guid: "", content: [], news: [], transcript: [] };

  const onRun = async (service: AiRunServiceKey) => {
    toast.error(t("box.needsEncode", { service: t(`services.${service}.name`) }));
    return false;
  };

  const onCancelOrder = async (order: CreditOrder) => {
    try {
      await cancelCreditOrder(order.id);
      toast.success(t("panel.orderCancelled"));
      setCreditsData(await fetchAiCredits());
    } catch {
      toast.error(t("errors.generic"));
    }
  };

  return (
    <>
      <VodAiPanel
        vod={emptyVod}
        runs={[]}
        options={optionsFromTenant(tenant, creditsData?.catalog.creditsPerMinute ?? EMPTY_RATES)}
        credits={credits}
        orders={creditsData?.orders ?? []}
        onRun={onRun}
        onOpenEditor={() => undefined}
        onBuyCredits={(needed, serviceName) => setBuy({ needed, serviceName })}
        onCancelOrder={(order) => void onCancelOrder(order)}
        onClose={onClose}
      />
      <BuyCreditsModal
        isOpen={buy !== null}
        onClose={() => setBuy(null)}
        catalog={creditsData?.catalog ?? null}
        balance={balance}
        neededCredits={buy?.needed || undefined}
        neededFor={buy?.serviceName}
        onOrderCreated={() => void fetchAiCredits().then(setCreditsData).catch(() => undefined)}
      />
    </>
  );
}

interface EditorClipAiModalProps {
  vodGuid: string | null;
  onClose: () => void;
}

function EditorClipAiModalBody({ vodGuid, onClose }: EditorClipAiModalProps) {
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && onClose()} isDismissable>
      <Modal className="max-w-[1240px]">
        <Dialog aria-label="AI on this clip" className="mx-4 flex w-full justify-center outline-hidden sm:mx-auto">
          <div className="max-h-[88dvh] w-full overflow-y-auto rounded-xl bg-white px-4 py-4 shadow-xl sm:px-6">
            {vodGuid ? <VodAiWorkspace vodGuid={vodGuid} onClose={onClose} /> : <ClipAiBeforeEncode onClose={onClose} />}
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
