import { ConnectPhantomButton } from "./connect-phantom-button";

export default function Home() {
  return (
    <main className="landing">
      <div className="landingStack">
        <img
          alt="Prowl"
          className="landingLogo"
          height="80"
          src="/ProwlLogoTRANSPARENT.png"
          width="80"
        />
        <ConnectPhantomButton />
      </div>
    </main>
  );
}
