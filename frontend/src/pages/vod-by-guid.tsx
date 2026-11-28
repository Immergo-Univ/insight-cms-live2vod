import { I18nextProvider } from "react-i18next";
import { useParams } from "react-router";
import { VodAiWorkspace } from "@/components/vod-ai/vod-ai-workspace";
import vodAiI18n from "@/i18n/vod-ai-i18n";

function VodByGuidContent() {
  const { vod_guid: vodGuidParam } = useParams<{ vod_guid: string }>();
  const vodGuid = String(vodGuidParam || "").trim();
  return (
    <div className="flex h-full flex-col bg-white">
      <main className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-4 sm:px-6">
        <VodAiWorkspace vodGuid={vodGuid} />
      </main>
    </div>
  );
}

export function VodByGuidPage() {
  return (
    <I18nextProvider i18n={vodAiI18n}>
      <VodByGuidContent />
    </I18nextProvider>
  );
}
