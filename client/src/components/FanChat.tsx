import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { MessageSquare, Send } from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { ChatMessage } from '../types';

interface FanChatProps {
  matchId: string;
  messages: ChatMessage[];
}

export function FanChat({ matchId, messages }: FanChatProps) {
  const { user, openAuthModal } = useAuth();
  const inputId = useId();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const listContainerRef = useRef<HTMLDivElement | null>(null);

  // Scroll ONLY the internal chat box — never scroll the outer page or sticky sidebar!
  useEffect(() => {
    const el = listContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages.length]);

  const sendMessage = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (!user) {
      openAuthModal();
      return;
    }

    setSending(true);
    setError('');
    try {
      await api.sendChat(matchId, trimmed);
      setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 429) {
          setError(
            `Rate limit reached: max 5 messages per 10s. Try again in ${err.retryAfterSeconds ?? 3}s.`
          );
        } else if (err.status === 422) {
          setError(`Blocked by moderation: ${err.message}`);
        } else {
          setError(err.message);
        }
      } else {
        setError('Could not send message. Please retry.');
      }
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage();
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void sendMessage();
    }
  };

  return (
    <section className="kb-card flex min-w-0 flex-col p-4 sm:p-5" aria-label="Live fan chat">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-base font-bold text-white">
          <MessageSquare className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          Live Fan Chat
        </h2>
        <span className="text-[11px] text-slate-400">Moderated · 5 / 10s</span>
      </div>

      <div
        ref={listContainerRef}
        className="kb-scroll h-64 space-y-2.5 overflow-y-auto rounded-xl border border-[#1a3026] bg-[#06100c] p-3"
      >
        {messages.length === 0 ? (
          <p className="py-16 text-center text-sm text-slate-400">
            No messages yet. Kick off the match banter!
          </p>
        ) : (
          <ul className="space-y-2.5" aria-label="Chat messages">
            {messages.map((m) => {
              const isMine = Boolean(user && m.userId === user.id);
              return (
                <li
                  key={m.id}
                  className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm shadow-sm ${
                      isMine
                        ? 'rounded-br-sm border border-emerald-500/45 bg-emerald-500/20 text-emerald-50'
                        : 'rounded-bl-sm border border-[#1d362b] bg-[#0f2019] text-slate-100'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span
                        className={`text-xs font-bold ${
                          isMine ? 'text-emerald-300' : 'text-slate-300'
                        }`}
                      >
                        {isMine ? 'You' : m.userName}
                      </span>
                      <time className="text-[10px] text-slate-400 tabular-nums">
                        {new Date(m.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </time>
                    </div>
                    <p className="mt-0.5 break-words leading-snug">{m.text}</p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-2.5 rounded-xl border border-red-500/45 bg-red-500/12 px-3 py-2 text-xs text-red-200"
        >
          {error}
        </div>
      )}

      {user ? (
        <form onSubmit={handleSubmit} className="mt-3 flex min-w-0 gap-2">
          <label htmlFor={inputId} className="visually-hidden">
            Chat message
          </label>
          <input
            id={inputId}
            type="text"
            maxLength={400}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              if (error) setError('');
            }}
            onKeyDown={handleKeyDown}
            enterKeyHint="send"
            placeholder="Write a message…"
            className="min-h-11 min-w-0 flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-base text-white placeholder:text-slate-500"
          />
          <button
            type="submit"
            disabled={sending || !text.trim()}
            aria-label="Send chat message"
            className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500 px-3.5 text-[#050d0a] transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Send className="h-4 w-4" aria-hidden="true" />
          </button>
        </form>
      ) : (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#244335] bg-[#06100c] px-3.5 py-2.5 text-sm text-slate-300">
          <span>Sign in to join fan chat.</span>
          <button
            type="button"
            onClick={openAuthModal}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500 px-4 text-xs font-bold text-[#050d0a] hover:bg-emerald-400"
          >
            Sign in
          </button>
        </div>
      )}
    </section>
  );
}
