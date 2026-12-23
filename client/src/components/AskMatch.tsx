import { useCallback, useEffect, useId, useState, type FormEvent } from 'react';
import {
  Bot,
  Check,
  Copy,
  History,
  Mic,
  MicOff,
  Send,
  Share2,
  ShieldAlert,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import type { AskHistoryItem, AskLanguage, AskResponse } from '../types';

interface AskMatchProps {
  matchId: string;
  matchSituationKey?: string;
}

const DEFAULT_SUGGESTIONS = [
  'Who is top scorer?',
  'Last wicket?',
  'Current run rate?',
  'Most sixes?',
  'Best bowler?',
  'Last 5 overs runs?',
];

const SURPRISE_POOL = [
  'Who hit the most sixes?',
  'Who hit the most fours?',
  'What is the biggest over?',
  'Current partnership?',
  'Most economical bowler?',
  'Balls since last boundary?',
  'Last 10 balls summary?',
  'Projected score at current run rate?',
];

const GUEST_HISTORY_KEY = 'krikbuzz_ask_history_v1';

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionInstance) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionInstance;
    webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function readGuestHistory(): AskHistoryItem[] {
  try {
    const raw = localStorage.getItem(GUEST_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 15) : [];
  } catch {
    return [];
  }
}

export function AskMatch({ matchId, matchSituationKey }: AskMatchProps) {
  const { user } = useAuth();
  const inputId = useId();
  const [question, setQuestion] = useState('');
  const [language, setLanguage] = useState<AskLanguage>('english');
  const [suggestions, setSuggestions] = useState<string[]>(DEFAULT_SUGGESTIONS);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<(AskResponse & { question: string }) | null>(null);
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState('');
  const [speakEnabled, setSpeakEnabled] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [copiedMode, setCopiedMode] = useState<'copy' | 'share' | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [history, setHistory] = useState<AskHistoryItem[]>(() => readGuestHistory());

  const [feedbackState, setFeedbackState] = useState<'idle' | 'up' | 'down_form' | 'done'>('idle');
  const [downReason, setDownReason] = useState<'wrong number' | 'unclear' | 'other'>('wrong number');

  const speechSupported = Boolean(getSpeechRecognitionCtor());
  const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;

  const loadSuggestions = useCallback(async () => {
    try {
      const res = await api.getAskSuggestions(matchId);
      if (Array.isArray(res.suggestions) && res.suggestions.length > 0) {
        setSuggestions(res.suggestions);
      }
    } catch {
      // keep defaults
    }
  }, [matchId]);

  useEffect(() => {
    void loadSuggestions();
  }, [loadSuggestions, matchSituationKey]);

  const loadHistory = useCallback(async () => {
    if (!user) {
      setHistory(readGuestHistory());
      return;
    }
    try {
      const res = await api.getAskHistory(matchId);
      setHistory(res.history || []);
    } catch {
      // ignore
    }
  }, [matchId, user]);

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  const stopSpeaking = useCallback(() => {
    if (ttsSupported) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    setSpeaking(false);
  }, [ttsSupported]);

  const speakText = useCallback(
    (text: string) => {
      if (!ttsSupported) return;
      stopSpeaking();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = language === 'hindi' ? 'hi-IN' : 'en-IN';
      utter.onend = () => setSpeaking(false);
      utter.onerror = () => setSpeaking(false);
      setSpeaking(true);
      try {
        window.speechSynthesis.speak(utter);
      } catch {
        setSpeaking(false);
      }
    },
    [ttsSupported, stopSpeaking, language]
  );

  const submitQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLoading(true);
    setError('');
    setFeedbackState('idle');
    setCopiedMode(null);
    stopSpeaking();

    try {
      const resp = await api.askMatch(matchId, trimmed, language);
      const entry = { ...resp, question: trimmed };
      setResult(entry);
      setQuestion('');

      if (speakEnabled) {
        speakText(resp.answer);
      }

      if (!user) {
        const localItem: AskHistoryItem = {
          id: `${Date.now()}`,
          question: trimmed,
          answer: resp.answer,
          scope: resp.scope || null,
          language,
          createdAt: new Date().toISOString(),
        };
        const updated = [localItem, ...readGuestHistory()].slice(0, 15);
        setHistory(updated);
        try {
          localStorage.setItem(GUEST_HISTORY_KEY, JSON.stringify(updated));
        } catch {
          // ignore
        }
      } else {
        void loadHistory();
      }
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('Could not ask the match right now. Please retry.');
      }
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  const handleSurprise = () => {
    const pick = SURPRISE_POOL[Math.floor(Math.random() * SURPRISE_POOL.length)];
    void submitQuestion(pick);
  };

  const handleVoiceAsk = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceNote('Voice input is not supported in this browser. Please type your question.');
      return;
    }
    if (listening) return;

    const rec = new Ctor();
    rec.lang = language === 'hindi' ? 'hi-IN' : 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setListening(true);
    setVoiceNote('');
    setError('');

    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        setQuestion(transcript);
        void submitQuestion(transcript);
      }
    };
    rec.onerror = () => {
      setListening(false);
      setError('Could not capture voice input. Please type your question.');
    };
    rec.onend = () => {
      setListening(false);
    };

    try {
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const handleCopy = async (mode: 'copy' | 'share') => {
    if (!result) return;
    const text =
      mode === 'share'
        ? `Krikbuzz Live — Q: ${result.question}\nA: ${result.answer}${result.scope ? `\n(${result.scope})` : ''}`
        : result.answer;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode(null), 1800);
    } catch {
      setError('Clipboard permission denied.');
    }
  };

  const handleClearHistory = async () => {
    if (!user) {
      setHistory([]);
      try {
        localStorage.removeItem(GUEST_HISTORY_KEY);
      } catch {
        // ignore
      }
      return;
    }
    try {
      await api.clearAskHistory(matchId);
      setHistory([]);
    } catch {
      setError('Could not clear history.');
    }
  };

  const sendFeedback = async (rating: 'up' | 'down', reason?: string) => {
    if (!result) return;
    try {
      await api.sendAskFeedback(matchId, {
        question: result.question,
        answer: result.answer,
        rating,
        reason,
      });
      setFeedbackState('done');
    } catch {
      setError('Could not submit feedback.');
    }
  };

  const recentChips = history.slice(0, 3).map((h) => h.question);

  return (
    <section className="kb-card min-w-0 p-4 sm:p-5" aria-label="Ask the match">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="inline-flex items-center gap-2 text-base font-bold text-white">
            <Bot className="h-4 w-4 text-emerald-400" aria-hidden="true" />
            Ask the Match
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Based on stored ball-by-ball data — never invents stats.
          </p>
        </div>

        <div className="flex items-center gap-1">
          {ttsSupported && (
            <button
              type="button"
              onClick={() => {
                if (speaking) {
                  stopSpeaking();
                } else {
                  setSpeakEnabled((prev) => !prev);
                }
              }}
              aria-label={speakEnabled ? 'Disable read aloud' : 'Enable read aloud'}
              aria-pressed={speakEnabled}
              title={speakEnabled ? 'Voice output ON' : 'Voice output OFF'}
              className={`inline-flex min-h-8 min-w-8 items-center justify-center rounded-lg border px-1.5 text-xs transition ${
                speakEnabled || speaking
                  ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                  : 'border-[#244335] bg-[#06100c] text-slate-400 hover:text-slate-200'
              }`}
            >
              {speakEnabled || speaking ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            onClick={() => setHistoryOpen((prev) => !prev)}
            aria-label="Toggle ask history"
            aria-expanded={historyOpen}
            className={`inline-flex min-h-8 items-center gap-1 rounded-lg border px-2 text-[11px] font-semibold transition ${
              historyOpen
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                : 'border-[#244335] bg-[#06100c] text-slate-300 hover:text-white'
            }`}
          >
            <History className="h-3 w-3" aria-hidden="true" />
            <span>{history.length}</span>
          </button>
        </div>
      </div>

      {/* Language selector */}
      <div className="mb-2.5 flex items-center gap-1" role="group" aria-label="Answer language">
        {(['english', 'hinglish', 'hindi'] as AskLanguage[]).map((lang) => (
          <button
            key={lang}
            type="button"
            onClick={() => setLanguage(lang)}
            className={`min-h-7 rounded-full border px-2.5 text-[11px] font-semibold capitalize transition ${
              language === lang
                ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                : 'border-[#1f3b2e] bg-[#06100c] text-slate-400 hover:text-slate-200'
            }`}
          >
            {lang}
          </button>
        ))}
      </div>

      {/* Situation-aware suggestions + Surprise me */}
      <div className="mb-2.5 flex flex-wrap gap-1.5">
        {suggestions.slice(0, 6).map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading}
            onClick={() => void submitQuestion(q)}
            className="min-h-8 rounded-full border border-[#244335] bg-[#06100c] px-2.5 text-[11px] font-medium text-slate-200 transition hover:border-emerald-400 hover:text-emerald-200 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
        <button
          type="button"
          disabled={loading}
          onClick={handleSurprise}
          className="inline-flex min-h-8 items-center gap-1 rounded-full border border-purple-500/40 bg-purple-500/12 px-2.5 text-[11px] font-semibold text-purple-200 transition hover:border-purple-400 hover:bg-purple-500/20 disabled:opacity-50"
        >
          <Sparkles className="h-3 w-3" aria-hidden="true" />
          Surprise me
        </button>
      </div>

      {/* Recent chips */}
      {recentChips.length > 0 && !historyOpen && (
        <div className="mb-2.5 flex flex-wrap items-center gap-1 text-[10px] text-slate-400">
          <span>Recent:</span>
          {recentChips.map((rq, i) => (
            <button
              key={`${rq}-${i}`}
              type="button"
              onClick={() => void submitQuestion(rq)}
              className="max-w-[160px] truncate rounded border border-[#1a3026] bg-[#091510] px-1.5 py-0.5 text-slate-300 hover:border-emerald-500/50 hover:text-emerald-200"
            >
              {rq}
            </button>
          ))}
        </div>
      )}

      {/* Ask input form */}
      <form onSubmit={handleSubmit} className="flex gap-2">
        <label htmlFor={inputId} className="visually-hidden">
          Ask a question about this match
        </label>
        <input
          id={inputId}
          type="text"
          value={question}
          maxLength={300}
          onChange={(e) => {
            setQuestion(e.target.value);
            if (error) setError('');
          }}
          placeholder={
            language === 'hinglish'
              ? 'Top scorer kaun hai? Over 5 me kya hua?'
              : 'Top scorer, partnerships, over 5…'
          }
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3 text-sm text-white placeholder:text-slate-500"
        />
        <button
          type="button"
          onClick={handleVoiceAsk}
          aria-label={listening ? 'Listening for voice question' : 'Ask with voice'}
          aria-pressed={listening}
          title={speechSupported ? 'Voice input' : 'Voice input not supported in this browser'}
          className={`inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl border transition ${
            listening
              ? 'border-red-400 bg-red-500/20 text-red-200'
              : 'border-[#244335] bg-[#06100c] text-slate-200 hover:border-emerald-400 hover:text-emerald-200'
          }`}
        >
          {listening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
        </button>
        <button
          type="submit"
          disabled={loading || !question.trim()}
          aria-label="Submit match question"
          className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-500 px-3.5 text-[#050d0a] transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>

      {voiceNote && (
        <p className="mt-2 text-[11px] text-yellow-200">{voiceNote}</p>
      )}

      {error && (
        <p role="alert" className="mt-2.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {error}
        </p>
      )}

      {loading && (
        <p className="mt-3 text-xs text-slate-400">Checking stored balls &amp; scorecard…</p>
      )}

      {/* Answer Card */}
      {result && !loading && (
        <div
          role="status"
          className={`mt-3 rounded-xl border p-3.5 text-sm ${
            result.refused
              ? 'border-yellow-500/40 bg-yellow-500/10 text-yellow-100'
              : 'border-emerald-500/35 bg-[#081711] text-slate-100'
          }`}
        >
          <p className="text-[11px] font-medium text-slate-400">Q: {result.question}</p>

          {result.card && !result.refused && (
            <div className="mt-2 rounded-lg border border-[#1f3b2e] bg-[#06100c] p-3">
              <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                {result.card.title}
              </p>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="text-2xl font-extrabold tabular-nums text-white">
                  {result.card.bigStat}
                </span>
                <span className="text-xs text-slate-400">{result.card.subtitle}</span>
              </div>

              {result.card.bars && result.card.bars.length > 0 && (
                <div className="mt-2.5 space-y-1.5">
                  {result.card.bars.map((b, i) => {
                    const pct = b.max > 0 ? Math.min(100, Math.max(4, Math.round((b.value / b.max) * 100))) : 0;
                    return (
                      <div key={`${b.label}-${i}`} className="text-[11px]">
                        <div className="flex items-center justify-between gap-2 text-slate-300">
                          <span className="truncate">{b.label}</span>
                          <span className="shrink-0 font-bold tabular-nums text-white">
                            {b.value}{b.suffix || ''}
                          </span>
                        </div>
                        <div className="mt-0.5 h-1.5 w-full overflow-hidden rounded-full bg-[#13261e]">
                          <div className="h-full rounded-full bg-emerald-400" style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <p className="mt-2 flex items-start gap-2 text-xs leading-relaxed text-slate-100">
            {result.refused && <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-yellow-300" aria-hidden="true" />}
            <span>{result.answer}</span>
          </p>

          {result.scope && (
            <p className="mt-2 text-[10px] text-slate-400">Scope: {result.scope}</p>
          )}

          {/* Card actions: Copy, Share, Read aloud, Thumbs up/down */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#1d362b] pt-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleCopy('copy')}
                className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[#244335] bg-[#06100c] px-2 text-[11px] text-slate-300 hover:border-emerald-400 hover:text-white"
              >
                {copiedMode === 'copy' ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                <span>{copiedMode === 'copy' ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopy('share')}
                className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[#244335] bg-[#06100c] px-2 text-[11px] text-slate-300 hover:border-emerald-400 hover:text-white"
              >
                {copiedMode === 'share' ? <Check className="h-3 w-3 text-emerald-400" /> : <Share2 className="h-3 w-3" />}
                <span>{copiedMode === 'share' ? 'Shared text copied' : 'Share'}</span>
              </button>
              {ttsSupported && (
                <button
                  type="button"
                  onClick={() => (speaking ? stopSpeaking() : speakText(result.answer))}
                  className="inline-flex min-h-7 items-center gap-1 rounded-md border border-[#244335] bg-[#06100c] px-2 text-[11px] text-slate-300 hover:border-emerald-400 hover:text-white"
                >
                  {speaking ? <VolumeX className="h-3 w-3 text-red-300" /> : <Volume2 className="h-3 w-3" />}
                  <span>{speaking ? 'Stop' : 'Read'}</span>
                </button>
              )}
            </div>

            {feedbackState === 'done' ? (
              <span className="text-[11px] text-emerald-400">Thanks for feedback!</span>
            ) : (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Thumbs up"
                  onClick={() => void sendFeedback('up')}
                  className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-md border border-[#244335] bg-[#06100c] text-slate-300 hover:border-emerald-400 hover:text-emerald-300"
                >
                  <ThumbsUp className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  aria-label="Thumbs down"
                  onClick={() => setFeedbackState('down_form')}
                  className="inline-flex min-h-7 min-w-7 items-center justify-center rounded-md border border-[#244335] bg-[#06100c] text-slate-300 hover:border-red-400 hover:text-red-300"
                >
                  <ThumbsDown className="h-3 w-3" />
                </button>
              </div>
            )}
          </div>

          {feedbackState === 'down_form' && (
            <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-red-500/30 bg-red-500/10 p-2 text-xs">
              <span className="text-red-200">Reason:</span>
              <select
                value={downReason}
                onChange={(e) => setDownReason(e.target.value as 'wrong number' | 'unclear' | 'other')}
                className="rounded border border-[#244335] bg-[#06100c] px-2 py-1 text-xs text-white"
              >
                <option value="wrong number">Wrong number</option>
                <option value="unclear">Unclear</option>
                <option value="other">Other</option>
              </select>
              <button
                type="button"
                onClick={() => void sendFeedback('down', downReason)}
                className="rounded bg-red-500/80 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-500"
              >
                Submit
              </button>
            </div>
          )}

          {/* Context-aware follow-up chips */}
          {result.followUps && result.followUps.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {result.followUps.map((fq) => (
                <button
                  key={fq}
                  type="button"
                  onClick={() => void submitQuestion(fq)}
                  className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:border-emerald-400 hover:bg-emerald-500/20"
                >
                  ↳ {fq}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Ask History Drawer */}
      {historyOpen && (
        <div className="mt-3 rounded-xl border border-[#1d362b] bg-[#06100c] p-3">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-200">
              {user ? 'Your Ask History' : 'Recent Questions (Local)'}
            </span>
            {history.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearHistory()}
                className="inline-flex items-center gap-1 text-[11px] text-red-300 hover:text-red-200"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <p className="py-3 text-center text-xs text-slate-500">No questions asked yet.</p>
          ) : (
            <ul className="kb-scroll max-h-44 space-y-2 overflow-y-auto pr-1">
              {history.map((h) => (
                <li key={h.id} className="rounded-lg border border-[#1a3026] bg-[#0a1812] p-2 text-xs">
                  <button
                    type="button"
                    onClick={() => void submitQuestion(h.question)}
                    className="w-full text-left font-semibold text-emerald-300 hover:underline"
                  >
                    {h.question}
                  </button>
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-slate-300">{h.answer}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
