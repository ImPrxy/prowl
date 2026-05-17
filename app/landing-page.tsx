"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ConnectPhantomButton } from "./connect-phantom-button";

const TYPEWRITER_WORDS = ["habits.", "mistakes.", "patterns.", "yourself."];

function getTypingDelay() {
  return 85 + Math.floor(Math.random() * 28) - 14;
}

export function LandingPage() {
  const [wordIndex, setWordIndex] = useState(0);
  const [characterCount, setCharacterCount] = useState(0);
  const [isDeleting, setIsDeleting] = useState(false);
  const currentWord = TYPEWRITER_WORDS[wordIndex];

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
        <h1 className="landingHeadline">
          Know your{" "}
          <span className="typewriterText">
            {currentWord.slice(0, characterCount)}
            <span className="typewriterCursor" aria-hidden="true" />
          </span>
        </h1>
        <p className="landingSubtext">Real-time memecoin trade analysis.</p>
        <div className="landingActions">
          <ConnectPhantomButton
            buttonClassName="landingPrimaryButton"
            buttonLabel="Connect Phantom wallet"
            connectViewClassName="landingConnectView"
          />
          <Link className="landingGhostButton" href="/how-it-works">
            How it works
          </Link>
        </div>
      </section>

      <footer className="landingFooter">Prowl © 2025</footer>
    </main>
  );
}
