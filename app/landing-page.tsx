"use client";

import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { createSupabaseClient } from "./supabase-client";
import { useWalletProfile } from "./wallet-profile-context";

const TYPEWRITER_WORDS = ["habits.", "mistakes.", "patterns.", "yourself."];
const PHANTOM_WALLET_NAME = "Phantom";
const HERO_EXIT_DURATION_MS = 1_000;
const DISCONNECTED_SESSION_KEY = "prowl.disconnected";

type LandingFlowState = "default" | "heroExiting" | "nickname";

type PhantomProvider = {
  connect: () => Promise<{
    publicKey?: { toBase58: () => string };
  }>;
  isPhantom?: boolean;
};

function getTypingDelay() {
  return 85 + Math.floor(Math.random() * 28) - 14;
}

function getPhantomProvider() {
  if (typeof window === "undefined") {
    return undefined;
  }

  return (window as Window & { solana?: PhantomProvider }).solana;
}

export function LandingPage() {
  const router = useRouter();
  const { select, wallets } = useWallet();
  const { setProfile } = useWalletProfile();
  const [wordIndex, setWordIndex] = useState(0);
  const [characterCount, setCharacterCount] = useState(0);
  const [isDeleting, setIsDeleting] = useState(false);
  const [flowState, setFlowState] = useState<LandingFlowState>("default");
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [nickname, setNickname] = useState("");
  const [walletAddress, setWalletAddress] = useState("");
  const currentWord = TYPEWRITER_WORDS[wordIndex];
  const phantomWallet = wallets.find(
    ({ adapter }) => adapter.name === PHANTOM_WALLET_NAME
  );

  useEffect(() => {
    const isWordComplete = characterCount === currentWord.length;
    const isWordCleared = characterCount === 0;
    const pauseDuration = currentWord === "yourself." ? 2_600 : 1_800;

    const delay = isDeleting
      ? 45
      : isWordComplete
        ? pauseDuration
        : getTypingDelay();

    const timer = window.setTimeout(() => {
      if (!isDeleting && isWordComplete) {
        setIsDeleting(true);
        return;
      }

      if (isDeleting && isWordCleared) {
        setIsDeleting(false);
        setWordIndex((index) => (index + 1) % TYPEWRITER_WORDS.length);
        return;
      }

      setCharacterCount((count) => count + (isDeleting ? -1 : 1));
    }, delay);

    return () => window.clearTimeout(timer);
  }, [characterCount, currentWord, isDeleting]);

  useEffect(() => {
    if (sessionStorage.getItem(DISCONNECTED_SESSION_KEY)) {
      sessionStorage.removeItem(DISCONNECTED_SESSION_KEY);
      setFlowState("default");
      setNickname("");
      setWalletAddress("");
    }
  }, []);

  const transitionHeroOut = (afterTransition: () => void) => {
    setFlowState("heroExiting");
    window.setTimeout(afterTransition, HERO_EXIT_DURATION_MS);
  };

  const connectPhantom = async () => {
    if (!phantomWallet) {
      console.error("Phantom wallet adapter is unavailable.");
      return;
    }

    if (phantomWallet.readyState === WalletReadyState.NotDetected) {
      console.error("Phantom browser extension was not detected.");
      return;
    }

    select(phantomWallet.adapter.name);

    try {
      setIsConnecting(true);

      const phantomProvider = getPhantomProvider();

      if (!phantomProvider?.isPhantom) {
        console.error("Phantom browser extension was not detected.");
        return;
      }

      const response = await phantomProvider.connect();
      const connectedPublicKey =
        response.publicKey?.toBase58() ??
        phantomWallet.adapter.publicKey?.toBase58();

      if (!connectedPublicKey) {
        return;
      }

      console.log("Connected Phantom wallet public key:", connectedPublicKey);
      setWalletAddress(connectedPublicKey);

      const supabase = createSupabaseClient();
      const { data, error } = await supabase
        .from("users")
        .select("nickname")
        .eq("wallet_address", connectedPublicKey)
        .maybeSingle();

      if (error) {
        throw error;
      }

      const existingNickname =
        typeof data?.nickname === "string" ? data.nickname.trim() : "";

      if (existingNickname) {
        setProfile({
          nickname: existingNickname,
          walletAddress: connectedPublicKey
        });
        transitionHeroOut(() => router.push("/dashboard"));
        return;
      }

      transitionHeroOut(() => setFlowState("nickname"));
    } catch (error) {
      console.error("Failed to connect Phantom wallet:", error);
    } finally {
      setIsConnecting(false);
    }
  };

  const submitNickname = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const submittedNickname = nickname.trim();

    if (!walletAddress || !submittedNickname) {
      return;
    }

    setIsSaving(true);

    try {
      const supabase = createSupabaseClient();
      const { error } = await supabase.from("users").upsert(
        {
          nickname: submittedNickname,
          wallet_address: walletAddress
        },
        { onConflict: "wallet_address" }
      );

      if (error) {
        throw error;
      }

      setProfile({ nickname: submittedNickname, walletAddress });
      router.push("/dashboard");
    } catch (error) {
      console.error("Failed to save profile:", error);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <main className="landingPage">
      <nav className="landingNav" aria-label="Prowl">
        <img
          alt="Prowl"
          className="landingNavLogo"
          height="28"
          src="/ProwlLogoTRANSPARENT.png"
          width="28"
        />
        <span className="landingWordmark">Prowl</span>
      </nav>

      <section className="landingHero" aria-label="Prowl introduction">
        {flowState !== "nickname" ? (
          <div
            className={
              flowState === "heroExiting"
                ? "landingHeroContent exiting"
                : "landingHeroContent"
            }
          >
            <h1 className="landingHeadline">
              <span className="headlineStaticText">Know your&nbsp;</span>
              <span className="typewriterText">
                {currentWord.slice(0, characterCount)}
                <span className="typewriterCursor" aria-hidden="true" />
              </span>
            </h1>
            <p className="landingSubtext">Real-time memecoin trade analysis.</p>
            <div className="landingActions">
              <button
                className="landingPrimaryButton"
                disabled={isConnecting}
                onClick={connectPhantom}
                type="button"
              >
                Connect Phantom wallet
              </button>
              <Link className="landingGhostButton" href="/how-it-works">
                How it works
              </Link>
            </div>
          </div>
        ) : (
          <form className="landingNicknameForm" onSubmit={submitNickname}>
            <label className="landingNicknameLabel" htmlFor="landingNickname">
              What should we call you?
            </label>
            <input
              autoFocus
              className="landingNicknameInput"
              id="landingNickname"
              onChange={(event) => setNickname(event.target.value)}
              type="text"
              value={nickname}
            />
            <button
              className="landingEnterButton"
              disabled={isSaving || !nickname.trim()}
              type="submit"
            >
              Enter Prowl
            </button>
          </form>
        )}
      </section>

      <footer className="landingFooter">Prowl © 2025</footer>
    </main>
  );
}
