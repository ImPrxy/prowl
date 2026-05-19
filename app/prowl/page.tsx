"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import ReactMarkdown from "react-markdown";
import { ProwlNavbar } from "../prowl-navbar";
import { useWalletProfile } from "../wallet-profile-context";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
};

type JournalEntry = {
  id: string;
  wallet_address: string;
  content: string;
  created_at: string;
};

export default function ProwlPage() {
  const router = useRouter();
  const { walletAddress } = useWalletProfile();

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [isAsking, setIsAsking] = useState(false);

  const [journalDraft, setJournalDraft] = useState("");
  const [journalEntries, setJournalEntries] = useState<JournalEntry[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [expandedEntry, setExpandedEntry] = useState<string | null>(null);

  const [prowlNotes, setProwlNotes] = useState<string | null>(null);
  const [isLoadingNotes, setIsLoadingNotes] = useState(false);

  useEffect(() => {
    if (!walletAddress) {
      router.push("/");
    }
  }, [router, walletAddress]);

  const loadJournalEntries = useCallback(async () => {
    if (!walletAddress) {
      return;
    }

    const res = await fetch(
      `/api/prowl/journal?wallet=${encodeURIComponent(walletAddress)}&limit=50`
    );
    const data = await res.json();
    if (data.entries) {
      setJournalEntries(data.entries);
    }
  }, [walletAddress]);

  const loadProwlNotes = useCallback(async () => {
    if (!walletAddress) {
      return;
    }

    setIsLoadingNotes(true);

    try {
      const [statsRes, journalRes] = await Promise.all([
        fetch(
          `/api/wallet/pnl?address=${encodeURIComponent(walletAddress)}&period=1m`
        ),
        fetch(
          `/api/prowl/journal?wallet=${encodeURIComponent(walletAddress)}&limit=20`
        )
      ]);
      const stats = await statsRes.json();
      const journal = await journalRes.json();

      const res = await fetch("/api/prowl/notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletAddress,
          tradeStats: stats,
          journalEntries: journal.entries
        })
      });
      const data = await res.json();
      if (data.notes) {
        setProwlNotes(data.notes);
      }
    } catch (notesError) {
      console.error("Failed to load Prowl notes:", notesError);
    } finally {
      setIsLoadingNotes(false);
    }
  }, [walletAddress]);

  useEffect(() => {
    if (!walletAddress) {
      return;
    }

    void loadJournalEntries();
    void loadProwlNotes();
  }, [loadJournalEntries, loadProwlNotes, walletAddress]);

  const handleAsk = async () => {
    if (!question.trim() || isAsking || !walletAddress) {
      return;
    }

    const userMessage: ChatMessage = { role: "user", content: question };
    const newMessages = [...messages, userMessage];
    setMessages(newMessages);
    setQuestion("");
    setIsAsking(true);

    try {
      const [statsRes, journalRes] = await Promise.all([
        fetch(
          `/api/wallet/pnl?address=${encodeURIComponent(walletAddress)}&period=1m`
        ),
        fetch(
          `/api/prowl/journal?wallet=${encodeURIComponent(walletAddress)}&limit=20`
        )
      ]);
      const stats = await statsRes.json();
      const journal = await journalRes.json();

      const res = await fetch("/api/prowl/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: newMessages.map((m) => ({
            role: m.role,
            content: m.content
          })),
          walletAddress,
          tradeStats: stats,
          journalEntries: journal.entries
        })
      });

      const data = await res.json();

      if (!res.ok || !data.answer) {
        throw new Error(data.error || "Ask request failed");
      }

      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: data.answer }
      ]);
    } catch (askError) {
      console.error("Ask Prowl failed:", askError);
      setMessages((prev) => [
        ...prev,
        {
          role: "assistant",
          content:
            "Sorry, I couldn't connect right now. Try again in a moment."
        }
      ]);
    } finally {
      setIsAsking(false);
    }
  };

  const handleSaveJournal = async () => {
    if (!journalDraft.trim() || isSaving || !walletAddress) {
      return;
    }

    setIsSaving(true);

    try {
      const res = await fetch("/api/prowl/journal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          walletAddress,
          content: journalDraft
        })
      });
      const data = await res.json();

      if (data.entry) {
        setJournalEntries((prev) => [data.entry, ...prev]);
        setJournalDraft("");
      }
    } catch (journalError) {
      console.error("Failed to save journal entry:", journalError);
    } finally {
      setIsSaving(false);
    }
  };

  const toggleEntry = (id: string) => {
    setExpandedEntry((current) => (current === id ? null : id));
  };

  if (!walletAddress) {
    return null;
  }

  return (
    <main className="prowlPageShell">
      <ProwlNavbar activePage="prowl" />
      <div className="prowlPage">
        <div className="prowlContainer">
          <section className="askSection">
            <div className="sectionHeader">
              <h2 className="sectionTitle">Ask Prowl</h2>
              <p className="sectionSub">
                Ask anything about your trading. Prowl knows your history.
              </p>
            </div>

            <div className="chatArea">
              {messages.map((msg, i) => (
                <div key={i} className={`chatMessage ${msg.role}`}>
                  {msg.role === "assistant" && (
                    <img
                      src="/ProwlLogoTRANSPARENT.png"
                      className="chatOwl"
                      alt="Prowl"
                    />
                  )}
                  <div className="chatBubble">
                    {msg.role === "assistant" ? (
                      <ReactMarkdown
                        components={{
                          p: ({ children }) => (
                            <p
                              style={{ margin: "0 0 10px 0", lineHeight: "1.7" }}
                            >
                              {children}
                            </p>
                          ),
                          strong: ({ children }) => (
                            <strong
                              style={{ fontWeight: "600", color: "#131314" }}
                            >
                              {children}
                            </strong>
                          ),
                          em: ({ children }) => (
                            <em style={{ fontStyle: "italic" }}>{children}</em>
                          ),
                          ul: ({ children }) => (
                            <ul style={{ paddingLeft: "18px", margin: "8px 0" }}>
                              {children}
                            </ul>
                          ),
                          li: ({ children }) => (
                            <li style={{ marginBottom: "4px", lineHeight: "1.6" }}>
                              {children}
                            </li>
                          )
                        }}
                      >
                        {msg.content}
                      </ReactMarkdown>
                    ) : (
                      msg.content
                    )}
                  </div>
                </div>
              ))}
              {isAsking && (
                <div className="chatMessage assistant">
                  <img
                    src="/ProwlLogoTRANSPARENT.png"
                    className="chatOwl"
                    alt="Prowl"
                  />
                  <div className="chatBubble thinking">
                    Prowl is thinking...
                  </div>
                </div>
              )}
            </div>

            <div className="askInputRow">
              <input
                className="askInput"
                placeholder="Ask Prowl anything about your trading..."
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void handleAsk();
                  }
                }}
              />
              <button
                className="askBtn"
                onClick={() => void handleAsk()}
                disabled={isAsking || !question.trim()}
                type="button"
              >
                {isAsking ? "..." : "Ask"}
              </button>
            </div>
          </section>

          <section className="journalSection">
            <div className="sectionHeader">
              <h2 className="sectionTitle">Journal</h2>
              <p className="sectionSub">
                Write freely. Your thoughts help Prowl understand you better.
              </p>
            </div>

            <div className="journalInputArea">
              <textarea
                className="journalTextarea"
                placeholder="What happened today? What were you thinking? What did you learn..."
                value={journalDraft}
                onChange={(e) => setJournalDraft(e.target.value)}
                rows={5}
              />
              <div className="journalInputFooter">
                <span className="journalCharCount">
                  {journalDraft.length} characters
                </span>
                <button
                  className="journalSaveBtn"
                  onClick={() => void handleSaveJournal()}
                  disabled={!journalDraft.trim() || isSaving}
                  type="button"
                >
                  {isSaving ? "Saving..." : "Save entry"}
                </button>
              </div>
            </div>

            <div className="journalEntries">
              {journalEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="journalEntry"
                  onClick={() => toggleEntry(entry.id)}
                >
                  <div className="journalEntryHeader">
                    <span className="journalEntryDate">
                      {new Date(entry.created_at).toLocaleDateString("en-AU", {
                        weekday: "short",
                        day: "numeric",
                        month: "short",
                        year: "numeric",
                        hour: "2-digit",
                        minute: "2-digit"
                      })}
                    </span>
                    <span className="journalEntryPreview">
                      {expandedEntry === entry.id
                        ? ""
                        : entry.content.slice(0, 80) +
                          (entry.content.length > 80 ? "..." : "")}
                    </span>
                  </div>
                  {expandedEntry === entry.id && (
                    <p className="journalEntryContent">{entry.content}</p>
                  )}
                </div>
              ))}
              {journalEntries.length === 0 && (
                <p className="emptyState">
                  No entries yet. Start writing after your next session.
                </p>
              )}
            </div>
          </section>

          <section className="notesSection">
            <div className="sectionHeader">
              <div
                style={{ display: "flex", alignItems: "center", gap: "10px" }}
              >
                <h2 className="sectionTitle">Prowl Notes</h2>
                <span className="notesBadge">AI</span>
              </div>
              <p className="sectionSub">
                What Prowl has noticed about your trading. Updates daily.
              </p>
            </div>

            {isLoadingNotes ? (
              <p className="emptyState">Prowl is reading your data...</p>
            ) : prowlNotes ? (
              <div className="notesContent">
                {prowlNotes
                  .split("\n")
                  .filter(Boolean)
                  .map((line, i) => (
                    <div key={i} className="noteItem">
                      <span className="noteDot">·</span>
                      <p className="noteText">
                        {line.replace(/^[-•·]\s*/, "")}
                      </p>
                    </div>
                  ))}
              </div>
            ) : (
              <p className="emptyState">
                No notes yet — write some journal entries and Prowl will start
                noticing patterns.
              </p>
            )}
          </section>
        </div>
      </div>
    </main>
  );
}
