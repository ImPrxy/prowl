"use client";

import { createContext, useContext, useMemo, useState } from "react";

const PROFILE_STORAGE_KEYS = ["prowl.walletAddress", "prowl.nickname"];

type WalletProfile = {
  walletAddress?: string;
  nickname?: string;
  clearProfile: () => void;
  setProfile: (profile: { walletAddress: string; nickname: string }) => void;
};

const WalletProfileContext = createContext<WalletProfile | undefined>(
  undefined
);

export function WalletProfileProvider({
  children
}: {
  children: React.ReactNode;
}) {
  const [walletAddress, setWalletAddress] = useState<string>();
  const [nickname, setNickname] = useState<string>();

  const value = useMemo(
    () => ({
      walletAddress,
      nickname,
      clearProfile: () => {
        if (typeof window !== "undefined") {
          PROFILE_STORAGE_KEYS.forEach((key) => localStorage.removeItem(key));
        }

        setWalletAddress(undefined);
        setNickname(undefined);
      },
      setProfile: (profile: { walletAddress: string; nickname: string }) => {
        if (typeof window !== "undefined") {
          localStorage.setItem("prowl.walletAddress", profile.walletAddress);
          localStorage.setItem("prowl.nickname", profile.nickname);
        }

        setWalletAddress(profile.walletAddress);
        setNickname(profile.nickname);
      }
    }),
    [nickname, walletAddress]
  );

  return (
    <WalletProfileContext.Provider value={value}>
      {children}
    </WalletProfileContext.Provider>
  );
}

export function useWalletProfile() {
  const context = useContext(WalletProfileContext);

  if (!context) {
    throw new Error("useWalletProfile must be used within WalletProfileProvider");
  }

  return context;
}
