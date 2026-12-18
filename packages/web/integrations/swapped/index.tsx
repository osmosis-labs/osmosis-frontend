import { WalletStatus } from "@cosmos-kit/core";
import { useQuery } from "@tanstack/react-query";
import { FunctionComponent } from "react";

import { useWallet } from "~/hooks/use-wallet";
import { ModalBaseProps } from "~/modals";
import { useTRPC } from "~/utils/trpc";

/** Assumed wallet connected */
export const Swapped: FunctionComponent<
  { assetKey: string } & Pick<ModalBaseProps, "isOpen" | "onRequestClose">
> = () => {
  const api = useTRPC();
  const { address, walletStatus } = useWallet();

  const isConnected = walletStatus === WalletStatus.Connected && !!address;
  const { data: signature } = useQuery(
    api.local.swapped.getSignature.queryOptions(
      { walletAddress: address ?? "" },
      { enabled: isConnected }
    )
  );

  if (!isConnected) return null;

  if (!signature?.url) return null;

  return (
    <iframe
      src={signature.url}
      width="420"
      height="700"
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
      allow="clipboard-write; payment; accelerometer; gyroscope; camera; geolocation; autoplay; fullscreen;"
    />
  );
};
