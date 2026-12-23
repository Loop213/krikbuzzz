import { useId, useState, type FormEvent } from 'react';
import { Bot, Mic, MicOff, Send, ShieldAlert } from 'lucide-react';
import { api, ApiError } from '../api/client';

interface AskMatchProps {
  matchId: string;
}

const QUICK_QUESTIONS = [
  'Who is top scorer?',
  'Last wicket?',
  'Current run rate?',
  'Most sixes?',
];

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

export function AskMatch({ matchId }: AskMatchProps) {
  const inputId = useId();
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{ question: string; answer: string; refused?: boolean } | null>(null);
  const [error, setError] = useState('');
  const [listening, setListening] = useState(false);

  const speechSupported = Boolean(getSpeechRecognitionCtor());

  const submitQuestion = async (q: string) => {
    const trimmed = q.trim();
    if (!trimmed) return;
    setLoading(true);
    setError('');
    try {
      const resp = await api.askMatch(matchId, trimmed);
      setResult({ question: trimmed, answer: resp.answer, refused: resp.refused });
      setQuestion('');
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

  const handleVoiceAsk = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor || listening) return;

    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setListening(true);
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

  return (
    <section className="kb-card min-w-0 p-4 sm:p-5" aria-label="Ask the match">
      <div className="mb-3">
        <h2 className="inline-flex items-center gap-2 text-base font-bold text-white">
          <Bot className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          Ask the Match
        </h2>
        <p className="mt-0.5 text-xs text-slate-400">
          Verified strictly from stored match data — never invents stats.
        </p>
      </div>

      <div className="mb-3 flex flex-wrap gap-1.5">
        {QUICK_QUESTIONS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={loading}
            onClick={() => void submitQuestion(q)}
            className="min-h-9 rounded-full border border-[#244335] bg-[#06100c] px-3 text-xs font-medium text-slate-200 transition hover:border-emerald-400 hover:text-emerald-200 disabled:opacity-50"
          >
            {q}
          </button>
        ))}
      </div>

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
          placeholder="Score, top scorer, wickets…"
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-[#244335] bg-[#06100c] px-3.5 text-base text-white placeholder:text-slate-500"
        />
        {speechSupported && (
          <button
            type="button"
            onClick={handleVoiceAsk}
            aria-label={listening ? 'Listening for voice question' : 'Ask with voice'}
            aria-pressed={listening}
            className={`inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl border transition ${
              listening
                ? 'border-red-400 bg-red-500/20 text-red-200'
                : 'border-[#244335] bg-[#06100c] text-slate-200 hover:border-emerald-400 hover:text-emerald-200'
            }`}
          >
            {listening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
          </button>
        )}
        <button
          type="submit"
          disabled={loading || !question.trim()}
          aria-label="Submit match question"
          className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl bg-emerald-500 px-3.5 text-[#050d0a] transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Send className="h-4 w-4" aria-hidden="true" />
        </button>
      </form>

      {error && (
        <p role="alert" className="mt-2.5 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-200">
          {error}
        </p>
      )}

      {loading && (
        <p className="mt-3 text-xs text-slate-400">Checking stored balls &amp; scorecard…</p>
      )}

      {result && !loading && (
        <div
          role="status"
          className={`mt-3 rounded-xl border p-3.5 text-sm ${
            result.refused
              ? 'border-yellow-500/40 bg-yellow-500/10 text-yellow-100'
              : 'border-emerald-500/35 bg-emerald-500/10 text-slate-100'
          }`}
        >
          <p className="text-xs font-semibold text-slate-400">Q: {result.question}</p>
          <p className="mt-1 flex items-start gap-2 leading-relaxed">
            {result.refused && <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-yellow-300" aria-hidden="true" />}
            <span>{result.answer}</span>
          </p>
        </div>
      )}
    </section>
  );
}
