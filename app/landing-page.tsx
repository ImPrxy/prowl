"use client";

import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { createSupabaseClient } from "./supabase-client";
import { useWalletProfile } from "./wallet-profile-context";

const TYPEWRITER_WORDS = ["habits.", "mistakes.", "patterns.", "yourself."];
const PHANTOM_WALLET_NAME = "Phantom";
const HERO_EXIT_DURATION_MS = 1_000;
const DISCONNECTED_SESSION_KEY = "prowl.disconnected";

type LandingFlowState = "default" | "heroExiting" | "nickname";

type UserProfileRow = {
  has_completed_onboarding?: boolean | null;
  nickname?: string | null;
};

type CoinDecoration = {
  className: string;
  src: string;
};

type CoinParticle = {
  element: HTMLImageElement;
  radius: number;
  vx: number;
  vy: number;
  x: number;
  y: number;
};

type PhantomProvider = {
  connect: () => Promise<{
    publicKey?: { toBase58: () => string };
  }>;
  isPhantom?: boolean;
};

const COIN_DECORATIONS: CoinDecoration[] = [
  {
    className: "memeLogoBanana",
    src: "/coins/Banana.png"
  },
  {
    className: "memeLogoBurnie",
    src: "/coins/Burnie.png"
  },
  {
    className: "memeLogoChillhouse",
    src: "/coins/Chillhouse.png"
  },
  {
    className: "memeLogoDoge",
    src: "/coins/Doge.png"
  },
  {
    className: "memeLogoFwog",
    src: "/coins/Fwog.png"
  },
  {
    className: "memeLogoGrok",
    src: "/coins/grok.png"
  },
  {
    className: "memeLogoJoy",
    src: "/coins/Joy.png"
  },
  {
    className: "memeLogoMoodeng",
    src: "/coins/moodeng.png"
  },
  {
    className: "memeLogoPepe",
    src: "/coins/Pepe.png"
  },
  {
    className: "memeLogoPill",
    src: "/coins/pill.png"
  },
  {
    className: "memeLogoPnut",
    src: "/coins/pnut.png"
  },
  {
    className: "memeLogoPopcat",
    src: "/coins/Popcat.png"
  },
  {
    className: "memeLogoSolana",
    src: "/coins/Solana.png"
  },
  {
    className: "memeLogoTrollface",
    src: "/coins/Trollface.png"
  },
  {
    className: "memeLogoTungtung",
    src: "/coins/TungTung.png"
  },
  {
    className: "memeLogoWif",
    src: "/coins/wif.png"
  },
  {
    className: "memeLogoX",
    src: "/coins/X.png"
  },
  {
    className: "memeLogoWojak",
    src: "/coins/Wojak.png"
  }
];

function getTypingDelay() {
  return 85 + Math.floor(Math.random() * 28) - 14;
}

function getPhantomProvider() {
  if (typeof window === "undefined") {
    return undefined;
  }

  return (window as Window & { solana?: PhantomProvider }).solana;
}

function getOnboardingDestination(profile?: UserProfileRow | null) {
  return profile?.has_completed_onboarding ? "/dashboard" : "/onboarding";
}

export function LandingPage() {
  const router = useRouter();
  const { select, wallets } = useWallet();
  const { setProfile } = useWalletProfile();
  const coinElementsRef = useRef<Array<HTMLImageElement | null>>([]);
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

  useEffect(() => {
    let animationFrameId = 0;
    let particles: CoinParticle[] = [];
    const mouse = {
      x: Number.POSITIVE_INFINITY,
      y: Number.POSITIVE_INFINITY
    };

    const getMovingVelocity = () => {
      let velocity = 0;

      while (Math.abs(velocity) < 0.2) {
        velocity = Math.random() * 2.4 - 1.2;
      }

      return velocity;
    };

    const clampParticleSpeed = (particle: CoinParticle) => {
      const speed = Math.hypot(particle.vx, particle.vy);

      if (speed === 0) {
        particle.vx = getMovingVelocity();
        particle.vy = getMovingVelocity();
        return;
      }

      if (speed > 2.5) {
        particle.vx = (particle.vx / speed) * 2.5;
        particle.vy = (particle.vy / speed) * 2.5;
      } else if (speed < 0.4) {
        particle.vx = (particle.vx / speed) * 0.4;
        particle.vy = (particle.vy / speed) * 0.4;
      }
    };

    const initializeParticles = () => {
      particles = COIN_DECORATIONS.flatMap((_, index) => {
        const element = coinElementsRef.current[index];

        if (!element) {
          return [];
        }

        const coinSize = element.offsetWidth;
        const maxX = Math.max(0, window.innerWidth - coinSize);
        const maxY = Math.max(0, window.innerHeight - coinSize);

        return [
          {
            element,
            radius: coinSize / 2,
            vx: getMovingVelocity(),
            vy: getMovingVelocity(),
            x: Math.random() * maxX,
            y: Math.random() * maxY
          }
        ];
      });
    };

    const handleMouseMove = (event: MouseEvent) => {
      mouse.x = event.clientX;
      mouse.y = event.clientY;
    };

    const handleMouseLeave = () => {
      mouse.x = Number.POSITIVE_INFINITY;
      mouse.y = Number.POSITIVE_INFINITY;
    };

    const animate = () => {
      for (const particle of particles) {
        const centerX = particle.x + particle.radius;
        const centerY = particle.y + particle.radius;
        const mouseDx = centerX - mouse.x;
        const mouseDy = centerY - mouse.y;
        const mouseDistance = Math.hypot(mouseDx, mouseDy);

        if (mouseDistance < 150) {
          const distance = Math.max(mouseDistance, 0.001);
          const force = (150 - distance) * 0.025;
          particle.vx += (mouseDx / distance) * force;
          particle.vy += (mouseDy / distance) * force;
        }
      }

      for (let outerIndex = 0; outerIndex < particles.length; outerIndex += 1) {
        for (
          let innerIndex = outerIndex + 1;
          innerIndex < particles.length;
          innerIndex += 1
        ) {
          const firstParticle = particles[outerIndex];
          const secondParticle = particles[innerIndex];
          const firstCenterX = firstParticle.x + firstParticle.radius;
          const firstCenterY = firstParticle.y + firstParticle.radius;
          const secondCenterX = secondParticle.x + secondParticle.radius;
          const secondCenterY = secondParticle.y + secondParticle.radius;
          const dx = firstCenterX - secondCenterX;
          const dy = firstCenterY - secondCenterY;
          const distance = Math.max(Math.hypot(dx, dy), 0.001);
          const minimumDistance = firstParticle.radius + secondParticle.radius;

          if (distance < minimumDistance) {
            const nx = dx / distance;
            const ny = dy / distance;
            const overlap = (minimumDistance - distance) / 2;
            const firstNormalVelocity =
              firstParticle.vx * nx + firstParticle.vy * ny;
            const secondNormalVelocity =
              secondParticle.vx * nx + secondParticle.vy * ny;
            const velocityDelta = secondNormalVelocity - firstNormalVelocity;

            firstParticle.vx += velocityDelta * nx;
            firstParticle.vy += velocityDelta * ny;
            secondParticle.vx -= velocityDelta * nx;
            secondParticle.vy -= velocityDelta * ny;
            firstParticle.x += nx * overlap;
            firstParticle.y += ny * overlap;
            secondParticle.x -= nx * overlap;
            secondParticle.y -= ny * overlap;
          }
        }
      }

      for (const particle of particles) {
        clampParticleSpeed(particle);
        particle.x += particle.vx;
        particle.y += particle.vy;

        const coinSize = particle.radius * 2;
        const maxX = Math.max(0, window.innerWidth - coinSize);
        const maxY = Math.max(0, window.innerHeight - coinSize);

        if (particle.x <= 0) {
          particle.x = 0;
          particle.vx = Math.abs(particle.vx);
        } else if (particle.x >= maxX) {
          particle.x = maxX;
          particle.vx = -Math.abs(particle.vx);
        }

        if (particle.y <= 0) {
          particle.y = 0;
          particle.vy = Math.abs(particle.vy);
        } else if (particle.y >= maxY) {
          particle.y = maxY;
          particle.vy = -Math.abs(particle.vy);
        }

        particle.element.style.left = `${particle.x}px`;
        particle.element.style.top = `${particle.y}px`;
      }

      animationFrameId = window.requestAnimationFrame(animate);
    };

    initializeParticles();
    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseleave", handleMouseLeave);
    window.addEventListener("resize", initializeParticles);
    animationFrameId = window.requestAnimationFrame(animate);

    return () => {
      window.cancelAnimationFrame(animationFrameId);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseleave", handleMouseLeave);
      window.removeEventListener("resize", initializeParticles);
    };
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
        .select("nickname,has_completed_onboarding")
        .eq("wallet_address", connectedPublicKey)
        .maybeSingle();

      if (error) {
        throw error;
      }

      const profile = data as UserProfileRow | null;
      const existingNickname =
        typeof profile?.nickname === "string" ? profile.nickname.trim() : "";

      if (existingNickname) {
        setProfile({
          nickname: existingNickname,
          walletAddress: connectedPublicKey
        });
        // TODO: restore after testing
        // transitionHeroOut(() => router.push(getOnboardingDestination(profile)));
        transitionHeroOut(() => router.push("/onboarding"));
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
          has_completed_onboarding: false,
          nickname: submittedNickname,
          trader_style: null,
          wallet_address: walletAddress
        },
        { onConflict: "wallet_address" }
      );

      if (error) {
        throw error;
      }

      // TODO: restore after testing
      // const { data: savedProfile, error: profileError } = await supabase
      //   .from("users")
      //   .select("has_completed_onboarding")
      //   .eq("wallet_address", walletAddress)
      //   .maybeSingle();
      //
      // if (profileError) {
      //   throw profileError;
      // }

      setProfile({ nickname: submittedNickname, walletAddress });
      // TODO: restore after testing
      // router.push(getOnboardingDestination(savedProfile as UserProfileRow | null));
      router.push("/onboarding");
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
        {COIN_DECORATIONS.map((coin, index) => (
          <img
            alt=""
            aria-hidden="true"
            className={`memeLogoDecoration ${coin.className}`}
            key={coin.src}
            ref={(element) => {
              coinElementsRef.current[index] = element;
            }}
            src={coin.src}
          />
        ))}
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
