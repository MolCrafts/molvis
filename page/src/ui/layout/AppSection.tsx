import { Button, Text } from "@fluentui/react-components";
import { ArrowDownloadRegular } from "@fluentui/react-icons";

import { usePwaInstall } from "@/hooks/usePwaInstall";
import { iosAddToHomeHint } from "@/lib/platform";
import { reportStatus } from "@/lib/status-report";

interface AppSectionProps {
  sectionId?: string;
}

export function AppSection({
  sectionId = "app",
}: AppSectionProps): React.ReactElement {
  const { offer, installed, install } = usePwaInstall();

  const onInstall = async () => {
    const result = await install();
    if (result === "accepted") {
      reportStatus("MolVis installed", "success");
    }
  };

  return (
    <section id={sectionId}>
      {installed ? (
        <Text>MolVis is installed.</Text>
      ) : offer.kind === "none" ? (
        <Text>App installation is unavailable in this browser.</Text>
      ) : offer.kind === "ios-tip" ? (
        <Text>{iosAddToHomeHint()}</Text>
      ) : (
        <Button
          icon={<ArrowDownloadRegular />}
          onClick={() => void onInstall()}
        >
          Install app
        </Button>
      )}
    </section>
  );
}
