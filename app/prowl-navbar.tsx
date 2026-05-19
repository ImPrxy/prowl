"use client";

import { useWallet } from "@solana/wallet-adapter-react";
import { Lightbulb } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useWalletProfile } from "./wallet-profile-context";

type ActivePage = "dashboard" | "prowl" | "trench";

const DISCONNECTED_SESSION_KEY = "prowl.disconnected";
const THEME_STORAGE_KEY = "prowl.theme";
const WALLET_ADAPTER_STORAGE_KEYS = ["walletName", "wallet-adapter"];
const WALLET_STORAGE_KEYWORDS = ["phantom", "prowl", "solana", "wallet"];

function clearStoredWalletData() {
  WALLET_ADAPTER_STORAGE_KEYS.forEach((key) => localStorage.removeItem(key));

  for (let index = localStorage.length - 1; index >= 0; index -= 1) {
    const key = localStorage.key(index);

    if (
      key &&
      WALLET_STORAGE_KEYWORDS.some((keyword) =>
        key.toLowerCase().includes(keyword)
      )
    ) {
      localStorage.removeItem(key);
    }
  }
}

export function ProwlNavbar({ activePage }: { activePage: ActivePage }) {
  const router = useRouter();
  const { disconnect, wallet } = useWallet();
  const { clearProfile, walletAddress } = useWalletProfile();
  const [isDarkMode, setIsDarkMode] = useState(false);
  const [isWalletMenuOpen, setIsWalletMenuOpen] = useState(false);

  useEffect(() => {
    const savedTheme = localStorage.getItem(THEME_STORAGE_KEY);
    const shouldUseDarkMode = savedTheme === "dark";

    setIsDarkMode(shouldUseDarkMode);
    document.documentElement.classList.toggle("dark", shouldUseDarkMode);
  }, []);

  const formattedWalletAddress = walletAddress
    ? `${walletAddress.slice(0, 4)}...${walletAddress.slice(-4)}`
    : "";

  const copyWalletAddress = async () => {
    if (!walletAddress) {
      return;
    }

    try {
      await navigator.clipboard.writeText(walletAddress);
      setIsWalletMenuOpen(false);
    } catch (copyError) {
      console.error("Failed to copy wallet address:", copyError);
    }
  };

  const disconnectWallet = async () => {
    try {
      if (wallet?.adapter) {
        await wallet.adapter.disconnect();
      } else {
        await disconnect();
      }
    } catch (disconnectError) {
      console.error("Failed to disconnect wallet adapter:", disconnectError);
    }

    sessionStorage.setItem(DISCONNECTED_SESSION_KEY, "true");
    clearStoredWalletData();
    clearProfile();
    setIsWalletMenuOpen(false);
    router.push("/");
  };

  const toggleDarkMode = () => {
    setIsDarkMode((currentValue) => {
      const nextValue = !currentValue;

      document.documentElement.classList.toggle("dark", nextValue);
      localStorage.setItem(THEME_STORAGE_KEY, nextValue ? "dark" : "light");

      return nextValue;
    });
  };

  return (
    <nav className="dashboardNav" aria-label="Prowl navigation">
      <div className="dashboardNavLeft">
        <div className="dashboardBrand">
          <img
            alt="Prowl"
            className="dashboardLogo"
            height="40"
            src="/ProwlLogo.png"
            width="40"
          />
          <span>Prowl</span>
        </div>
        <div className="dashboardNavLinks" aria-label="Primary navigation">
          <Link
            className={
              activePage === "dashboard" ? "navTextLink active" : "navTextLink"
            }
            href="/dashboard"
          >
            Dashboard
          </Link>
          <Link
            className={
              activePage === "prowl" ? "navTextLink active" : "navTextLink"
            }
            href="/prowl"
          >
            <i className="ti ti-brain" aria-hidden="true" />
            Prowl
          </Link>
          <Link
            className={
              activePage === "trench" ? "navTextLink active" : "navTextLink"
            }
            href="/trench"
          >
            Trench
          </Link>
        </div>
      </div>

      <div className="dashboardNavRight">
        <button
          className={isDarkMode ? "themeToggle active" : "themeToggle"}
          onClick={toggleDarkMode}
          type="button"
        >
          <span>{isDarkMode ? "Lights On" : "Lights Off"}</span>
          <Lightbulb aria-hidden="true" size={18} strokeWidth={1.8} />
        </button>

        {walletAddress ? (
          <div className="walletMenu">
          <button
            aria-expanded={isWalletMenuOpen}
            className="walletIndicator"
            onClick={() => setIsWalletMenuOpen((isOpen) => !isOpen)}
            type="button"
          >
            <span className="walletAvatar" aria-hidden="true" />
            <span>{formattedWalletAddress}</span>
            <span className="walletChevron" aria-hidden="true">
              ▾
            </span>
          </button>
          {isWalletMenuOpen ? (
            <div className="walletDropdown">
              <button onClick={copyWalletAddress} type="button">
                Copy Address
              </button>
              <button onClick={disconnectWallet} type="button">
                Disconnect Wallet
              </button>
            </div>
          ) : null}
        </div>
        ) : null}
      </div>
    </nav>
  );
}
