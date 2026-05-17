"use client";

import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { createSupabaseClient } from "./supabase-client";
import { useWalletProfile } from "./wallet-profile-context";

const PHANTOM_WALLET_NAME = "Phantom";
const FADE_DURATION_MS = 220;
const DISCONNECTED_SESSION_KEY = "prowl.disconnected";

type PhantomProvider = {
  connect: () => Promise<{
    publicKey?: { toBase58: () => string };
  }>;
  isPhantom?: boolean;
};

function getPhantomProvider() {
  if (typeof window === "undefined") {
    return undefined;
  }

  return (window as Window & { solana?: PhantomProvider }).solana;
}

type ConnectPhantomButtonProps = {
  buttonClassName?: string;
  buttonLabel?: string;
  connectViewClassName?: string;
};

export function ConnectPhantomButton({
  buttonClassName = "connectButton",
  buttonLabel = "Connect Phantom Wallet",
  connectViewClassName = "connectView"
}: ConnectPhantomButtonProps) {
  const router = useRouter();
  const { select, wallets } = useWallet();
  const { setProfile } = useWalletProfile();
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [walletAddress, setWalletAddress] = useState<string>();
  const [nickname, setNickname] = useState("");
  const [view, setView] = useState<"connect" | "fading" | "welcome">(
    "connect"
  );

  const phantomWallet = wallets.find(
    ({ adapter }) => adapter.name === PHANTOM_WALLET_NAME
  );

  useEffect(() => {
    if (sessionStorage.getItem(DISCONNECTED_SESSION_KEY)) {
      sessionStorage.removeItem(DISCONNECTED_SESSION_KEY);
      setWalletAddress(undefined);
      setNickname("");
      setView("connect");
    }
  }, []);

  const connectPhantom = useCallback(async () => {
    if (!phantomWallet) {
      console.error("Phantom wallet adapter is unavailable.");
      return undefined;
    }

    if (phantomWallet.readyState === WalletReadyState.NotDetected) {
      console.error("Phantom browser extension was not detected.");
      return undefined;
    }

    select(phantomWallet.adapter.name);

    try {
      setIsConnecting(true);

      const phantomProvider = getPhantomProvider();

      if (!phantomProvider?.isPhantom) {
        console.error("Phantom browser extension was not detected.");
        return undefined;
      }

      const response = await phantomProvider.connect();
      const connectedPublicKey =
        response.publicKey?.toBase58() ??
        phantomWallet.adapter.publicKey?.toBase58();

      if (connectedPublicKey) {
        console.log("Connected Phantom wallet public key:", connectedPublicKey);
        setWalletAddress(connectedPublicKey);
        setView("fading");
        window.setTimeout(() => setView("welcome"), FADE_DURATION_MS);
      }

      return connectedPublicKey;
    } catch (error) {
      console.error("Failed to connect Phantom wallet:", error);
      return undefined;
    } finally {
      setIsConnecting(false);
    }
  }, [phantomWallet, select]);

  const submitNickname = useCallback(
    async (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault();

      if (!walletAddress) {
        return;
      }

      const walletPrefix = walletAddress.slice(0, 4);
      const submittedNickname = nickname.trim() || walletPrefix;

      setIsSaving(true);

      try {
        const supabase = createSupabaseClient();
        const { error } = await supabase.from("users").upsert(
          {
            wallet_address: walletAddress,
            nickname: submittedNickname
          },
          { onConflict: "wallet_address" }
        );

        if (error) {
          throw error;
        }

        console.log("Profile saved", submittedNickname);
        setProfile({ walletAddress, nickname: submittedNickname });
        router.push("/dashboard");
      } catch (error) {
        console.error("Failed to save profile:", error);
      } finally {
        setIsSaving(false);
      }
    },
    [nickname, router, setProfile, walletAddress]
  );

  if (view === "welcome" && walletAddress) {
    const walletPrefix = walletAddress.slice(0, 4);

    return (
      <section className="welcomeScreen" aria-label="Welcome">
        <h1 className="welcomeTitle">Welcome, {walletPrefix}...</h1>
        <form className="welcomeForm" onSubmit={submitNickname}>
          <label className="nicknameLabel" htmlFor="nickname">
            What should we call you?
          </label>
          <input
            className="nicknameInput"
            id="nickname"
            name="nickname"
            onChange={(event) => setNickname(event.target.value)}
            placeholder={walletPrefix}
            type="text"
            value={nickname}
          />
          <button
            className="connectButton enterButton"
            disabled={isSaving}
            type="submit"
          >
            Enter Prowl
          </button>
        </form>
      </section>
    );
  }

  return (
    <div
      className={
        view === "fading"
          ? `${connectViewClassName} fadeOut`
          : connectViewClassName
      }
    >
      <button
        className={buttonClassName}
        disabled={isConnecting}
        onClick={connectPhantom}
        type="button"
      >
        {buttonLabel}
      </button>
    </div>
  );
}
